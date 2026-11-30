"""Video retrieval.

* Instagram / TikTok / YouTube: yt-dlp, anonymous public access only. No
  cookies, no browser-cookie import, no credentials, and the extractor is
  pinned to the expected platform so a crafted link cannot fall through to
  the generic extractor.
* Direct video URLs: streamed with httpx; every redirect hop is re-validated
  against the SSRF guard and the response must be a video/audio type.

When a platform refuses anonymous access (login wall, private post, bot
check), the job moves to ``needs_upload`` so the user can attach the file
manually — the original link is kept with the analysis.
"""
from __future__ import annotations

import logging
import re
import shutil
from pathlib import Path
from typing import Callable
from urllib.parse import urljoin, urlsplit

import httpx

from .security import ParsedSource, ValidationError, assert_public_host

log = logging.getLogger("reel_intel.fetch")

VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp", ".mpeg", ".mpg", ".ts"}
AUDIO_EXTS = {".mp3", ".m4a", ".aac", ".wav", ".ogg", ".opus", ".flac"}
MEDIA_EXTS = VIDEO_EXTS | AUDIO_EXTS

EXTRACTORS = {
    # Exact (case-insensitive, full-match) yt-dlp extractor names.
    "instagram": ["Instagram", "InstagramIOS"],
    "tiktok": ["TikTok", "vm\\.tiktok"],
    "youtube": ["youtube", "YoutubeYtBe"],
}


class FetchError(RuntimeError):
    """Retrieval failed. ``needs_upload`` → fall back to manual upload; ``transient`` → retry."""

    def __init__(self, message: str, *, needs_upload: bool = False, transient: bool = False, hint: str | None = None):
        super().__init__(message)
        self.needs_upload = needs_upload
        self.transient = transient
        self.hint = hint


NEEDS_UPLOAD_PATTERNS = re.compile(
    r"login|log in|sign in|cookies|private|not available|unavailable|removed|age|restricted|"
    r"confirm you.?re not a bot|unable to extract|unsupported url|no video formats|requested format|"
    r"empty media response|http error 40[1347]|429|rate.?limit", re.I)
TRANSIENT_PATTERNS = re.compile(r"timed out|timeout|temporar|connection (reset|refused|aborted)|"
                                r"name resolution|network is unreachable|http error 5\d\d|ssl", re.I)


def classify_ytdlp_error(msg: str, platform: str) -> FetchError:
    clean = re.sub(r"\x1b\[[0-9;]*m", "", msg).replace("ERROR: ", "").strip()
    short = clean[:300]
    if TRANSIENT_PATTERNS.search(clean) and not re.search(r"login|private", clean, re.I):
        return FetchError(f"Network problem while retrieving the video: {short}", transient=True)
    nice = {"instagram": "Instagram", "tiktok": "TikTok", "youtube": "YouTube"}.get(platform, "The site")
    return FetchError(
        f"{nice} did not allow anonymous retrieval of this video ({short}).",
        needs_upload=True,
        hint=("Save the video or a screen recording on your phone, then upload it here. The original link is kept "
              "with the analysis. Reel Intelligence never asks for your account password or cookies."),
    )


