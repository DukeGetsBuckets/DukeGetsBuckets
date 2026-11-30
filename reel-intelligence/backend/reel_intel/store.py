"""Row ↔ API object mapping and library queries."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

import numpy as np

from .db import Database, jdump, jload, utcnow

STAGES: list[tuple[str, str, float]] = [
    # key, label, weight for overall progress
    ("validate", "Validate input", 1),
    ("fetch", "Retrieve video", 10),
    ("probe", "Inspect media", 2),
    ("audio", "Extract audio", 3),
    ("scenes", "Detect scenes & keyframes", 10),
    ("ocr", "Read on-screen text", 10),
    ("transcribe", "Transcribe speech", 24),
    ("vision", "Describe visuals", 15),
    ("analyze", "AI analysis", 20),
    ("index", "Index & detect duplicates", 3),
    ("finalize", "Finalize", 2),
]
STAGE_KEYS = [s[0] for s in STAGES]
IMPL_STATUSES = ["new", "planned", "in_progress", "implemented", "dismissed"]


def new_stages() -> list[dict]:
    return [{"key": k, "label": l, "status": "pending", "started_at": None, "finished_at": None,
             "duration_s": None, "detail": None, "progress": None} for k, l, _ in STAGES]


def overall_progress(stages: list[dict]) -> float:
    weights = {k: w for k, _, w in STAGES}
    total = sum(weights.values())
    done = 0.0
    for s in stages:
        w = weights.get(s["key"], 0)
        if s["status"] in ("done", "skipped"):
            done += w
        elif s["status"] == "running":
            done += w * float(s.get("progress") or 0)
    return round(min(1.0, done / total), 4)


def media_url(video_id: int, kind: str, index: int | None = None) -> str:
    if kind == "thumb":
        return f"/api/media/{video_id}/thumbnail.jpg"
    if kind == "frame":
        return f"/api/media/{video_id}/frames/{index}.jpg"
    return f"/api/media/{video_id}/video"


def project_ids_for(db: Database, video_ids: list[int]) -> dict[int, list[int]]:
    if not video_ids:
        return {}
    q = ",".join("?" * len(video_ids))
    out: dict[int, list[int]] = {v: [] for v in video_ids}
    for r in db.all(f"SELECT video_id, project_id FROM video_projects WHERE video_id IN ({q}) ORDER BY project_id", video_ids):
        out[r["video_id"]].append(r["project_id"])
    return out


def video_summary(r: sqlite3.Row, project_ids: list[int] | None = None) -> dict[str, Any]:
    return {
        "id": r["id"], "title": r["title"] or "Untitled video", "platform": r["platform"],
        "source_url": r["source_url"],
        "thumbnail_url": media_url(r["id"], "thumb") if r["has_thumbnail"] else None,
        "duration_s": r["duration_s"], "created_at": r["created_at"], "processed_at": r["processed_at"],
        "creator": r["creator"], "summary": r["summary"],
        "categories": jload(r["categories"], []), "tags": jload(r["tags"], []),
        "favorite": bool(r["favorite"]), "implementation_status": r["implementation_status"],
        "project_ids": project_ids or [], "status": r["status"], "duplicate_of": r["duplicate_of"],
    }


def video_detail(db: Database, r: sqlite3.Row) -> dict[str, Any]:
    pids = project_ids_for(db, [r["id"]]).get(r["id"], [])
    d = video_summary(r, pids)
    frames = jload(r["frames"], [])
    job = db.one("SELECT * FROM jobs WHERE id = ?", (r["last_job_id"],)) if r["last_job_id"] else None
    stages = jload(job["stages"], []) if job else []
    total = None
    if job and job["started_at"] and job["finished_at"]:
        total = round(sum(s.get("duration_s") or 0 for s in stages), 2)
    d.update({
        "notes": r["notes"],
        "transcript": jload(r["transcript"]),
        "frames": [{"index": f["index"], "t": f["t"], "image_url": media_url(r["id"], "frame", f["index"]),
                    "ocr_text": f.get("ocr_text") or "", "vision": f.get("vision")} for f in frames],
        "analysis": jload(r["analysis"]),
        "processing": {"job_id": r["last_job_id"], "stages": stages, "total_s": total, "models": jload(r["models"], {})},
        "metadata": jload(r["metadata"], {}),
        "warnings": jload(r["warnings"], []),
        "injection_flags": jload(r["injection_flags"], []),
        "has_video_file": bool(r["video_file"]),
    })
    if d["transcript"] is not None:
        d["transcript"] = {k: d["transcript"].get(k) for k in ("language", "text", "segments")}
    return d


def job_obj(r: sqlite3.Row, video: sqlite3.Row | None = None) -> dict[str, Any]:
    return {
        "id": r["id"], "video_id": r["video_id"], "status": r["status"], "scope": r["scope"],
        "source_type": r["source_type"], "source_url": r["source_url"], "platform": r["platform"],
        "attempts": r["attempts"], "max_attempts": r["max_attempts"], "error": r["error"], "error_hint": r["error_hint"],
        "created_at": r["created_at"], "updated_at": r["updated_at"], "started_at": r["started_at"],
        "finished_at": r["finished_at"], "next_attempt_at": r["next_attempt_at"], "current_stage": r["current_stage"],
        "progress": r["progress"], "stages": jload(r["stages"], []),
        "video_title": (video["title"] or None) if video else None,
        "thumbnail_url": media_url(r["video_id"], "thumb") if video is not None and video["has_thumbnail"] else None,
    }


def project_obj(r: sqlite3.Row, count: int = 0) -> dict[str, Any]:
    return {"id": r["id"], "name": r["name"], "description": r["description"], "tech_stack": jload(r["tech_stack"], []),
            "repo_path": r["repo_path"], "repo_url": r["repo_url"], "authorized": bool(r["authorized"]),
            "notes": r["notes"], "created_at": r["created_at"], "video_count": count}


def prompt_obj(r: sqlite3.Row, mode_label: str) -> dict[str, Any]:
    return {"id": r["id"], "mode": r["mode"], "mode_label": mode_label, "title": r["title"], "content": r["content"],
            "video_ids": jload(r["video_ids"], []), "project_ids": jload(r["project_ids"], []), "status": r["status"],
            "starred": bool(r["starred"]), "created_at": r["created_at"], "char_count": len(r["content"])}


def list_videos(db: Database, *, q: str | None = None, category: str | None = None, tag: str | None = None,
                status: str | None = None, favorite: bool | None = None, project_id: int | None = None,
                platform: str | None = None, sort: str = "recent", limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
    where, args = ["1=1"], []
    if q:
        like = f"%{q.lower()}%"
        where.append("(lower(title) LIKE ? OR lower(coalesce(summary,'')) LIKE ? OR lower(tags) LIKE ? OR lower(coalesce(creator,'')) LIKE ?)")
        args += [like, like, like, like]
    if category:
        where.append("EXISTS (SELECT 1 FROM json_each(videos.categories) WHERE value = ?)")
        args.append(category)
    if tag:
        where.append("EXISTS (SELECT 1 FROM json_each(videos.tags) WHERE value = ?)")
        args.append(tag)
    if status:
        if status in IMPL_STATUSES:
            where.append("implementation_status = ?")
        else:
            where.append("status = ?")
        args.append(status)
    if favorite:
        where.append("favorite = 1")
    if project_id:
        where.append("EXISTS (SELECT 1 FROM video_projects vp WHERE vp.video_id = videos.id AND vp.project_id = ?)")
        args.append(project_id)
    if platform:
        where.append("platform = ?")
        args.append(platform)
    order = {"recent": "created_at DESC, id DESC", "oldest": "created_at ASC, id ASC",
             "title": "lower(title) ASC", "duration": "coalesce(duration_s,0) DESC"}.get(sort, "created_at DESC, id DESC")
    w = " AND ".join(where)
    total = db.one(f"SELECT count(*) AS n FROM videos WHERE {w}", args)["n"]
    rows = db.all(f"SELECT * FROM videos WHERE {w} ORDER BY {order} LIMIT ? OFFSET ?", [*args, limit, offset])
    pids = project_ids_for(db, [r["id"] for r in rows])
    return [video_summary(r, pids.get(r["id"])) for r in rows], total


def set_video_projects(db: Database, video_id: int, project_ids: list[int]) -> None:
    with db.tx() as con:
        con.execute("DELETE FROM video_projects WHERE video_id = ?", (video_id,))
        for pid in dict.fromkeys(project_ids):
            if con.execute("SELECT 1 FROM projects WHERE id = ?", (pid,)).fetchone():
                con.execute("INSERT OR IGNORE INTO video_projects(video_id, project_id) VALUES(?, ?)", (video_id, pid))


def add_video_projects(db: Database, video_id: int, project_ids: list[int]) -> None:
    with db.tx() as con:
        for pid in dict.fromkeys(project_ids):
            if con.execute("SELECT 1 FROM projects WHERE id = ?", (pid,)).fetchone():
                con.execute("INSERT OR IGNORE INTO video_projects(video_id, project_id) VALUES(?, ?)", (video_id, pid))


def stats(db: Database) -> dict[str, Any]:
    week_ago = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat().replace("+00:00", "Z")
    by_cat: dict[str, int] = {}
    for r in db.all("SELECT value AS c, count(*) AS n FROM videos, json_each(videos.categories) GROUP BY value"):
        by_cat[r["c"]] = r["n"]
    by_status = {r["implementation_status"]: r["n"] for r in db.all(
        "SELECT implementation_status, count(*) AS n FROM videos GROUP BY implementation_status")}
    by_platform = {r["platform"]: r["n"] for r in db.all("SELECT platform, count(*) AS n FROM videos GROUP BY platform")}
    durations, rtf = [], []
    for r in db.all("SELECT j.stages, v.duration_s FROM jobs j JOIN videos v ON v.id = j.video_id "
                    "WHERE j.status = 'done' AND j.scope = 'full' ORDER BY j.id DESC LIMIT 50"):
        st = jload(r["stages"], [])
        if any(s["status"] == "skipped" and s["key"] == "transcribe" for s in st):
            continue
        tot = sum(s.get("duration_s") or 0 for s in st)
        if tot:
            durations.append(tot)
            if r["duration_s"]:
                rtf.append(tot / r["duration_s"])
    return {
        "videos_total": db.one("SELECT count(*) AS n FROM videos WHERE status = 'ready'")["n"],
        "videos_this_week": db.one("SELECT count(*) AS n FROM videos WHERE status = 'ready' AND created_at >= ?", (week_ago,))["n"],
        "favorites": db.one("SELECT count(*) AS n FROM videos WHERE favorite = 1")["n"],
        "prompts_total": db.one("SELECT count(*) AS n FROM prompts")["n"],
        "by_category": by_cat, "by_status": {s: by_status.get(s, 0) for s in IMPL_STATUSES},
        "by_platform": by_platform,
        "avg_processing_seconds": round(sum(durations) / len(durations), 1) if durations else None,
        "avg_realtime_factor": round(sum(rtf) / len(rtf), 3) if rtf else None,
    }


def emb_to_blob(v: list[float]) -> bytes:
    a = np.asarray(v, dtype=np.float32)
    n = np.linalg.norm(a)
    return (a / n if n else a).tobytes()


def blob_to_emb(b: bytes | None) -> np.ndarray | None:
    return np.frombuffer(b, dtype=np.float32) if b else None


def now_plus(seconds: float) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).replace(microsecond=0).isoformat().replace("+00:00", "Z")


__all__ = ["STAGES", "STAGE_KEYS", "new_stages", "overall_progress", "video_summary", "video_detail", "job_obj",
           "project_obj", "prompt_obj", "list_videos", "set_video_projects", "add_video_projects", "stats",
           "emb_to_blob", "blob_to_emb", "now_plus", "utcnow", "jdump", "jload", "IMPL_STATUSES"]
