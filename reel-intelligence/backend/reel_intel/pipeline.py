"""Processing pipeline and persistent queue worker.

Each job walks the stages in ``store.STAGES``. Every stage persists its output
to the video row as soon as it finishes, so a retry (or a restart after a
crash) resumes from the last completed stage instead of starting over.

GPU work (transcription, vision, analysis) is serialised through one lock and
models are released between phases according to ``low_vram_mode``.
"""
from __future__ import annotations

import logging
import shutil
import threading
import time
import traceback
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator

from . import analyze as an
from . import hardware
from .config import AppConfig
from .db import Database, jdump, jload, utcnow
from .events import EventBus
from .fetch import FetchError, ffmpeg_binaries, fetch_direct, fetch_platform
from .llm import LLMClient, LLMError
from .media import (MediaError, detect_scenes, extract_audio, make_thumbnail, probe, select_keyframes,
                    sha256_file)
from .ocr import OCRService
from .search import index_video, related
from .security import ValidationError, detect_injection, parse_source_url
from .store import add_video_projects, emb_to_blob, job_obj, new_stages, now_plus, overall_progress
from .transcribe import WhisperService

log = logging.getLogger("reel_intel.pipeline")


def ocr_glossary(frames: list[dict], max_terms: int = 40) -> str:
    """Distinctive on-screen terms (product names, identifiers) used to bias Whisper's vocabulary."""
    import re as _re
    seen: dict[str, None] = {}
    for f in frames:
        for tok in _re.findall(r"@?[A-Za-z][A-Za-z0-9.+#@/_-]{2,40}", f.get("ocr_text") or ""):
            tok = tok.strip("./-_")
            if len(tok) < 3 or tok.lower() in {"the", "and", "for", "you", "your", "with", "this", "that", "from", "are", "use", "all", "const", "import", "new"}:
                continue
            if any(c.isupper() for c in tok[1:]) or tok[0].isupper() or "." in tok or "@" in tok:
                seen.setdefault(tok, None)
    return ", ".join(list(seen)[:max_terms])


class SkipStage(Exception):
    """Stage intentionally skipped; message becomes the stage detail."""


class Cancelled(Exception):
    pass


class RetryableError(Exception):
    pass


class DuplicateFound(Exception):
    def __init__(self, existing_id: int, reason: str):
        super().__init__(reason)
        self.existing_id = existing_id


class Services:
    """Long-lived singletons shared by the API and the worker."""

    def __init__(self, config: AppConfig):
        self.config = config
        self.db = Database(config.db_path)
        self.events = EventBus()
        self.whisper = WhisperService()
        self.ocr = OCRService()
        self.gpu_lock = threading.Lock()
        self._llm: LLMClient | None = None
        self.worker: Worker | None = None

    @property
    def llm(self) -> LLMClient:
        s = self.config.settings
        if self._llm is None or self._llm.base_url != s.llm_base_url or self._llm.timeout_s != s.llm_timeout_s:
            self._llm = LLMClient(s.llm_base_url, s.llm_timeout_s)
        return self._llm

    def vram_mb(self) -> int | None:
        g = hardware.gpus()
        return g[0]["vram_total_mb"] if g else None

    def resolved_models(self) -> dict[str, str | None]:
        s = self.config.settings
        llm = self.llm
        if not llm.reachable():
            return {"text": None, "vision": None, "embed": None}
        vram = self.vram_mb()
        return {"text": llm.resolve(s.text_model, "text", vram),
                "vision": llm.resolve(s.vision_model, "vision", vram),
                "embed": llm.resolve(s.embed_model, "embed", vram)}