def fetch_platform(src: ParsedSource, dest_dir: Path, *, max_bytes: int, max_duration_s: int,
                   ffmpeg_path: str | None, progress: Callable[[float, str], None]) -> tuple[Path, dict]:
    import yt_dlp

    dest_dir.mkdir(parents=True, exist_ok=True)

    def hook(d: dict) -> None:
        if d.get("status") == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            done = d.get("downloaded_bytes") or 0
            if total:
                progress(min(0.99, done / total), f"{done / 1e6:.1f} / {total / 1e6:.1f} MB")

    def duration_filter(info: dict, *, incomplete: bool) -> str | None:
        dur = info.get("duration")
        if dur and dur > max_duration_s:
            return f"Video is {int(dur)}s long; the limit is {max_duration_s}s (change it in Settings)"
        return None

    opts = {
        "outtmpl": str(dest_dir / "source.%(ext)s"),
        "format": "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
        "merge_output_format": "mp4",
        "noplaylist": True,
        "playlist_items": "1",
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "max_filesize": max_bytes,
        "match_filter": duration_filter,
        "socket_timeout": 30,
        "retries": 2,
        "fragment_retries": 2,
        "restrictfilenames": True,
        "allowed_extractors": EXTRACTORS.get(src.platform, ["default"]),
        "progress_hooks": [hook],
        "cookiefile": None,
        "writesubtitles": False,
        "writethumbnail": False,
        "overwrites": True,
        "cachedir": False,
    }
    if ffmpeg_path:
        opts["ffmpeg_location"] = ffmpeg_path
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(src.url, download=True)
    except yt_dlp.utils.DownloadError as e:
        msg = str(e)
        if "limit is" in msg and "long" in msg:
            raise FetchError(re.sub(r"^.*?Video is", "Video is", msg)) from e
        raise classify_ytdlp_error(msg, src.platform) from e
    except Exception as e:  # extractor crash etc.
        raise classify_ytdlp_error(str(e), src.platform) from e

    if info is None:
        raise FetchError("This video was skipped by the duration/size filter.")
    if info.get("_type") == "playlist":
        entries = [e for e in (info.get("entries") or []) if e]
        if not entries:
            raise FetchError("No downloadable video found at that link.", needs_upload=True)
        info = entries[0]
    files = [p for p in dest_dir.glob("source.*") if p.suffix.lower() in MEDIA_EXTS]
    if not files:
        raise FetchError("Download finished but no media file was produced.", needs_upload=True)
    path = max(files, key=lambda p: p.stat().st_size)
    if path.stat().st_size > max_bytes:
        path.unlink(missing_ok=True)
        raise FetchError("Video exceeds the maximum file size.")
    meta = {
        "original_title": info.get("title") or info.get("fulltitle"),
        "description": (info.get("description") or "")[:5000],
        "uploader": info.get("uploader") or info.get("channel") or info.get("uploader_id"),
        "upload_date": info.get("upload_date"),
        "webpage_url": info.get("webpage_url"),
        "extractor": info.get("extractor_key"),
        "platform_id": info.get("id"),
        "like_count": info.get("like_count"),
        "view_count": info.get("view_count"),
    }
    return path, meta


def fetch_direct(url: str, dest_dir: Path, *, max_bytes: int, progress: Callable[[float, str], None]) -> tuple[Path, dict]:
    dest_dir.mkdir(parents=True, exist_ok=True)
    current = url
    with httpx.Client(timeout=httpx.Timeout(30, read=60), follow_redirects=False,
                      headers={"User-Agent": "ReelIntelligence/1.0"}) as c:
        for _hop in range(6):
            host = urlsplit(current).hostname or ""
            assert_public_host(host)
            with c.stream("GET", current) as r:
                if r.status_code in (301, 302, 303, 307, 308):
                    loc = r.headers.get("location")
                    if not loc:
                        raise FetchError("Redirect without location")
                    current = urljoin(current, loc)
                    if urlsplit(current).scheme not in ("http", "https"):
                        raise ValidationError("Redirect to a non-http URL was blocked")
                    continue
                if r.status_code >= 500:
                    raise FetchError(f"Server returned HTTP {r.status_code}", transient=True)
                if r.status_code >= 400:
                    raise FetchError(f"Server returned HTTP {r.status_code}", needs_upload=True,
                                     hint="Download the video yourself and upload it here.")
                ctype = r.headers.get("content-type", "").split(";")[0].strip().lower()
                ext = Path(urlsplit(current).path).suffix.lower()
                if not (ctype.startswith("video/") or ctype.startswith("audio/") or
                        (ctype in ("application/octet-stream", "binary/octet-stream", "") and ext in MEDIA_EXTS)):
                    raise FetchError(
                        "That link is a web page, not a video file. Supported links: Instagram, TikTok, YouTube, "
                        "or a direct link to a video file.", needs_upload=True,
                        hint="Download the video and upload it instead.")
                total = int(r.headers.get("content-length") or 0)
                if total and total > max_bytes:
                    raise FetchError("Video exceeds the maximum file size.")
                out = dest_dir / f"source{ext if ext in MEDIA_EXTS else '.mp4'}"
                done = 0
                with open(out, "wb") as f:
                    for chunk in r.iter_bytes(1 << 16):
                        done += len(chunk)
                        if done > max_bytes:
                            f.close()
                            out.unlink(missing_ok=True)
                            raise FetchError("Video exceeds the maximum file size.")
                        f.write(chunk)
                        if total:
                            progress(min(0.99, done / total), f"{done / 1e6:.1f} / {total / 1e6:.1f} MB")
                return out, {"original_title": Path(urlsplit(current).path).name, "webpage_url": url}
    raise FetchError("Too many redirects")


def ffmpeg_binaries() -> tuple[str | None, str | None]:
    import os
    ff = os.environ.get("RI_FFMPEG") or shutil.which("ffmpeg")
    fp = os.environ.get("RI_FFPROBE") or shutil.which("ffprobe")
    if ff and not fp:
        cand = Path(ff).with_name("ffprobe" + Path(ff).suffix)
        fp = str(cand) if cand.exists() else None
    return ff, fp
