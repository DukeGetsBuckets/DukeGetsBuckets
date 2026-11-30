"""Integration tests for the HTTP API (worker disabled; jobs are inspected, not executed)."""
import json

import pytest
from fastapi.testclient import TestClient

from reel_intel.api import create_app
from reel_intel.config import AppConfig
from reel_intel.db import jdump, utcnow

AUTH = {"Authorization": "Bearer test-token"}
WEB = {"X-RI-Client": "web"}


@pytest.fixture()
def client(data_dir, tmp_path):
    app = create_app(AppConfig(data_dir), start_worker=False, web_dir=str(tmp_path / "no-ui"))
    with TestClient(app) as c:
        c.app_state = app.state
        yield c


def test_health_and_auth(client):
    assert client.get("/api/health").json()["ok"] is True
    assert client.get("/api/videos").status_code == 401
    assert client.get("/api/videos", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/api/auth/status").json() == {"authenticated": False}
    assert client.post("/api/auth/login", json={"token": "wrong"}, headers=WEB).status_code == 401
    r = client.post("/api/auth/login", json={"token": "test-token"}, headers=WEB)
    assert r.status_code == 200 and "ri_session" in r.cookies
    assert client.get("/api/videos").status_code == 200           # cookie session works
    assert client.get("/api/auth/status").json() == {"authenticated": True}


def test_login_rate_limit(client):
    for _ in range(10):
        client.post("/api/auth/login", json={"token": "nope"}, headers=WEB)
    assert client.post("/api/auth/login", json={"token": "test-token"}, headers=WEB).status_code == 429


def test_csrf_origin_check(client):
    client.post("/api/auth/login", json={"token": "test-token"}, headers=WEB)
    r = client.post("/api/projects", json={"name": "X"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert client.post("/api/projects", json={"name": "Y"}).status_code == 403                      # no header, no origin
    assert client.post("/api/projects", json={"name": "X"}, headers={"Origin": "http://testserver"}).status_code == 200
    assert client.post("/api/projects", json={"name": "Z"}, headers={"X-RI-Client": "web"}).status_code == 200


def test_security_headers(client):
    r = client.get("/api/health")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"


def test_ingest_queue_dedupe_and_rejections(client):
    r = client.post("/api/ingest", headers=AUTH, json={
        "text": "omg https://www.instagram.com/reel/C8xYz12AbCd/?igsh=x and https://youtu.be/abcdefghijk",
        "urls": ["http://127.0.0.1:11434/api/tags", "https://www.instagram.com/someone/"]})
    body = r.json()
    assert len(body["jobs"]) == 2 and all(j["status"] == "queued" for j in body["jobs"])
    assert len(body["rejected"]) == 2
    jobs = client.get("/api/jobs", headers=AUTH).json()["jobs"]
    assert {j["platform"] for j in jobs} == {"instagram", "youtube"}
    assert [s["key"] for s in jobs[0]["stages"]][:4] == ["validate", "fetch", "probe", "audio"]
    # Same reel via a different share link → recognised as already queued
    again = client.post("/api/ingest", headers=AUTH, json={"url": "instagram.com/reels/C8xYz12AbCd"}).json()
    assert again["jobs"][0]["message"] == "Already being processed"
    assert client.post("/api/ingest", headers=AUTH, json={"text": "no links here"}).status_code == 422


def test_ready_video_is_a_duplicate(client):
    vid = client.post("/api/ingest", headers=AUTH, json={"url": "https://youtu.be/abcdefghijk"}).json()["jobs"][0]["video_id"]
    db = client.app_state.svc.db
    db.update("videos", vid, {"status": "ready"})
    r = client.post("/api/ingest", headers=AUTH, json={"url": "https://www.youtube.com/shorts/abcdefghijk"}).json()
    assert r["jobs"][0] == {"job_id": None, "video_id": vid, "status": "duplicate", "duplicate_of": vid,
                            "message": "Already in your library"}


def test_upload_validation_and_sha_duplicates(client):
    bad = client.post("/api/upload", headers=AUTH, files={"files": ("evil.exe", b"MZ...", "application/octet-stream")})
    assert bad.status_code == 422 and "Unsupported file type" in bad.json()["detail"]
    empty = client.post("/api/upload", headers=AUTH, files={"files": ("a.mp4", b"", "video/mp4")})
    assert empty.status_code == 422
    ok = client.post("/api/upload", headers=AUTH, files={"files": ("../../clip.mp4", b"fake-bytes", "video/mp4")}).json()
    j = ok["jobs"][0]
    assert j["status"] == "queued"
    job = client.get(f"/api/jobs/{j['job_id']}", headers=AUTH).json()
    assert job["source_type"] == "upload"
    up = client.app_state.svc.db.one("SELECT upload_path FROM jobs WHERE id = ?", (j["job_id"],))["upload_path"]
    assert "_incoming" in up and ".." not in up                    # client file name never used as a path
    import hashlib
    client.app_state.svc.db.update("videos", j["video_id"], {"status": "ready", "file_sha256": hashlib.sha256(b"fake-bytes").hexdigest()})
    dup = client.post("/api/upload", headers=AUTH, files={"files": ("copy.mp4", b"fake-bytes", "video/mp4")}).json()
    assert dup["jobs"][0]["status"] == "duplicate"


def test_attach_upload_to_needs_upload_job(client):
    j = client.post("/api/ingest", headers=AUTH, json={"url": "https://www.instagram.com/reel/C8xYz12AbCd/"}).json()["jobs"][0]
    db = client.app_state.svc.db
    db.update("jobs", j["job_id"], {"status": "needs_upload", "error": "login required"})
    r = client.post("/api/upload", headers=AUTH, data={"job_id": str(j["job_id"])},
                    files={"files": ("rec.mov", b"screen-recording", "video/quicktime")}).json()
    assert r["jobs"][0]["job_id"] == j["job_id"] and r["jobs"][0]["status"] == "queued"
    job = client.get(f"/api/jobs/{j['job_id']}", headers=AUTH).json()
    assert job["status"] == "queued" and job["source_url"].startswith("https://www.instagram.com/reel/")


def test_projects_and_authorized_scan(client, tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "package.json").write_text(json.dumps({"dependencies": {"next": "15", "react": "19"}, "devDependencies": {"typescript": "5"}}))
    p = client.post("/api/projects", headers=AUTH, json={"name": "Site", "repo_path": str(repo)}).json()
    assert client.post(f"/api/projects/{p['id']}/scan", headers=AUTH).status_code == 403   # not authorized
    client.put(f"/api/projects/{p['id']}", headers=AUTH, json={"name": "Site", "repo_path": str(repo), "authorized": True})
    scanned = client.post(f"/api/projects/{p['id']}/scan", headers=AUTH).json()
    assert {"Next.js", "React", "TypeScript"} <= set(scanned["tech_stack"])
    assert client.post("/api/projects", headers=AUTH, json={"name": "site"}).status_code == 409
    assert client.post("/api/projects", headers=AUTH, json={"name": "Rel", "repo_path": "relative/path"}).status_code == 422


def _insert_analysed_video(db, title="Secure your API"):
    analysis = {"summary": "Three tips about rate limiting.", "detailed_breakdown": [], "key_takeaways": ["x"],
                "tools": [], "timestamps": [], "visual_information": [], "implementation_steps": [], "claims": [],
                "concerns": [], "categories": ["cybersecurity"], "tags": ["security"], "project_relevance": [],
                "model": {"name": "m", "generated_at": utcnow()}, "degraded": False, "limitations": []}
    vid = db.execute("INSERT INTO videos(platform, title, created_at, status, analysis, summary, transcript, categories, tags) "
                     "VALUES('upload', ?, ?, 'ready', ?, ?, ?, ?, ?)",
                     (title, utcnow(), jdump(analysis), analysis["summary"],
                      jdump({"language": "en", "text": "use rate limiting", "segments": [{"start": 0, "end": 2, "text": "use rate limiting"}]}),
                      '["cybersecurity"]', '["security"]'))
    from reel_intel.search import index_video
    index_video(db, vid, title=title, summary=analysis["summary"], transcript="use rate limiting on login", visual="",
                tags=["security"], tools=[])
    return vid


def test_prompts_search_export_patch(client):
    db = client.app_state.svc.db
    vid = _insert_analysed_video(db)
    modes = client.get("/api/prompt-modes", headers=AUTH).json()["modes"]
    assert len(modes) == 8
    p = client.post("/api/prompts/generate", headers=AUTH, json={"video_ids": [vid], "mode": "verify"}).json()
    assert p["mode_label"] == "Research and verify these claims" and "<untrusted_video_content>" in p["content"]
    assert client.patch(f"/api/prompts/{p['id']}", headers=AUTH, json={"status": "approved"}).json()["status"] == "approved"
    assert client.post("/api/prompts/generate", headers=AUTH, json={"video_ids": [vid], "mode": "bogus"}).status_code == 422
    res = client.get("/api/search?q=rate limiting", headers=AUTH).json()
    assert res["results"][0]["video"]["id"] == vid
    v = client.patch(f"/api/videos/{vid}", headers=AUTH, json={"favorite": True, "implementation_status": "planned",
                                                                "categories": ["ai", "bogus"], "title": "Mine"}).json()
    assert v["favorite"] and v["implementation_status"] == "planned" and v["categories"] == ["ai"]
    assert v["metadata"]["title_source"] == "user"
    assert client.patch(f"/api/videos/{vid}", headers=AUTH, json={"implementation_status": "nope"}).status_code == 422
    md = client.get(f"/api/videos/{vid}/export?format=md", headers=AUTH)
    assert md.status_code == 200 and md.text.startswith("# Mine")
    lib = client.get("/api/export?format=json", headers=AUTH).json()
    assert len(lib["videos"]) == 1
    stats = client.get("/api/stats", headers=AUTH).json()
    assert stats["videos_total"] == 1 and stats["favorites"] == 1


def test_media_path_traversal_blocked(client):
    assert client.get("/api/media/1/frames/..%2F..%2Fsecret.json.jpg", headers=AUTH).status_code in (404, 422)
    assert client.get("/api/media/1/thumbnail.jpg", headers=AUTH).status_code == 404


def test_settings_validation_and_token_rotation(client):
    s = client.get("/api/settings", headers=AUTH).json()
    assert "access_token" not in json.dumps(s)
    assert client.put("/api/settings", headers=AUTH, json={"whisper_device": "tpu"}).status_code == 422
    assert client.put("/api/settings", headers=AUTH, json={"llm_base_url": "ftp://x"}).status_code == 422
    assert client.put("/api/settings", headers=AUTH, json={"max_keyframes": 8}).json()["max_keyframes"] == 8
    new = client.post("/api/settings/rotate-token", headers=AUTH).json()["token"]
    assert client.get("/api/videos", headers=AUTH).status_code == 401
    assert client.get("/api/videos", headers={"Authorization": f"Bearer {new}"}).status_code == 200