class JobRunner:
    def __init__(self, svc: Services, job_id: int, is_cancelled: Callable[[int], bool]):
        self.svc = svc
        self.db = svc.db
        self.cfg = svc.config
        self.job_id = job_id
        self.is_cancelled = is_cancelled
        self.job = dict(self.db.one("SELECT * FROM jobs WHERE id = ?", (job_id,)))
        self.video_id: int = self.job["video_id"]
        self.stages: list[dict] = jload(self.job["stages"], []) or new_stages()
        self._last_emit = 0.0
        self.ffmpeg, self.ffprobe = ffmpeg_binaries()
        self.vdir = self.cfg.video_dir(self.video_id)

    # ------------------------------------------------------------------ bookkeeping
    def video(self) -> dict[str, Any]:
        return dict(self.db.one("SELECT * FROM videos WHERE id = ?", (self.video_id,)))

    def set_video(self, **fields: Any) -> None:
        self.db.update("videos", self.video_id, fields)

    def _stage(self, key: str) -> dict:
        return next(s for s in self.stages if s["key"] == key)

    def emit(self, force: bool = False) -> None:
        now = time.time()
        if not force and now - self._last_emit < 0.4:
            return
        self._last_emit = now
        running = next((s["key"] for s in self.stages if s["status"] == "running"), None)
        self.db.update("jobs", self.job_id, {"stages": jdump(self.stages), "progress": overall_progress(self.stages),
                                             "current_stage": running, "updated_at": utcnow()})
        self.publish()

    def publish(self) -> None:
        row = self.db.one("SELECT * FROM jobs WHERE id = ?", (self.job_id,))
        if row:
            v = self.db.one("SELECT * FROM videos WHERE id = ?", (row["video_id"],))
            self.svc.events.publish("job", job_obj(row, v))

    def progress(self, key: str) -> Callable[[float, str], None]:
        def cb(frac: float, detail: str) -> None:
            if self.is_cancelled(self.job_id):
                raise Cancelled()
            st = self._stage(key)
            st["progress"] = round(max(0.0, min(1.0, frac)), 3)
            if detail:
                st["detail"] = detail
            self.emit()
        return cb

    @contextmanager
    def stage(self, key: str, reuse: bool = False) -> Iterator[dict]:
        st = self._stage(key)
        if st["status"] in ("done", "skipped") and reuse:
            yield {"skip": True}
            return
        if self.is_cancelled(self.job_id):
            raise Cancelled()
        st.update(status="running", started_at=utcnow(), finished_at=None, duration_s=None, detail=None, progress=0)
        self.emit(force=True)
        t0 = time.perf_counter()
        ctx: dict = {"skip": False}
        try:
            yield ctx
        except SkipStage as e:
            st.update(status="skipped", detail=str(e) or st.get("detail"))
        except Exception as e:
            st.update(status="failed", detail=str(e)[:400])
            raise
        else:
            st.update(status="done", detail=ctx.get("detail") or st.get("detail"))
        finally:
            st["duration_s"] = round(time.perf_counter() - t0, 2)
            st["finished_at"] = utcnow()
            st["progress"] = 1.0 if st["status"] in ("done", "skipped") else st.get("progress")
            self.emit(force=True)

    # ------------------------------------------------------------------ the pipeline
    def run(self) -> None:
        s = self.cfg.settings
        scope = self.job["scope"]
        if scope == "analysis":
            for k in ("validate", "fetch", "probe", "audio", "scenes", "ocr", "transcribe"):
                st = self._stage(k)
                if st["status"] == "pending":
                    st.update(status="skipped", detail="Reused from previous processing", progress=1.0)
            v = self.video()
            frames = jload(v["frames"], [])
            if any(f.get("vision") for f in frames) and self._stage("vision")["status"] == "pending":
                self._stage("vision").update(status="skipped", detail="Reused from previous processing", progress=1.0)
        self.set_video(status="processing", last_job_id=self.job_id)
        self.emit(force=True)

        self.stage_validate()
        self.stage_fetch()
        info = self.stage_probe()
        self.stage_audio(info)
        self.stage_scenes(info)
        self.stage_ocr()
        # On-screen text runs first so its vocabulary can guide transcription.
        self.stage_transcribe(info)
        self.stage_vision()
        self.stage_analyze()
        self.stage_index()
        self.stage_finalize()

    def stage_validate(self) -> None:
        with self.stage("validate", reuse=True) as ctx:
            if ctx["skip"]:
                return
            if self.job["source_type"] == "url" and not self.job["upload_path"]:
                src = parse_source_url(self.job["source_url"], self.cfg.settings.allow_direct_urls)
                ctx["detail"] = f"{src.platform} {src.kind} · {src.canonical_key or src.url}"
            elif self.job["upload_path"]:
                p = Path(self.job["upload_path"])
                if not p.exists():
                    raise ValidationError("The uploaded file is missing; please upload it again.")
                ctx["detail"] = f"upload · {p.suffix.lstrip('.')} · {p.stat().st_size / 1e6:.1f} MB"
            else:
                v = self.video()
                if not v["video_file"]:
                    raise ValidationError("Nothing to process: no URL and no uploaded file.")
                ctx["detail"] = "existing file"

    def _source_path(self) -> Path | None:
        v = self.video()
        if v["video_file"]:
            p = self.vdir / v["video_file"]
            if p.exists():
                return p
        return None

    def stage_fetch(self) -> None:
        with self.stage("fetch", reuse=True) as ctx:
            if ctx["skip"] and self._source_path():
                return
            s = self.cfg.settings
            max_bytes = s.max_upload_mb * 1024 * 1024
            meta_add: dict = {}
            if self.job["upload_path"]:
                up = Path(self.job["upload_path"])
                dest = self.vdir / ("source" + up.suffix.lower())
                if up.resolve() != dest.resolve():
                    shutil.move(str(up), dest)
                self.db.update("jobs", self.job_id, {"upload_path": str(dest)})
                self.job["upload_path"] = str(dest)
                path = dest
                ctx["detail"] = f"manual upload · {path.stat().st_size / 1e6:.1f} MB"
            elif self._source_path():
                path = self._source_path()
                ctx["detail"] = "reused previously downloaded file"
            else:
                src = parse_source_url(self.job["source_url"], s.allow_direct_urls)
                t0 = time.time()
                if src.platform == "web":
                    path, meta_add = fetch_direct(src.url, self.vdir, max_bytes=max_bytes, progress=self.progress("fetch"))
                else:
                    path, meta_add = fetch_platform(src, self.vdir, max_bytes=max_bytes, max_duration_s=s.max_duration_s,
                                                    ffmpeg_path=self.ffmpeg, progress=self.progress("fetch"))
                mb = path.stat().st_size / 1e6
                ctx["detail"] = f"yt-dlp · {mb:.1f} MB in {time.time() - t0:.1f}s" if src.platform != "web" else f"direct · {mb:.1f} MB"
            sha = sha256_file(path)
            dup = self.db.one("SELECT id FROM videos WHERE file_sha256 = ? AND id != ? AND status = 'ready'", (sha, self.video_id))
            if dup:
                raise DuplicateFound(dup["id"], "Identical video file already in the library")
            v = self.video()
            meta = jload(v["metadata"], {})
            meta.update({k: val for k, val in meta_add.items() if val is not None})
            fields: dict[str, Any] = {"video_file": path.name, "file_sha256": sha, "metadata": jdump(meta)}
            # Short links (vm.tiktok.com/…) only reveal their real ID after resolution.
            if not v["canonical_key"] and meta_add.get("platform_id") and v["platform"] in ("tiktok", "instagram", "youtube"):
                key = f"{v['platform']}:{meta_add['platform_id']}"
                other = self.db.one("SELECT id, status FROM videos WHERE canonical_key = ? AND id != ?", (key, self.video_id))
                if other and other["status"] == "ready":
                    raise DuplicateFound(other["id"], "Same post as an existing library entry")
                if not other:
                    fields["canonical_key"] = key
                if meta_add.get("webpage_url"):
                    fields["source_url"] = str(meta_add["webpage_url"])[:2048]
            if not v["title"] and meta.get("original_title"):
                fields["title"] = str(meta["original_title"])[:200]
                meta["title_source"] = "platform"
                fields["metadata"] = jdump(meta)
            if not v["creator"] and meta.get("uploader"):
                fields["creator"] = str(meta["uploader"])[:120]
            self.set_video(**fields)

    def stage_probe(self) -> dict:
        with self.stage("probe", reuse=True) as ctx:
            v = self.video()
            meta = jload(v["metadata"], {})
            if ctx["skip"] and "has_video" in meta:
                return meta
            if not self.ffprobe or not self.ffmpeg:
                raise MediaError("FFmpeg/ffprobe not found. Install FFmpeg (the installer does this) and restart.")
            path = self._source_path()
            if not path:
                raise MediaError("Video file is missing from storage")
            p = probe(self.ffprobe, path)
            if p.duration_s > self.cfg.settings.max_duration_s + 1:
                raise ValidationError(f"Video is {p.duration_s:.0f}s long; the limit is {self.cfg.settings.max_duration_s}s "
                                      "(change it in Settings).")
            meta.update({"width": p.width, "height": p.height, "fps": p.fps, "video_codec": p.vcodec,
                         "audio_codec": p.acodec, "size_bytes": p.size_bytes, "container": p.format_name,
                         "has_video": p.has_video, "has_audio": p.has_audio})
            fields: dict[str, Any] = {"duration_s": p.duration_s, "metadata": jdump(meta)}
            if p.has_video and make_thumbnail(self.ffmpeg, path, p.duration_s, self.vdir / "thumbnail.jpg"):
                fields["has_thumbnail"] = 1
            if not v["title"]:
                fields["title"] = f"{v['platform'].capitalize()} video {self.video_id}"
            self.set_video(**fields)
            dims = f"{p.width}×{p.height} · {p.fps or '?'} fps · {p.vcodec} · " if p.has_video else "audio only · "
            ctx["detail"] = f"{dims}{p.duration_s:.1f}s · {p.size_bytes / 1e6:.1f} MB"
            return meta
        return jload(self.video()["metadata"], {})

    def stage_audio(self, info: dict) -> None:
        with self.stage("audio", reuse=True) as ctx:
            wav = self.vdir / "audio.wav"
            if ctx["skip"] and (wav.exists() or self._stage("transcribe")["status"] == "done"):
                return
            if not info.get("has_audio"):
                raise SkipStage("No audio track")
            extract_audio(self.ffmpeg, self._source_path(), wav)
            ctx["detail"] = f"16 kHz mono PCM · {wav.stat().st_size / 1e6:.1f} MB"

    def stage_transcribe(self, info: dict) -> None:
        s = self.cfg.settings
        with self.stage("transcribe", reuse=True) as ctx:
            if ctx["skip"]:
                return
            wav = self.vdir / "audio.wav"
            if not info.get("has_audio") or not wav.exists():
                self.set_video(transcript=jdump({"language": None, "text": "", "segments": []}))
                raise SkipStage("No audio to transcribe")
            v = self.video()
            with self.svc.gpu_lock:
                if s.low_vram_mode:
                    for m in self.svc.resolved_models().values():
                        if m:
                            self.svc.llm.unload(m)
                glossary = ocr_glossary(jload(v["frames"], []))
                res = self.svc.whisper.transcribe(wav, model=s.whisper_model, device=s.whisper_device,
                                                  compute_type=s.whisper_compute_type, language=s.whisper_language,
                                                  duration=v["duration_s"] or 0, progress=self.progress("transcribe"),
                                                  glossary=glossary)
                if s.low_vram_mode:
                    self.svc.whisper.unload()
            flags = detect_injection(res["text"], "transcript")
            models = jload(v["models"], {})
            models["transcription"] = f"faster-whisper {res['model']} ({res['device']}/{res['compute_type']})"
            warnings = jload(v["warnings"], [])
            if res.get("fallback_reason"):
                warnings.append(res["fallback_reason"])
            existing_flags = [f for f in jload(v["injection_flags"], []) if f["source"] != "transcript"]
            self.set_video(transcript=jdump(res), models=jdump(models), warnings=jdump(warnings),
                           injection_flags=jdump(existing_flags + flags))
            words = len(res["text"].split())
            speed = f" ({1 / res['realtime_factor']:.1f}× realtime)" if res.get("realtime_factor") else ""
            ctx["detail"] = (f"{res['model']} · {res['device']}/{res['compute_type']} · {res['language']} "
                             f"({res['language_probability']:.2f}) · {words} words · {res['seconds']:.1f}s{speed}"
                             + (f" · glossary of {len(glossary.split(', '))} on-screen terms" if glossary else ""))

    def stage_scenes(self, info: dict) -> None:
        s = self.cfg.settings
        with self.stage("scenes", reuse=True) as ctx:
            if ctx["skip"]:
                return
            if not info.get("has_video"):
                self.set_video(frames="[]")
                raise SkipStage("Audio-only file")
            path = self._source_path()
            dur = self.video()["duration_s"] or 0
            self.progress("scenes")(0.05, "detecting shot boundaries")
            scenes = detect_scenes(path)
            self.progress("scenes")(0.4, f"{len(scenes)} shots · extracting keyframes")
            frames_dir = self.vdir / "frames"
            if frames_dir.exists():
                shutil.rmtree(frames_dir)
            kf = select_keyframes(self.ffmpeg, path, dur, scenes, frames_dir, s.max_keyframes)
            frames = [{"index": i, "t": k["t"], "hash": f"{k['hash']:016x}", "ocr_text": None, "vision": None}
                      for i, k in enumerate(kf)]
            self.set_video(frames=jdump(frames), phash=",".join(f["hash"] for f in frames))
            ctx["detail"] = f"{len(scenes)} shots detected · {len(frames)} distinct keyframes"

    def stage_ocr(self) -> None:
        with self.stage("ocr", reuse=True) as ctx:
            if ctx["skip"]:
                return
            v = self.video()
            frames = jload(v["frames"], [])
            if not frames:
                raise SkipStage("No keyframes")
            prev: set[str] = set()
            with_text, words = 0, 0
            cb = self.progress("ocr")
            for i, f in enumerate(frames):
                lines = self.svc.ocr.read(self.vdir / "frames" / f"{f['index']}.jpg")
                texts = [l["text"] for l in lines]
                new = [t for t in texts if t not in prev]
                prev = set(texts)
                f["ocr_text"] = "\n".join(new)
                f["ocr_repeat"] = len(new) < len(texts)
                if new:
                    with_text += 1
                    words += sum(len(t.split()) for t in new)
                cb((i + 1) / len(frames), f"frame {i + 1}/{len(frames)}")
            all_text = "\n".join(f["ocr_text"] for f in frames if f["ocr_text"])
            flags = detect_injection(all_text, "ocr")
            existing = [x for x in jload(v["injection_flags"], []) if x["source"] != "ocr"]
            meta = jload(v["metadata"], {})
            flags += [x for x in detect_injection(str(meta.get("description") or ""), "metadata")
                      if not any(e["source"] == "metadata" for e in existing)]
            models = jload(v["models"], {})
            models["ocr"] = "RapidOCR (PP-OCR, ONNX Runtime)"
            self.set_video(frames=jdump(frames), injection_flags=jdump(existing + flags), models=jdump(models))
            ctx["detail"] = f"text found in {with_text}/{len(frames)} keyframes · {words} new words"

    def stage_vision(self) -> None:
        s = self.cfg.settings
        with self.stage("vision", reuse=True) as ctx:
            if ctx["skip"]:
                return
            v = self.video()
            frames = jload(v["frames"], [])
            if not frames:
                raise SkipStage("No keyframes")
            if not s.enable_vision or s.vision_frames == 0:
                raise SkipStage("Disabled in Settings")
            llm = self.svc.llm
            if not llm.reachable():
                raise SkipStage(f"Local LLM not reachable at {s.llm_base_url}")
            models = self.svc.resolved_models()
            vm = models["vision"]
            if not vm:
                raise SkipStage("No vision-capable model installed (e.g. `ollama pull qwen3.5:9b`)")
            for f in frames:
                f["path"] = str(self.vdir / "frames" / f"{f['index']}.jpg")
            keep = "5m" if vm == models["text"] else 0
            t0 = time.time()
            with self.svc.gpu_lock:
                if s.low_vram_mode:
                    self.svc.whisper.unload()
                n = an.describe_frames(llm, vm, frames, s.vision_frames, self.progress("vision"), keep_alive=keep)
            for f in frames:
                f.pop("path", None)
            vmodels = jload(v["models"], {})
            vmodels["vision"] = vm
            self.set_video(frames=jdump(frames), models=jdump(vmodels))
            ctx["detail"] = f"{vm} · {n} frames described · {time.time() - t0:.1f}s"

    def _projects(self) -> list[dict]:
        return [{"id": r["id"], "name": r["name"], "description": r["description"],
                 "tech_stack": jload(r["tech_stack"], [])} for r in self.db.all("SELECT * FROM projects ORDER BY id")]

    def stage_analyze(self) -> None:
        s = self.cfg.settings
        with self.stage("analyze") as ctx:
            v = self.video()
            tr = jload(v["transcript"], {}) or {}
            segments = tr.get("segments") or []
            frames = jload(v["frames"], [])
            meta = jload(v["metadata"], {})
            meta_view = {"title": meta.get("original_title"), "creator": meta.get("uploader"),
                         "upload_date": meta.get("upload_date"), "description": (meta.get("description") or "")[:2000],
                         "platform": v["platform"]}
            projects = self._projects()
            corpus = "\n".join([tr.get("text") or "", "\n".join((f.get("ocr_text") or "") + " " + (f.get("vision") or "") for f in frames),
                                meta_view["description"] or "", meta_view["title"] or ""])
            llm = self.svc.llm
            models = self.svc.resolved_models() if llm.reachable() else {"text": None}
            tm = models.get("text")
            title = None
            if not tm:
                reason = (f"no local LLM reachable at {s.llm_base_url}" if not llm.reachable()
                          else "no text model installed (e.g. `ollama pull qwen3.5:9b`)")
                analysis = an.degraded_analysis(segments=segments, frames=frames, meta=meta_view,
                                                categories=s.categories, reason=reason)
                ctx["detail"] = f"extractive fallback — {reason}"
            else:
                raw = None
                last_err: Exception | None = None
                with self.svc.gpu_lock:
                    if s.low_vram_mode:
                        self.svc.whisper.unload()
                    for attempt in range(2):
                        try:
                            raw = an.run_analysis(
                                llm, tm, meta=meta_view, segments=segments, frames=frames, duration=v["duration_s"],
                                categories=s.categories, projects=projects, profile=s.user_profile,
                                injection_flags=jload(v["injection_flags"], []), num_ctx=s.llm_context_tokens,
                                progress=self.progress("analyze"), keep_alive=0 if s.low_vram_mode else "5m")
                            break
                        except LLMError as e:
                            last_err = e
                            log.warning("analysis attempt %s failed: %s", attempt + 1, e)
                if raw is None:
                    if self.job["attempts"] < self.job["max_attempts"]:
                        raise RetryableError(f"AI analysis failed: {last_err}")
                    analysis = an.degraded_analysis(segments=segments, frames=frames, meta=meta_view,
                                                    categories=s.categories, reason=str(last_err))
                    ctx["detail"] = f"extractive fallback after repeated LLM errors: {last_err}"
                else:
                    analysis, title = an.normalise(raw, corpus=corpus, duration=v["duration_s"], categories=s.categories,
                                                   projects=projects, model_name=tm)
                    ctx["detail"] = (f"{tm} · {len(analysis['detailed_breakdown'])} concepts · {len(analysis['tools'])} tools · "
                                     f"{len(analysis['claims'])} claims · {len(analysis['concerns'])} concerns")
            vmodels = jload(v["models"], {})
            vmodels["analysis"] = analysis["model"]["name"]
            fields: dict[str, Any] = {"analysis": jdump(analysis), "summary": analysis["summary"][:1000],
                                      "categories": jdump(analysis["categories"]), "tags": jdump(analysis["tags"]),
                                      "models": jdump(vmodels)}
            # The AI title replaces placeholders, file names and platform captions — never a title the user typed.
            if title and meta.get("title_source") != "user":
                fields["title"] = title[:200]
            self.set_video(**fields)
            strong = [r["project_id"] for r in analysis["project_relevance"] if r["score"] >= 0.6]
            if strong:
                add_video_projects(self.db, self.video_id, strong)

    def stage_index(self) -> None:
        s = self.cfg.settings
        with self.stage("index") as ctx:
            v = self.video()
            analysis = jload(v["analysis"], {}) or {}
            tr = (jload(v["transcript"], {}) or {}).get("text") or ""
            frames = jload(v["frames"], [])
            visual = "\n".join((f.get("ocr_text") or "") + "\n" + (f.get("vision") or "") for f in frames)
            index_video(self.db, self.video_id, title=v["title"], summary=analysis.get("summary", ""), transcript=tr,
                        visual=visual, tags=jload(v["tags"], []) + jload(v["categories"], []),
                        tools=[t["name"] for t in analysis.get("tools", [])])
            parts = ["full-text indexed"]
            em = self.svc.resolved_models().get("embed") if self.svc.llm.reachable() else None
            if em:
                try:
                    vec = self.svc.llm.embed(em, [an.embedding_text(v["title"], analysis, tr, visual)])[0]
                    self.set_video(embedding=emb_to_blob(vec))
                    parts.append(f"embedded with {em} ({len(vec)}-d)")
                except LLMError as e:
                    parts.append(f"embedding skipped: {e}")
            else:
                parts.append("semantic embedding unavailable (no embedding model)")
            rel, dup = related(self.db, self.video_id)
            if dup:
                self.set_video(duplicate_of=dup[0]["video"]["id"])
                w = jload(v["warnings"], [])
                w.append(f"Possible duplicate of video #{dup[0]['video']['id']} ({dup[0]['reason']})")
                self.set_video(warnings=jdump(w))
                parts.append(f"possible duplicate of #{dup[0]['video']['id']}")
            parts.append(f"{len(rel)} related")
            ctx["detail"] = " · ".join(parts)

    def stage_finalize(self) -> None:
        s = self.cfg.settings
        with self.stage("finalize") as ctx:
            (self.vdir / "audio.wav").unlink(missing_ok=True)
            v = self.video()
            if not s.keep_videos and v["video_file"]:
                (self.vdir / v["video_file"]).unlink(missing_ok=True)
                self.set_video(video_file=None)
            total = sum(st.get("duration_s") or 0 for st in self.stages if st["key"] != "finalize")
            self.set_video(status="ready", processed_at=utcnow())
            ctx["detail"] = f"pipeline total {total:.1f}s" + ("" if s.keep_videos else " · source video deleted (keep_videos=off)")


