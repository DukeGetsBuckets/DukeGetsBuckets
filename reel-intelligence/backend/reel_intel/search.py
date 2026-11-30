"""Hybrid search: SQLite FTS5 (BM25) + embedding cosine similarity, plus related/duplicate lookup."""
from __future__ import annotations

import logging
import re

import numpy as np

from .db import Database, jload
from .store import blob_to_emb, project_ids_for, video_summary

log = logging.getLogger("reel_intel.search")


def fts_query(q: str) -> str:
    terms = re.findall(r"[\w#+.]+", q.lower())[:12]
    return " OR ".join(f'"{t}"*' if len(t) > 2 else f'"{t}"' for t in terms)


def index_video(db: Database, video_id: int, *, title: str, summary: str, transcript: str, visual: str,
                tags: list[str], tools: list[str]) -> None:
    with db.tx() as con:
        con.execute("DELETE FROM videos_fts WHERE rowid = ?", (video_id,))
        con.execute("INSERT INTO videos_fts(rowid, title, summary, transcript, visual, tags, tools) VALUES(?,?,?,?,?,?,?)",
                    (video_id, title, summary, transcript, visual, " ".join(tags), " ".join(tools)))


def remove_from_index(db: Database, video_id: int) -> None:
    db.execute("DELETE FROM videos_fts WHERE rowid = ?", (video_id,))


def _snippets(db: Database, video_id: int, q: str) -> list[dict]:
    fq = fts_query(q)
    out = []
    if not fq:
        return out
    try:
        r = db.one("SELECT snippet(videos_fts, 1, '«', '»', '…', 18) AS s1, snippet(videos_fts, 2, '«', '»', '…', 18) AS s2, "
                   "snippet(videos_fts, 3, '«', '»', '…', 14) AS s3 FROM videos_fts WHERE rowid = ? AND videos_fts MATCH ?",
                   (video_id, fq))
    except Exception:
        return out
    if r:
        for field, val in (("summary", r["s1"]), ("transcript", r["s2"]), ("on-screen", r["s3"])):
            if val and "«" in val:
                out.append({"field": field, "text": val})
    return out


def search(db: Database, q: str, query_vec: list[float] | None, limit: int = 20) -> list[dict]:
    scores: dict[int, dict] = {}
    fq = fts_query(q)
    if fq:
        try:
            rows = db.all("SELECT rowid, bm25(videos_fts, 6.0, 4.0, 1.0, 1.5, 3.0, 3.0) AS s FROM videos_fts "
                          "WHERE videos_fts MATCH ? ORDER BY s LIMIT 100", (fq,))
        except Exception as e:
            log.warning("fts error: %s", e)
            rows = []
        if rows:
            best = min(r["s"] for r in rows)  # bm25: more negative = better
            for r in rows:
                scores.setdefault(r["rowid"], {"kw": 0.0, "sem": 0.0})["kw"] = (r["s"] / best) if best else 0
    if query_vec is not None:
        qv = np.asarray(query_vec, dtype=np.float32)
        qv /= (np.linalg.norm(qv) or 1)
        for r in db.all("SELECT id, embedding FROM videos WHERE embedding IS NOT NULL"):
            e = blob_to_emb(r["embedding"])
            if e is None or e.shape != qv.shape:
                continue
            sim = float(np.dot(e, qv))
            if sim > 0.25:
                scores.setdefault(r["id"], {"kw": 0.0, "sem": 0.0})["sem"] = sim
    ranked = []
    for vid, s in scores.items():
        if query_vec is not None:
            score = 0.65 * s["sem"] + 0.35 * s["kw"]
        else:
            score = s["kw"]
        match = "hybrid" if s["kw"] and s["sem"] else ("semantic" if s["sem"] else "keyword")
        ranked.append((score, vid, match))
    ranked.sort(reverse=True)
    ranked = ranked[:limit]
    if not ranked:
        return []
    ids = [v for _, v, _ in ranked]
    rows = {r["id"]: r for r in db.all(f"SELECT * FROM videos WHERE id IN ({','.join('?' * len(ids))})", ids)}
    pids = project_ids_for(db, ids)
    out = []
    for score, vid, match in ranked:
        if vid in rows:
            out.append({"video": video_summary(rows[vid], pids.get(vid)), "score": round(score, 4), "match": match,
                        "snippets": _snippets(db, vid, q)})
    return out


def related(db: Database, video_id: int, limit: int = 8) -> tuple[list[dict], list[dict]]:
    from .media import frame_hash_similarity
    me = db.one("SELECT * FROM videos WHERE id = ?", (video_id,))
    if not me:
        return [], []
    my_vec = blob_to_emb(me["embedding"])
    my_tags = set(jload(me["tags"], [])) | set(jload(me["categories"], []))
    my_hashes = [int(h, 16) for h in (me["phash"] or "").split(",") if h]
    rel, dup = [], []
    for r in db.all("SELECT * FROM videos WHERE id != ?", (video_id,)):
        reasons, score = [], 0.0
        if my_vec is not None and r["embedding"]:
            e = blob_to_emb(r["embedding"])
            if e is not None and e.shape == my_vec.shape:
                score = float(np.dot(my_vec, e))
                reasons.append(f"semantic similarity {score:.2f}")
        shared = my_tags & (set(jload(r["tags"], [])) | set(jload(r["categories"], [])))
        if shared:
            score += 0.04 * len(shared)
            reasons.append("shared: " + ", ".join(sorted(shared)[:4]))
        other_hashes = [int(h, 16) for h in (r["phash"] or "").split(",") if h]
        fsim = frame_hash_similarity(my_hashes, other_hashes)
        same_file = me["file_sha256"] and me["file_sha256"] == r["file_sha256"]
        dur_close = me["duration_s"] and r["duration_s"] and abs(me["duration_s"] - r["duration_s"]) <= max(2.0, 0.15 * me["duration_s"])
        is_dup = same_file or (fsim >= 0.8 and dur_close) or (score >= 0.97 and dur_close)
        entry = {"video_id": r["id"], "row": r, "score": round(min(score, 1.0) if not is_dup else max(fsim, score, 0.99 if same_file else 0), 3),
                 "reason": "; ".join(reasons) if not is_dup else (
                     "identical file" if same_file else f"{int(fsim * 100)}% matching frames, similar duration")}
        if is_dup:
            dup.append(entry)
        elif score >= 0.45 or len(shared) >= 2:
            rel.append(entry)
    rel.sort(key=lambda x: -x["score"])
    dup.sort(key=lambda x: -x["score"])
    ids = [x["video_id"] for x in rel[:limit] + dup]
    pids = project_ids_for(db, ids)
    fmt = lambda xs: [{"video": video_summary(x["row"], pids.get(x["video_id"])), "score": x["score"], "reason": x["reason"]} for x in xs]
    return fmt(rel[:limit]), fmt(dup)
