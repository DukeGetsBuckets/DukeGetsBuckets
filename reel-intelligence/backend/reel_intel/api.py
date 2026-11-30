"""FastAPI application: REST API, SSE, authenticated media, and the static UI."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import exporter, hardware, prompts, store
from .config import VERSION, AppConfig
from .db import jdump, jload, utcnow
from .fetch import MEDIA_EXTS, ffmpeg_binaries
from .pipeline import Services, Worker
from .projects import ScanError, detect_stack
from .search import related, remove_from_index, search
from .security import (SESSION_COOKIE, SESSION_TTL_S, LoginThrottle, ValidationError, extract_urls, make_session,
                       parse_source_url, token_matches, verify_session)

log = logging.getLogger("reel_intel.api")


# ---------------------------------------------------------------------------- request models
class LoginBody(BaseModel):
    token: str = Field(..., max_length=256)


class IngestBody(BaseModel):
    url: str | None = Field(None, max_length=4096)
    urls: list[str] | None = Field(None, max_length=100)
    text: str | None = Field(None, max_length=20000)
    project_ids: list[int] = Field(default_factory=list, max_length=50)


class VideoPatch(BaseModel):
    favorite: bool | None = None
    implementation_status: str | None = None
    categories: list[str] | None = Field(None, max_length=10)
    tags: list[str] | None = Field(None, max_length=30)
    project_ids: list[int] | None = Field(None, max_length=50)
    notes: str | None = Field(None, max_length=50000)
    title: str | None = Field(None, max_length=200)


class ReanalyzeBody(BaseModel):
    scope: str = "analysis"


class ProjectBody(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    description: str = Field("", max_length=4000)
    tech_stack: list[str] = Field(default_factory=list, max_length=50)
    repo_path: str | None = Field(None, max_length=1000)
    repo_url: str | None = Field(None, max_length=1000)
    authorized: bool = False
    notes: str = Field("", max_length=8000)


class GenerateBody(BaseModel):
    video_ids: list[int] = Field(..., min_length=1, max_length=25)
    mode: str
    project_ids: list[int] = Field(default_factory=list, max_length=25)
    extra_instructions: str | None = Field(None, max_length=8000)


class PromptPatch(BaseModel):
    status: str | None = None
    starred: bool | None = None


# ---------------------------------------------------------------------------- app factory
def create_app(config: AppConfig | None = None, *, start_worker: bool = True, web_dir: str | None = None) -> FastAPI:
    config = config or AppConfig()
    svc = Services(config)
    throttle = LoginThrottle()
    app = FastAPI(title="Reel Intelligence", version=VERSION, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.svc = svc
    sys_cache: dict[str, Any] = {"t": 0.0, "v": None}

    @app.on_event("startup")
    def _start() -> None:
        if start_worker:
            svc.worker = Worker(svc)
            svc.worker.start()

    @app.on_event("shutdown")
    def _stop() -> None:
        if svc.worker:
            svc.worker.stop()

    # ------------------------------------------------------------------ middleware
    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        # CSRF defence for cookie-authenticated, state-changing requests. The UI always sends the custom
        # X-RI-Client header, which browsers cannot attach cross-origin without a CORS preflight (never
        # granted here). This keeps working behind HTTPS proxies such as `tailscale serve` that may rewrite
        # the Host header. Bearer-token clients (iOS Shortcut) are not cookie-based and are exempt.
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path.startswith("/api/") \
                and not request.headers.get("authorization") and not request.headers.get("x-ri-client"):
            origin = request.headers.get("origin") or request.headers.get("referer")
            host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
            if not origin or urlsplit(origin).netloc != host:
                return JSONResponse({"detail": "Cross-origin request blocked"}, status_code=403)
        resp: Response = await call_next(request)
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        resp.headers.setdefault("Referrer-Policy", "no-referrer")
        resp.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if not request.url.path.startswith("/api/"):
            resp.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self' data:; "
                "worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
        else:
            resp.headers.setdefault("Cache-Control", "no-store")
        return resp

    # ------------------------------------------------------------------ auth
    def is_authed(request: Request) -> bool:
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            return token_matches(config.access_token, auth[7:])
        return verify_session(config.session_key, request.cookies.get(SESSION_COOKIE))

    def require_auth(request: Request) -> None:
        if not is_authed(request):
            raise HTTPException(401, "Authentication required")

    def set_cookie(request: Request, resp: Response) -> None:
        secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
        resp.set_cookie(SESSION_COOKIE, make_session(config.session_key), max_age=SESSION_TTL_S, httponly=True,
                        samesite="lax", secure=secure, path="/")

    @app.get("/api/health")
    def health() -> dict:
        return {"ok": True, "version": VERSION}

    @app.post("/api/auth/login")
    def login(body: LoginBody, request: Request) -> Response:
        client = request.client.host if request.client else "unknown"
        if throttle.blocked(client):
            raise HTTPException(429, "Too many failed attempts. Wait 10 minutes and try again.")
        if not token_matches(config.access_token, body.token):
            throttle.fail(client)
            time.sleep(0.5)
            raise HTTPException(401, "Invalid access token")
        throttle.reset(client)
        resp = JSONResponse({"ok": True})
        set_cookie(request, resp)
        return resp

    @app.post("/api/auth/logout")
    def logout() -> Response:
        resp = JSONResponse({"ok": True})
        resp.delete_cookie(SESSION_COOKIE, path="/")
        return resp

    @app.get("/api/auth/status")
    def auth_status(request: Request) -> dict:
        return {"authenticated": is_authed(request)}

    auth = [Depends(require_auth)]

    # ------------------------------------------------------------------ system
    def ffmpeg_version() -> str | None:
        ff, _ = ffmpeg_binaries()
        if not ff:
            return None
        try:
            out = subprocess.run([ff, "-version"], capture_output=True, text=True, timeout=5,
                                 creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout
            return out.split("\n")[0].replace("ffmpeg version ", "").split(" ")[0]
        except Exception:
            return None

    @app.get("/api/system", dependencies=auth)
    def system() -> dict:
        if sys_cache["v"] and time.time() - sys_cache["t"] < 5:
            return sys_cache["v"]
        s = config.settings
        hw = hardware.snapshot()
        vram = hw["gpus"][0]["vram_total_mb"] if hw["gpus"] else None
        llm = svc.llm
        reachable = llm.reachable()
        avail = llm.models(refresh=True) if reachable else []
        resolved = svc.resolved_models() if reachable else {"text": None, "vision": None, "embed": None}
        wm, wd, wc = svc.whisper.resolve(s.whisper_model, s.whisper_device, s.whisper_compute_type)
        recs = []
        if hw["gpus"] and not hw["cuda_ctranslate2"]:
            recs.append("An NVIDIA GPU was detected but CTranslate2 cannot use CUDA. Run the installer's GPU step "
                        "(installs cuBLAS/cuDNN wheels) or update the NVIDIA driver.")
        if svc.whisper.last_fallback_reason:
            recs.append("Last GPU transcription failed and fell back to CPU: " + svc.whisper.last_fallback_reason)
        if not reachable:
            recs.append(f"No local LLM server at {s.llm_base_url}. Install Ollama and run `ollama serve`.")
        else:
            pulls = hardware.recommended_pulls(vram)
            if not resolved["text"]:
                recs.append(f"No suitable text model installed. Run: ollama pull {pulls['text']}")
            if not resolved["vision"] and s.enable_vision:
                recs.append(f"No vision-capable model installed. Run: ollama pull {pulls['vision']}")
            if not resolved["embed"]:
                recs.append(f"No embedding model installed (semantic search disabled). Run: ollama pull {pulls['embed']}")
        if not ffmpeg_binaries()[0]:
            recs.append("FFmpeg not found on PATH. Install it with: winget install Gyan.FFmpeg")
        sd = config.storage_dir
        used = sum(f.stat().st_size for f in sd.rglob("*") if f.is_file()) if sd.exists() else 0
        free = shutil.disk_usage(sd).free
        q = {r["status"]: r["n"] for r in svc.db.all("SELECT status, count(*) AS n FROM jobs GROUP BY status")}
        try:
            import yt_dlp.version
            ytv = yt_dlp.version.__version__
        except Exception:
            ytv = None
        out = {
            "version": VERSION, "hardware": {k: hw[k] for k in ("os", "cpu", "ram_gb", "gpus")},
            "models": {
                "whisper": {"model": wm, "device": wd, "compute_type": wc, "loaded": svc.whisper.loaded is not None,
                            "cuda_available": hw["cuda_ctranslate2"]},
                "llm": {"provider": llm.provider(), "base_url": s.llm_base_url, "reachable": reachable,
                        "text_model": resolved["text"], "vision_model": resolved["vision"],
                        "embed_model": resolved["embed"], "available": avail},
                "ocr": {"engine": "rapidocr-onnxruntime", "available": True},
                "ffmpeg": {"version": ffmpeg_version(), "available": bool(ffmpeg_binaries()[0])},
                "ytdlp": {"version": ytv},
            },
            "storage": {"dir": str(sd), "data_dir": str(config.data_dir), "used_bytes": used, "free_bytes": free},
            "queue": {k: q.get(k, 0) for k in ("queued", "running", "failed", "needs_upload", "done")},
            "recommendations": recs,
        }
        sys_cache.update(t=time.time(), v=out)
        return out

    @app.post("/api/system/selftest", dependencies=auth)
    def selftest() -> dict:
        from .selftest import run_selftest
        return {"results": run_selftest(svc)}

    @app.get("/api/stats", dependencies=auth)
    def get_stats() -> dict:
        return store.stats(svc.db)

    # ------------------------------------------------------------------ settings
    @app.get("/api/settings", dependencies=auth)
    def get_settings() -> dict:
        return config.settings.model_dump()

    @app.put("/api/settings", dependencies=auth)
    def put_settings(patch: dict[str, Any]) -> dict:
        old_storage = config.storage_dir
        if "storage_dir" in patch and patch["storage_dir"] and svc.worker and svc.worker.current_job:
            raise HTTPException(409, "Wait for the current job to finish before changing the storage folder.")
        try:
            new = config.update_settings(patch)
        except Exception as e:
            raise HTTPException(422, str(e).split("\n")[-1] if "validation" in str(e).lower() else str(e))
        new_storage = config.storage_dir
        if new_storage.resolve() != old_storage.resolve():
            for d in old_storage.glob("v*"):
                if d.is_dir() and not (new_storage / d.name).exists():
                    shutil.move(str(d), new_storage / d.name)
        sys_cache["v"] = None
        return new.model_dump()

    @app.post("/api/settings/rotate-token", dependencies=auth)
    def rotate_token(request: Request) -> Response:
        tok = config.rotate_token()
        resp = JSONResponse({"token": tok})
        set_cookie(request, resp)
        return resp

    # ------------------------------------------------------------------ ingest
    def new_job(video_id: int, *, source_type: str, source_url: str | None, platform: str,
                upload_path: str | None = None, scope: str = "full") -> int:
        now = utcnow()
        return svc.db.execute(
            "INSERT INTO jobs(video_id, status, scope, source_type, source_url, platform, upload_path, max_attempts, "
            "created_at, updated_at, stages) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (video_id, "queued", scope, source_type, source_url, platform, upload_path,
             config.settings.max_attempts, now, now, jdump(store.new_stages())))

    def new_video(platform: str, source_url: str | None, canonical_key: str | None, title: str = "") -> int:
        return svc.db.execute(
            "INSERT INTO videos(platform, source_url, canonical_key, title, created_at, status) VALUES(?,?,?,?,?,?)",
            (platform, source_url, canonical_key, title, utcnow(), "processing"))

    def announce(job_id: int | None, video_id: int, created: bool) -> None:
        if svc.worker:
            svc.worker.wake()
        if created:
            svc.events.publish("video", {"id": video_id, "action": "created"})
        if job_id:
            r = svc.db.one("SELECT * FROM jobs WHERE id = ?", (job_id,))
            v = svc.db.one("SELECT * FROM videos WHERE id = ?", (video_id,))
            svc.events.publish("job", store.job_obj(r, v))

    def ingest_one(url: str, project_ids: list[int]) -> dict:
        src = parse_source_url(url, config.settings.allow_direct_urls)
        existing = svc.db.one("SELECT * FROM videos WHERE canonical_key = ?", (src.canonical_key,)) if src.canonical_key else None
        if existing:
            if project_ids:
                store.add_video_projects(svc.db, existing["id"], project_ids)
            active = svc.db.one("SELECT id FROM jobs WHERE video_id = ? AND status IN ('queued','running') ORDER BY id DESC",
                                (existing["id"],))
            if existing["status"] == "ready":
                return {"job_id": None, "video_id": existing["id"], "status": "duplicate", "duplicate_of": existing["id"],
                        "message": "Already in your library"}
            if active:
                return {"job_id": active["id"], "video_id": existing["id"], "status": "queued", "duplicate_of": existing["id"],
                        "message": "Already being processed"}
            if existing["status"] == "needs_upload":
                j = svc.db.one("SELECT id FROM jobs WHERE video_id = ? ORDER BY id DESC", (existing["id"],))
                return {"job_id": j["id"] if j else None, "video_id": existing["id"], "status": "needs_upload",
                        "duplicate_of": existing["id"],
                        "message": "This link could not be downloaded earlier — upload the video file instead"}
            jid = new_job(existing["id"], source_type="url", source_url=src.url, platform=src.platform)
            svc.db.update("videos", existing["id"], {"status": "processing"})
            announce(jid, existing["id"], False)
            return {"job_id": jid, "video_id": existing["id"], "status": "queued", "duplicate_of": None,
                    "message": "Re-queued"}
        label = {"instagram": "Instagram", "tiktok": "TikTok", "youtube": "YouTube", "web": "Web"}[src.platform]
        ident = (src.canonical_key or "").split(":", 1)[-1] if src.platform != "web" else src.url.split("/")[-1][:60]
        vid = new_video(src.platform, src.url, src.canonical_key, f"{label} {src.kind} {ident}".strip())
        if project_ids:
            store.add_video_projects(svc.db, vid, project_ids)
        jid = new_job(vid, source_type="url", source_url=src.url, platform=src.platform)
        announce(jid, vid, True)
        return {"job_id": jid, "video_id": vid, "status": "queued", "duplicate_of": None, "message": "Queued"}

    @app.post("/api/ingest", dependencies=auth)
    def ingest(body: IngestBody) -> dict:
        inputs: list[str] = []
        if body.url:
            found = extract_urls(body.url)
            inputs += found or [body.url.strip()]
        for u in body.urls or []:
            if u and u.strip():
                found = extract_urls(u)
                inputs += found or [u.strip()]
        if body.text:
            inputs += extract_urls(body.text)
        inputs = list(dict.fromkeys(i for i in inputs if i))
        if not inputs:
            raise HTTPException(422, "No video link found. Share an Instagram, TikTok or YouTube link, or upload a file.")
        if len(inputs) > 100:
            raise HTTPException(422, "At most 100 links per batch")
        jobs, rejected = [], []
        for u in inputs:
            try:
                jobs.append(ingest_one(u, body.project_ids))
            except ValidationError as e:
                rejected.append({"input": u[:300], "reason": str(e)})
        return {"jobs": jobs, "rejected": rejected}

    @app.post("/api/upload", dependencies=auth)
    async def upload(files: list[UploadFile] = File(...), source_url: str | None = Form(None),
                     job_id: int | None = Form(None)) -> dict:
        import hashlib
        s = config.settings
        max_bytes = s.max_upload_mb * 1024 * 1024
        if job_id is not None and len(files) != 1:
            raise HTTPException(422, "Attach exactly one file to a job")
        src = None
        if source_url:
            try:
                src = parse_source_url(source_url, True)
            except ValidationError as e:
                raise HTTPException(422, f"Original link: {e}")
        results, rejected = [], []
        for f in files[:50]:
            name = (f.filename or "upload").replace("\\", "/").split("/")[-1][:200]
            ext = Path(name).suffix.lower()
            if ext not in MEDIA_EXTS:
                rejected.append({"input": name, "reason": f"Unsupported file type '{ext or '?'}'. Use MP4, MOV, WEBM, MKV or audio files."})
                continue
            tmp = config.tmp_dir / f"{secrets.token_hex(8)}{ext}"
            h = hashlib.sha256()
            size = 0
            try:
                with open(tmp, "wb") as out:
                    while chunk := await f.read(1 << 20):
                        size += len(chunk)
                        if size > max_bytes:
                            raise HTTPException(413, f"{name} exceeds the {s.max_upload_mb} MB upload limit")
                        h.update(chunk)
                        out.write(chunk)
            except HTTPException as e:
                tmp.unlink(missing_ok=True)
                rejected.append({"input": name, "reason": e.detail})
                continue
            if size == 0:
                tmp.unlink(missing_ok=True)
                rejected.append({"input": name, "reason": "Empty file"})
                continue
            sha = h.hexdigest()
            dup = svc.db.one("SELECT id FROM videos WHERE file_sha256 = ? AND status = 'ready'", (sha,))
            if dup:
                tmp.unlink(missing_ok=True)
                results.append({"job_id": None, "video_id": dup["id"], "status": "duplicate", "duplicate_of": dup["id"],
                                "message": f"{name} is already in your library"})
                continue
            if job_id is not None:
                j = svc.db.one("SELECT * FROM jobs WHERE id = ?", (job_id,))
                if not j:
                    tmp.unlink(missing_ok=True)
                    raise HTTPException(404, "Job not found")
                if j["status"] in ("queued", "running"):
                    tmp.unlink(missing_ok=True)
                    raise HTTPException(409, "That job is already processing")
                stages = jload(j["stages"], store.new_stages())
                for st in stages:
                    if st["key"] != "validate":
                        st.update(status="pending", detail=None, progress=None, started_at=None, finished_at=None, duration_s=None)
                    else:
                        st.update(status="pending")
                svc.db.update("jobs", job_id, {"upload_path": str(tmp), "status": "queued", "attempts": 0, "error": None,
                                               "error_hint": None, "stages": jdump(stages), "updated_at": utcnow(),
                                               "finished_at": None, "next_attempt_at": None, "progress": 0})
                svc.db.update("videos", j["video_id"], {"status": "processing", "file_sha256": None})
                announce(job_id, j["video_id"], False)
                results.append({"job_id": job_id, "video_id": j["video_id"], "status": "queued", "duplicate_of": None,
                                "message": "File attached — processing"})
                continue
            if src and src.canonical_key:
                ex = svc.db.one("SELECT * FROM videos WHERE canonical_key = ?", (src.canonical_key,))
                if ex and ex["status"] != "ready":
                    jid = new_job(ex["id"], source_type="upload", source_url=src.url, platform=src.platform, upload_path=str(tmp))
                    svc.db.update("videos", ex["id"], {"status": "processing"})
                    announce(jid, ex["id"], False)
                    results.append({"job_id": jid, "video_id": ex["id"], "status": "queued", "duplicate_of": None,
                                    "message": "Attached to the existing entry for that link"})
                    continue
                if ex:
                    tmp.unlink(missing_ok=True)
                    results.append({"job_id": None, "video_id": ex["id"], "status": "duplicate", "duplicate_of": ex["id"],
                                    "message": "That link is already in your library"})
                    continue
            platform = src.platform if src else "upload"
            vid = new_video(platform, src.url if src else None, src.canonical_key if src else None, Path(name).stem[:200])
            jid = new_job(vid, source_type="upload", source_url=src.url if src else None, platform=platform, upload_path=str(tmp))
            announce(jid, vid, True)
            results.append({"job_id": jid, "video_id": vid, "status": "queued", "duplicate_of": None, "message": "Queued"})
        if not results and rejected:
            raise HTTPException(422, rejected[0]["reason"])
        return {"jobs": results, "rejected": rejected}

    # ------------------------------------------------------------------ jobs
    def job_with_video(r) -> dict:
        v = svc.db.one("SELECT * FROM videos WHERE id = ?", (r["video_id"],))
        return store.job_obj(r, v)

    @app.get("/api/jobs", dependencies=auth)
    def list_jobs(status: str | None = None, limit: int = Query(100, ge=1, le=500)) -> dict:
        if status:
            rows = svc.db.all("SELECT * FROM jobs WHERE status = ? ORDER BY id DESC LIMIT ?", (status, limit))
        else:
            rows = svc.db.all("SELECT * FROM jobs ORDER BY id DESC LIMIT ?", (limit,))
        return {"jobs": [job_with_video(r) for r in rows]}

    def get_job_row(job_id: int):
        r = svc.db.one("SELECT * FROM jobs WHERE id = ?", (job_id,))
        if not r:
            raise HTTPException(404, "Job not found")
        return r

    @app.get("/api/jobs/{job_id}", dependencies=auth)
    def get_job(job_id: int) -> dict:
        return job_with_video(get_job_row(job_id))

    @app.post("/api/jobs/{job_id}/retry", dependencies=auth)
    def retry_job(job_id: int) -> dict:
        r = get_job_row(job_id)
        if r["status"] in ("queued", "running"):
            raise HTTPException(409, "Job is already queued or running")
        if r["status"] == "needs_upload" and not r["upload_path"]:
            pass  # allow another attempt at retrieval
        stages = jload(r["stages"], store.new_stages())
        for st in stages:
            if st["status"] in ("failed", "running"):
                st.update(status="pending", detail=None, progress=None)
        svc.db.update("jobs", job_id, {"status": "queued", "attempts": 0, "error": None, "error_hint": None,
                                       "stages": jdump(stages), "next_attempt_at": None, "finished_at": None,
                                       "updated_at": utcnow()})
        svc.db.update("videos", r["video_id"], {"status": "processing"})
        announce(job_id, r["video_id"], False)
        return job_with_video(get_job_row(job_id))

    @app.post("/api/jobs/{job_id}/cancel", dependencies=auth)
    def cancel_job(job_id: int) -> dict:
        r = get_job_row(job_id)
        if r["status"] == "running" and svc.worker:
            svc.worker.cancel(job_id)
        elif r["status"] in ("queued", "needs_upload"):
            svc.db.update("jobs", job_id, {"status": "cancelled", "finished_at": utcnow(), "updated_at": utcnow(),
                                           "error": "Cancelled by user"})
            v = svc.db.one("SELECT status FROM videos WHERE id = ?", (r["video_id"],))
            if v and v["status"] != "ready":
                svc.db.update("videos", r["video_id"], {"status": "failed"})
            announce(job_id, r["video_id"], False)
        return job_with_video(get_job_row(job_id))

    @app.delete("/api/jobs/{job_id}", dependencies=auth)
    def delete_job(job_id: int) -> dict:
        r = get_job_row(job_id)
        if r["status"] == "running":
            raise HTTPException(409, "Cancel the job before deleting it")
        svc.db.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
        v = svc.db.one("SELECT * FROM videos WHERE id = ?", (r["video_id"],))
        if v and v["status"] != "ready" and not svc.db.one("SELECT 1 FROM jobs WHERE video_id = ?", (v["id"],)):
            _delete_video(v["id"])  # orphaned, never-finished entry
        return {"ok": True}

    # ------------------------------------------------------------------ SSE
    @app.get("/api/events", dependencies=auth)
    async def events(request: Request) -> StreamingResponse:
        q = svc.events.subscribe()

        async def gen():
            try:
                yield "retry: 3000\n\n"
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        msg = await asyncio.wait_for(q.get(), timeout=15)
                        yield msg
                    except asyncio.TimeoutError:
                        yield f"event: ping\ndata: {int(time.time())}\n\n"
            finally:
                svc.events.unsubscribe(q)

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    # ------------------------------------------------------------------ videos
    def get_video_row(video_id: int):
        r = svc.db.one("SELECT * FROM videos WHERE id = ?", (video_id,))
        if not r:
            raise HTTPException(404, "Video not found")
        return r

    @app.get("/api/videos", dependencies=auth)
    def videos(q: str | None = Query(None, max_length=200), category: str | None = None, tag: str | None = None,
               status: str | None = None, favorite: int | None = None, project_id: int | None = None,
               platform: str | None = None, sort: str = "recent", limit: int = Query(50, ge=1, le=500),
               offset: int = Query(0, ge=0)) -> dict:
        items, total = store.list_videos(svc.db, q=q, category=category, tag=tag, status=status, favorite=bool(favorite),
                                         project_id=project_id, platform=platform, sort=sort, limit=limit, offset=offset)
        return {"items": items, "total": total}

    @app.get("/api/videos/{video_id}", dependencies=auth)
    def video(video_id: int) -> dict:
        return store.video_detail(svc.db, get_video_row(video_id))

    @app.patch("/api/videos/{video_id}", dependencies=auth)
    def patch_video(video_id: int, body: VideoPatch) -> dict:
        get_video_row(video_id)
        fields: dict[str, Any] = {}
        if body.favorite is not None:
            fields["favorite"] = int(body.favorite)
        if body.implementation_status is not None:
            if body.implementation_status not in store.IMPL_STATUSES:
                raise HTTPException(422, "Invalid implementation status")
            fields["implementation_status"] = body.implementation_status
        if body.categories is not None:
            allowed = {c["key"] for c in config.settings.categories}
            fields["categories"] = jdump([c for c in dict.fromkeys(body.categories) if c in allowed])
        if body.tags is not None:
            fields["tags"] = jdump([t.strip().lower()[:32] for t in dict.fromkeys(body.tags) if t.strip()])
        if body.notes is not None:
            fields["notes"] = body.notes
        if body.title is not None and body.title.strip():
            fields["title"] = body.title.strip()
            meta = jload(get_video_row(video_id)["metadata"], {})
            meta["title_source"] = "user"
            fields["metadata"] = jdump(meta)
        svc.db.update("videos", video_id, fields)
        if body.project_ids is not None:
            store.set_video_projects(svc.db, video_id, body.project_ids)
        svc.events.publish("video", {"id": video_id, "action": "updated"})
        return store.video_detail(svc.db, get_video_row(video_id))

    def _delete_video(video_id: int) -> None:
        svc.db.execute("DELETE FROM videos WHERE id = ?", (video_id,))
        remove_from_index(svc.db, video_id)
        d = config.storage_dir / f"v{video_id:06d}"
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
        svc.events.publish("video", {"id": video_id, "action": "deleted"})

    @app.delete("/api/videos/{video_id}", dependencies=auth)
    def delete_video(video_id: int) -> dict:
        get_video_row(video_id)
        if svc.db.one("SELECT 1 FROM jobs WHERE video_id = ? AND status = 'running'", (video_id,)):
            raise HTTPException(409, "This video is being processed. Cancel the job first.")
        _delete_video(video_id)
        return {"ok": True}

    @app.post("/api/videos/{video_id}/reanalyze", dependencies=auth)
    def reanalyze(video_id: int, body: ReanalyzeBody) -> dict:
        v = get_video_row(video_id)
        if body.scope not in ("analysis", "full"):
            raise HTTPException(422, "scope must be 'analysis' or 'full'")
        if svc.db.one("SELECT 1 FROM jobs WHERE video_id = ? AND status IN ('queued','running')", (video_id,)):
            raise HTTPException(409, "This video is already queued")
        if body.scope == "analysis" and not v["transcript"]:
            raise HTTPException(409, "No transcript yet — run a full reprocess instead")
        if body.scope == "full":
            has_file = v["video_file"] and (config.video_dir(video_id) / v["video_file"]).exists()
            if not has_file and not v["source_url"]:
                raise HTTPException(409, "The original file was not kept and there is no source link. Upload it again.")
            svc.db.update("videos", video_id, {"transcript": None, "frames": "[]", "analysis": None, "injection_flags": "[]",
                                               "warnings": "[]", "file_sha256": None if not has_file else v["file_sha256"]})
        jid = new_job(video_id, source_type="url" if v["source_url"] and not v["video_file"] else "upload",
                      source_url=v["source_url"], platform=v["platform"], scope=body.scope)
        svc.db.update("videos", video_id, {"status": "processing"})
        announce(jid, video_id, False)
        return job_with_video(get_job_row(jid))

    @app.get("/api/videos/{video_id}/related", dependencies=auth)
    def video_related(video_id: int) -> dict:
        get_video_row(video_id)
        rel, dup = related(svc.db, video_id)
        return {"related": rel, "duplicates": dup}

    def projects_by_id() -> dict[int, str]:
        return {r["id"]: r["name"] for r in svc.db.all("SELECT id, name FROM projects")}

    @app.get("/api/videos/{video_id}/export", dependencies=auth)
    def export_video(video_id: int, format: str = "md") -> Response:
        d = store.video_detail(svc.db, get_video_row(video_id))
        slug = "".join(c if c.isalnum() else "-" for c in d["title"].lower())[:60].strip("-") or f"video-{video_id}"
        if format == "json":
            return Response(json.dumps(d, indent=2, ensure_ascii=False), media_type="application/json",
                            headers={"Content-Disposition": f'attachment; filename="{slug}.json"'})
        return PlainTextResponse(exporter.video_markdown(d, projects_by_id()), media_type="text/markdown",
                                 headers={"Content-Disposition": f'attachment; filename="{slug}.md"'})

    @app.get("/api/export", dependencies=auth)
    def export_all(format: str = "md") -> Response:
        rows = svc.db.all("SELECT * FROM videos ORDER BY created_at DESC")
        details = [store.video_detail(svc.db, r) for r in rows]
        stamp = time.strftime("%Y-%m-%d")
        if format == "json":
            payload = {"exported_at": utcnow(), "version": VERSION, "videos": details,
                       "projects": [store.project_obj(r) for r in svc.db.all("SELECT * FROM projects")]}
            return Response(json.dumps(payload, indent=2, ensure_ascii=False), media_type="application/json",
                            headers={"Content-Disposition": f'attachment; filename="reel-intelligence-{stamp}.json"'})
        return PlainTextResponse(exporter.library_markdown(details, projects_by_id()), media_type="text/markdown",
                                 headers={"Content-Disposition": f'attachment; filename="reel-intelligence-{stamp}.md"'})

    # ------------------------------------------------------------------ media
    def media_file(video_id: int, rel: str) -> FileResponse:
        base = (config.storage_dir / f"v{video_id:06d}").resolve()
        p = (base / rel).resolve()
        if base not in p.parents or not p.is_file():
            raise HTTPException(404, "Not found")
        return FileResponse(p, headers={"Cache-Control": "private, max-age=86400"})

    @app.get("/api/media/{video_id}/thumbnail.jpg", dependencies=auth)
    def thumb(video_id: int) -> FileResponse:
        return media_file(video_id, "thumbnail.jpg")

    @app.get("/api/media/{video_id}/frames/{index}.jpg", dependencies=auth)
    def frame(video_id: int, index: int) -> FileResponse:
        return media_file(video_id, f"frames/{int(index)}.jpg")

    @app.get("/api/media/{video_id}/video", dependencies=auth)
    def video_file(video_id: int) -> FileResponse:
        v = get_video_row(video_id)
        if not v["video_file"]:
            raise HTTPException(404, "The original video file was not kept")
        return media_file(video_id, v["video_file"])

    # ------------------------------------------------------------------ projects
    def project_counts() -> dict[int, int]:
        return {r["project_id"]: r["n"] for r in svc.db.all("SELECT project_id, count(*) AS n FROM video_projects GROUP BY project_id")}

    def get_project_row(pid: int):
        r = svc.db.one("SELECT * FROM projects WHERE id = ?", (pid,))
        if not r:
            raise HTTPException(404, "Project not found")
        return r

    def clean_project(body: ProjectBody) -> dict[str, Any]:
        repo_path = (body.repo_path or "").strip() or None
        if repo_path and not Path(repo_path).expanduser().is_absolute():
            raise HTTPException(422, "Repository path must be absolute (e.g. C:\\Users\\me\\code\\project)")
        return {"name": body.name.strip(), "description": body.description.strip(),
                "tech_stack": jdump([t.strip()[:40] for t in dict.fromkeys(body.tech_stack) if t.strip()]),
                "repo_path": repo_path, "repo_url": (body.repo_url or "").strip() or None,
                "authorized": int(body.authorized), "notes": body.notes}

    @app.get("/api/projects", dependencies=auth)
    def list_projects() -> dict:
        counts = project_counts()
        return {"projects": [store.project_obj(r, counts.get(r["id"], 0))
                             for r in svc.db.all("SELECT * FROM projects ORDER BY lower(name)")]}

    @app.post("/api/projects", dependencies=auth)
    def create_project(body: ProjectBody) -> dict:
        f = clean_project(body)
        if svc.db.one("SELECT 1 FROM projects WHERE lower(name) = lower(?)", (f["name"],)):
            raise HTTPException(409, "A project with that name already exists")
        pid = svc.db.execute(
            "INSERT INTO projects(name, description, tech_stack, repo_path, repo_url, authorized, notes, created_at) "
            "VALUES(?,?,?,?,?,?,?,?)", (f["name"], f["description"], f["tech_stack"], f["repo_path"], f["repo_url"],
                                        f["authorized"], f["notes"], utcnow()))
        return store.project_obj(get_project_row(pid))

    @app.put("/api/projects/{pid}", dependencies=auth)
    def update_project(pid: int, body: ProjectBody) -> dict:
        get_project_row(pid)
        f = clean_project(body)
        if svc.db.one("SELECT 1 FROM projects WHERE lower(name) = lower(?) AND id != ?", (f["name"], pid)):
            raise HTTPException(409, "A project with that name already exists")
        svc.db.update("projects", pid, f)
        return store.project_obj(get_project_row(pid), project_counts().get(pid, 0))

    @app.delete("/api/projects/{pid}", dependencies=auth)
    def delete_project(pid: int) -> dict:
        get_project_row(pid)
        svc.db.execute("DELETE FROM projects WHERE id = ?", (pid,))
        return {"ok": True}

    @app.post("/api/projects/{pid}/scan", dependencies=auth)
    def scan_project(pid: int) -> dict:
        r = get_project_row(pid)
        if not r["authorized"]:
            raise HTTPException(403, "This repository is not authorized for inspection. Enable 'Authorized' first.")
        if not r["repo_path"]:
            raise HTTPException(422, "Set a repository path first")
        try:
            detected = detect_stack(r["repo_path"])
        except ScanError as e:
            raise HTTPException(422, str(e))
        merged = list(dict.fromkeys(jload(r["tech_stack"], []) + detected))
        svc.db.update("projects", pid, {"tech_stack": jdump(merged)})
        return store.project_obj(get_project_row(pid), project_counts().get(pid, 0))

    # ------------------------------------------------------------------ prompts
    @app.get("/api/prompt-modes", dependencies=auth)
    def prompt_modes() -> dict:
        return {"modes": prompts.list_modes()}

    def mode_label(m: str) -> str:
        return prompts.MODES.get(m, {}).get("label", m)

    @app.post("/api/prompts/generate", dependencies=auth)
    def generate_prompt(body: GenerateBody) -> dict:
        if body.mode not in prompts.MODES:
            raise HTTPException(422, "Unknown prompt mode")
        vids = []
        for vid in dict.fromkeys(body.video_ids):
            r = svc.db.one("SELECT * FROM videos WHERE id = ?", (vid,))
            if not r:
                raise HTTPException(404, f"Video {vid} not found")
            if not r["analysis"] and not r["transcript"]:
                raise HTTPException(409, f"Video {vid} has not been analysed yet")
            vids.append(store.video_detail(svc.db, r))
        projs = []
        for pid in dict.fromkeys(body.project_ids):
            r = svc.db.one("SELECT * FROM projects WHERE id = ?", (pid,))
            if not r:
                raise HTTPException(404, f"Project {pid} not found")
            projs.append(store.project_obj(r))
        title, content = prompts.generate(body.mode, vids, projs, body.extra_instructions, config.settings.user_profile)
        pid = svc.db.execute("INSERT INTO prompts(mode, title, content, video_ids, project_ids, status, created_at) "
                             "VALUES(?,?,?,?,?,?,?)", (body.mode, title, content, jdump([v["id"] for v in vids]),
                                                       jdump([p["id"] for p in projs]), "draft", utcnow()))
        r = svc.db.one("SELECT * FROM prompts WHERE id = ?", (pid,))
        return store.prompt_obj(r, mode_label(r["mode"]))

    @app.get("/api/prompts", dependencies=auth)
    def list_prompts(video_id: int | None = None) -> dict:
        rows = svc.db.all("SELECT * FROM prompts ORDER BY id DESC LIMIT 500")
        out = [store.prompt_obj(r, mode_label(r["mode"])) for r in rows]
        if video_id is not None:
            out = [p for p in out if video_id in p["video_ids"]]
        return {"prompts": out}

    def get_prompt_row(pid: int):
        r = svc.db.one("SELECT * FROM prompts WHERE id = ?", (pid,))
        if not r:
            raise HTTPException(404, "Prompt not found")
        return r

    @app.get("/api/prompts/{pid}", dependencies=auth)
    def get_prompt(pid: int) -> dict:
        r = get_prompt_row(pid)
        return store.prompt_obj(r, mode_label(r["mode"]))

    @app.patch("/api/prompts/{pid}", dependencies=auth)
    def patch_prompt(pid: int, body: PromptPatch) -> dict:
        get_prompt_row(pid)
        f: dict[str, Any] = {}
        if body.status is not None:
            if body.status not in ("draft", "approved", "used"):
                raise HTTPException(422, "Invalid status")
            f["status"] = body.status
        if body.starred is not None:
            f["starred"] = int(body.starred)
        svc.db.update("prompts", pid, f)
        r = get_prompt_row(pid)
        return store.prompt_obj(r, mode_label(r["mode"]))

    @app.delete("/api/prompts/{pid}", dependencies=auth)
    def delete_prompt(pid: int) -> dict:
        get_prompt_row(pid)
        svc.db.execute("DELETE FROM prompts WHERE id = ?", (pid,))
        return {"ok": True}

    # ------------------------------------------------------------------ search & taxonomy
    @app.get("/api/search", dependencies=auth)
    def do_search(q: str = Query(..., min_length=1, max_length=300), limit: int = Query(20, ge=1, le=100)) -> dict:
        vec = None
        em = svc.resolved_models().get("embed") if svc.llm.reachable() else None
        if em:
            try:
                vec = svc.llm.embed(em, [q])[0]
            except Exception as e:
                log.warning("query embedding failed: %s", e)
        return {"results": search(svc.db, q, vec, limit), "semantic_available": vec is not None}

    @app.get("/api/categories", dependencies=auth)
    def categories() -> dict:
        counts = store.stats(svc.db)["by_category"]
        return {"categories": [{**c, "count": counts.get(c["key"], 0)} for c in config.settings.categories]}

    @app.get("/api/tags", dependencies=auth)
    def tags() -> dict:
        rows = svc.db.all("SELECT value AS tag, count(*) AS n FROM videos, json_each(videos.tags) GROUP BY value ORDER BY n DESC, value LIMIT 300")
        return {"tags": [{"tag": r["tag"], "count": r["n"]} for r in rows]}

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    def api_404(rest: str) -> None:
        raise HTTPException(404, "Unknown API route")

    # ------------------------------------------------------------------ static UI
    web = Path(web_dir or os.environ.get("RI_WEB_DIR") or Path(__file__).resolve().parents[2] / "web" / "out")
    if web.is_dir():
        app.mount("/", SPAStatic(directory=str(web), html=True), name="web")
    else:
        @app.get("/")
        def no_ui() -> PlainTextResponse:
            return PlainTextResponse("Reel Intelligence API is running, but the web UI has not been built.\n"
                                     "Run: cd web && npm install && npm run build", status_code=200)
    return app


class SPAStatic(StaticFiles):
    """Static export server: falls back to 404.html for unknown paths."""

    async def get_response(self, path: str, scope):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as e:
            if e.status_code == 404:
                return await super().get_response("404.html", scope)
            raise