class Worker(threading.Thread):
    """Single GPU-bound worker pulling from the persistent SQLite queue."""

    def __init__(self, svc: Services):
        super().__init__(name="reel-worker", daemon=True)
        self.svc = svc
        self.db = svc.db
        self._wake = threading.Event()
        self._stop_evt = threading.Event()
        self._cancel: set[int] = set()
        self.current_job: int | None = None

    def wake(self) -> None:
        self._wake.set()

    def stop(self) -> None:
        self._stop_evt.set()
        self._wake.set()

    def cancel(self, job_id: int) -> None:
        self._cancel.add(job_id)

    def is_cancelled(self, job_id: int) -> bool:
        return job_id in self._cancel

    def recover(self) -> None:
        """Re-queue jobs interrupted by a crash/restart, keeping completed stages."""
        for r in self.db.all("SELECT id, stages FROM jobs WHERE status = 'running'"):
            stages = jload(r["stages"], [])
            for st in stages:
                if st["status"] == "running":
                    st.update(status="pending", progress=None, detail="interrupted — will resume")
            self.db.update("jobs", r["id"], {"status": "queued", "stages": jdump(stages), "updated_at": utcnow(),
                                             "next_attempt_at": None})

    def claim(self) -> int | None:
        now = utcnow()
        with self.db.tx() as con:
            r = con.execute("SELECT id FROM jobs WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) "
                            "ORDER BY id LIMIT 1", (now,)).fetchone()
            if not r:
                return None
            con.execute("UPDATE jobs SET status = 'running', attempts = attempts + 1, started_at = coalesce(started_at, ?), "
                        "updated_at = ?, error = NULL, error_hint = NULL, next_attempt_at = NULL WHERE id = ?", (now, now, r["id"]))
            return r["id"]

    def run(self) -> None:
        self.recover()
        while not self._stop_evt.is_set():
            try:
                job_id = self.claim()
            except Exception:
                log.exception("claim failed")
                job_id = None
            if job_id is None:
                self.svc.whisper.maybe_idle_unload()
                self._wake.wait(2.0)
                self._wake.clear()
                continue
            self.current_job = job_id
            try:
                self.process(job_id)
            finally:
                self.current_job = None
                self._cancel.discard(job_id)

    def _finish(self, runner: JobRunner, status: str, *, error: str | None = None, hint: str | None = None,
                video_status: str | None = None, retry_in: float | None = None) -> None:
        fields: dict[str, Any] = {"status": status, "error": error, "error_hint": hint, "updated_at": utcnow(),
                                  "stages": jdump(runner.stages), "progress": overall_progress(runner.stages),
                                  "current_stage": None}
        if status in ("done", "failed", "cancelled", "needs_upload"):
            fields["finished_at"] = utcnow()
        if retry_in is not None:
            fields["next_attempt_at"] = now_plus(retry_in)
        self.db.update("jobs", runner.job_id, fields)
        if video_status:
            runner.set_video(status=video_status)
        runner.publish()
        self.svc.events.publish("video", {"id": runner.video_id, "action": "updated"})

    def process(self, job_id: int) -> None:
        runner = JobRunner(self.svc, job_id, self.is_cancelled)
        attempts, max_attempts = runner.job["attempts"], runner.job["max_attempts"]
        try:
            runner.run()
            self._finish(runner, "done", video_status="ready")
        except Cancelled:
            for st in runner.stages:
                if st["status"] in ("pending", "running"):
                    st["status"] = "skipped" if st["status"] == "pending" else "failed"
            self._finish(runner, "cancelled", error="Cancelled by user", video_status="failed")
        except DuplicateFound as d:
            for st in runner.stages:
                if st["status"] in ("pending", "running", "failed"):
                    st.update(status="skipped", detail=f"Duplicate of video #{d.existing_id}")
            old_video = runner.video_id
            self.db.update("jobs", job_id, {"video_id": d.existing_id})
            runner.video_id = d.existing_id
            self.db.execute("DELETE FROM videos WHERE id = ?", (old_video,))
            shutil.rmtree(self.svc.config.video_dir(old_video), ignore_errors=True)
            self._finish(runner, "done", hint=f"Already in your library as video #{d.existing_id}: {d}")
            self.svc.events.publish("video", {"id": old_video, "action": "deleted"})
        except FetchError as e:
            if e.needs_upload:
                self._finish(runner, "needs_upload", error=str(e), hint=e.hint, video_status="needs_upload")
            elif e.transient and attempts < max_attempts:
                delay = 20 * 3 ** (attempts - 1)
                self._finish(runner, "queued", error=f"{e} — retrying in {delay}s (attempt {attempts + 1}/{max_attempts})",
                             retry_in=delay)
            elif e.transient:
                self._finish(runner, "needs_upload", error=str(e),
                             hint="Retrieval kept failing. Upload the video file or a screen recording instead.",
                             video_status="needs_upload")
            else:
                self._finish(runner, "failed", error=str(e), hint=e.hint, video_status="failed")
        except (ValidationError, MediaError) as e:
            self._finish(runner, "failed", error=str(e), video_status="failed",
                         hint="This input cannot be processed as-is. Check the link or upload a different file.")
        except Exception as e:  # RetryableError, LLMError, OSError, unexpected bugs
            log.error("job %s failed: %s\n%s", job_id, e, traceback.format_exc())
            msg = str(e) or e.__class__.__name__
            if attempts < max_attempts:
                delay = 20 * 3 ** (attempts - 1)
                self._finish(runner, "queued", error=f"{msg} — retrying in {delay}s (attempt {attempts + 1}/{max_attempts})",
                             retry_in=delay)
            else:
                hint = "Check that Ollama is running." if isinstance(e, (LLMError, RetryableError)) else \
                    "See the logs folder in the data directory for details, then press Retry."
                self._finish(runner, "failed", error=msg, hint=hint, video_status="failed")
