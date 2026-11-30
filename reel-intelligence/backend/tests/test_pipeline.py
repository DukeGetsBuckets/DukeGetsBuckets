"""Pipeline integration tests on a real (synthetic) video.

These run FFmpeg, PySceneDetect, RapidOCR and Faster-Whisper for real. The LLM
is pointed at a closed port to exercise the no-LLM fallback deterministically;
set RI_TEST_LLM_URL (e.g. http://127.0.0.1:11434) to also test the full AI path.
"""
import os
import shutil

import pytest

from reel_intel.config import AppConfig
from reel_intel.db import jload, utcnow, jdump
from reel_intel.fetch import FetchError
from reel_intel.pipeline import Services, Worker
from reel_intel.store import new_stages

from .conftest import whisper_model_for_tests


def make_services(data_dir, llm_url="http://127.0.0.1:9"):
    cfg = AppConfig(data_dir)
    cfg.update_settings({"llm_base_url": llm_url, "whisper_model": whisper_model_for_tests(), "whisper_device": "cpu",
                         "vision_frames": 2, "llm_context_tokens": 8192, "max_attempts": 2})
    return Services(cfg)


def enqueue_upload(svc, src_path):
    dst = svc.config.tmp_dir / "up.mp4"
    shutil.copy(src_path, dst)
    vid = svc.db.execute("INSERT INTO videos(platform, title, created_at, status) VALUES('upload','sample',?, 'processing')", (utcnow(),))
    jid = svc.db.execute("INSERT INTO jobs(video_id, status, source_type, platform, upload_path, max_attempts, created_at, updated_at, stages) "
                         "VALUES(?, 'queued', 'upload', 'upload', ?, 2, ?, ?, ?)", (vid, str(dst), utcnow(), utcnow(), jdump(new_stages())))
    return vid, jid


def run_one(svc):
    w = Worker(svc)
    jid = w.claim()
    assert jid is not None
    w.process(jid)
    return jid


@pytest.mark.slow
def test_full_pipeline_without_llm(data_dir, sample_video):
    svc = make_services(data_dir)
    vid, jid = enqueue_upload(svc, sample_video)
    run_one(svc)
    job = svc.db.one("SELECT * FROM jobs WHERE id = ?", (jid,))
    assert job["status"] == "done", job["error"]
    stages = {s["key"]: s for s in jload(job["stages"])}
    assert all(s["status"] in ("done", "skipped") for s in stages.values())
    assert stages["vision"]["status"] == "skipped"                     # no LLM reachable
    assert "glossary" in stages["transcribe"]["detail"]                 # OCR vocabulary fed to Whisper
    v = svc.db.one("SELECT * FROM videos WHERE id = ?", (vid,))
    text = jload(v["transcript"])["text"].lower()
    assert "secret" in text and "rate limit" in text
    frames = jload(v["frames"])
    assert len(frames) >= 4
    assert any("zod" in (f["ocr_text"] or "").lower() for f in frames)   # code shown but never spoken
    assert any(f["pattern"] == "override-instructions" for f in jload(v["injection_flags"]))
    a = jload(v["analysis"])
    assert a["degraded"] is True and "Next.js" in {t["name"] for t in a["tools"]}
    assert v["has_thumbnail"] == 1 and v["status"] == "ready"
    assert not (svc.config.video_dir(vid) / "audio.wav").exists()        # temp audio cleaned up
    from reel_intel.search import search
    assert search(svc.db, "rate limit", None)[0]["video"]["id"] == vid


@pytest.mark.slow
@pytest.mark.skipif(not os.environ.get("RI_TEST_LLM_URL"), reason="set RI_TEST_LLM_URL to test with a real local LLM")
def test_full_pipeline_with_local_llm(data_dir, sample_video):
    svc = make_services(data_dir, os.environ["RI_TEST_LLM_URL"])
    vid, jid = enqueue_upload(svc, sample_video)
    run_one(svc)
    v = svc.db.one("SELECT * FROM videos WHERE id = ?", (vid,))
    a = jload(v["analysis"])
    assert v["status"] == "ready" and a["degraded"] is False
    assert a["summary"] and a["key_takeaways"]
    assert any("unhackable" in c["claim"].lower() and c["assessment"] != "likely_accurate" for c in a["claims"])


def test_needs_upload_and_transient_retry(data_dir, monkeypatch):
    svc = make_services(data_dir)
    import reel_intel.pipeline as pl
    vid = svc.db.execute("INSERT INTO videos(platform, source_url, title, created_at, status) VALUES('instagram', ?, '', ?, 'processing')",
                         ("https://www.instagram.com/reel/C8xYz12AbCd/", utcnow()))

    def add_job():
        return svc.db.execute("INSERT INTO jobs(video_id, status, source_type, source_url, platform, max_attempts, created_at, updated_at, stages) "
                              "VALUES(?, 'queued', 'url', ?, 'instagram', 2, ?, ?, ?)",
                              (vid, "https://www.instagram.com/reel/C8xYz12AbCd/", utcnow(), utcnow(), jdump(new_stages())))

    monkeypatch.setattr(pl, "fetch_platform", lambda *a, **k: (_ for _ in ()).throw(FetchError("Connection reset", transient=True)))
    jid = add_job()
    run_one(svc)
    j = svc.db.one("SELECT * FROM jobs WHERE id = ?", (jid,))
    assert j["status"] == "queued" and j["next_attempt_at"] and "retrying in 20s" in j["error"]
    stages = {s["key"]: s for s in jload(j["stages"])}
    assert stages["validate"]["status"] == "done" and stages["fetch"]["status"] == "failed"

    svc.db.update("jobs", jid, {"next_attempt_at": None})
    monkeypatch.setattr(pl, "fetch_platform", lambda *a, **k: (_ for _ in ()).throw(
        FetchError("Instagram requires login", needs_upload=True, hint="upload it")))
    run_one(svc)
    j = svc.db.one("SELECT * FROM jobs WHERE id = ?", (jid,))
    assert j["status"] == "needs_upload" and j["error_hint"] == "upload it"
    assert svc.db.one("SELECT status FROM videos WHERE id = ?", (vid,))["status"] == "needs_upload"


def test_recover_requeues_interrupted_jobs(data_dir):
    svc = make_services(data_dir)
    vid = svc.db.execute("INSERT INTO videos(platform, title, created_at, status) VALUES('upload','x',?, 'processing')", (utcnow(),))
    stages = new_stages()
    stages[0]["status"] = "done"
    stages[1]["status"] = "running"
    jid = svc.db.execute("INSERT INTO jobs(video_id, status, source_type, platform, created_at, updated_at, stages) "
                         "VALUES(?, 'running', 'upload', 'upload', ?, ?, ?)", (vid, utcnow(), utcnow(), jdump(stages)))
    Worker(svc).recover()
    j = svc.db.one("SELECT * FROM jobs WHERE id = ?", (jid,))
    st = jload(j["stages"])
    assert j["status"] == "queued" and st[0]["status"] == "done" and st[1]["status"] == "pending"
