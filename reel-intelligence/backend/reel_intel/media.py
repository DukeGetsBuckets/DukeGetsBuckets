"""FFmpeg / scene-detection helpers.

Keyframe strategy: content-aware scene cuts (PySceneDetect AdaptiveDetector)
*plus* periodic samples, because on-screen text often changes without a cut
(scrolling code, captions, slides). Candidates are de-duplicated with a
perceptual difference hash so near-identical frames are only OCR'd once.
"""
from __future__ import annotations

import hashlib
import json
import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

log = logging.getLogger("reel_intel.media")

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class MediaError(RuntimeError):
    pass


def _run(cmd: list[str], timeout: float = 600) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(cmd, capture_output=True, timeout=timeout, creationflags=_NO_WINDOW)
    except FileNotFoundError as e:
        raise MediaError(f"{cmd[0]} not found. Install FFmpeg and make sure it is on PATH.") from e
    except subprocess.TimeoutExpired as e:
        raise MediaError(f"{Path(cmd[0]).name} timed out") from e


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


@dataclass
class ProbeResult:
    duration_s: float
    has_video: bool
    has_audio: bool
    width: int | None
    height: int | None
    fps: float | None
    vcodec: str | None
    acodec: str | None
    size_bytes: int
    format_name: str | None


def probe(ffprobe: str, path: Path) -> ProbeResult:
    r = _run([ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)], 60)
    if r.returncode != 0:
        raise MediaError("This file is not a readable video or audio file: " + r.stderr.decode(errors="ignore")[:200])
    data = json.loads(r.stdout or b"{}")
    streams = data.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video" and s.get("disposition", {}).get("attached_pic") != 1), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not v and not a:
        raise MediaError("The file contains no video or audio streams.")
    fmt = data.get("format", {})
    dur = float(fmt.get("duration") or (v or a or {}).get("duration") or 0)
    fps = None
    if v and v.get("avg_frame_rate") and v["avg_frame_rate"] != "0/0":
        n, d = v["avg_frame_rate"].split("/")
        fps = round(float(n) / float(d), 2) if float(d) else None
    return ProbeResult(
        duration_s=round(dur, 2), has_video=v is not None, has_audio=a is not None,
        width=v.get("width") if v else None, height=v.get("height") if v else None, fps=fps,
        vcodec=v.get("codec_name") if v else None, acodec=a.get("codec_name") if a else None,
        size_bytes=int(fmt.get("size") or path.stat().st_size), format_name=fmt.get("format_name"),
    )


def extract_audio(ffmpeg: str, src: Path, out: Path) -> Path:
    """16 kHz mono PCM — Whisper's native input format."""
    r = _run([ffmpeg, "-y", "-v", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000",
              "-c:a", "pcm_s16le", str(out)])
    if r.returncode != 0 or not out.exists():
        raise MediaError("Audio extraction failed: " + r.stderr.decode(errors="ignore")[:300])
    return out


def grab_frame(ffmpeg: str, src: Path, t: float, out: Path, max_side: int = 1280) -> bool:
    vf = f"scale='if(gt(iw,ih),min({max_side},iw),-2)':'if(gt(iw,ih),-2,min({max_side},ih))'"
    r = _run([ffmpeg, "-y", "-v", "error", "-ss", f"{max(0.0, t):.3f}", "-i", str(src), "-frames:v", "1",
              "-vf", vf, "-q:v", "3", str(out)], 60)
    return r.returncode == 0 and out.exists() and out.stat().st_size > 0


def make_thumbnail(ffmpeg: str, src: Path, duration: float, out: Path) -> bool:
    t = min(1.0, duration * 0.1) if duration else 0
    return grab_frame(ffmpeg, src, t, out, max_side=640)


def detect_scenes(src: Path, max_scenes: int = 200) -> list[tuple[float, float]]:
    """Return (start, end) seconds for each detected shot."""
    try:
        from scenedetect import AdaptiveDetector, SceneManager, open_video
    except ImportError:
        return []
    try:
        video = open_video(str(src))
        sm = SceneManager()
        sm.auto_downscale = True
        sm.add_detector(AdaptiveDetector(min_scene_len=8))
        sm.detect_scenes(video, show_progress=False)
        scenes = sm.get_scene_list()
        return [(s.get_seconds(), e.get_seconds()) for s, e in scenes][:max_scenes]
    except Exception as e:  # decoding quirks should never fail the job
        log.warning("scene detection failed: %s", e)
        return []


def dhash(path: Path, size: int = 8) -> int:
    with Image.open(path) as im:
        im = im.convert("L").resize((size + 1, size), Image.Resampling.LANCZOS)
        px = list(im.getdata())
    bits = 0
    for row in range(size):
        for col in range(size):
            left = px[row * (size + 1) + col]
            right = px[row * (size + 1) + col + 1]
            bits = (bits << 1) | (1 if left > right else 0)
    return bits


def hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


def candidate_times(duration: float, scenes: list[tuple[float, float]], interval: float) -> list[float]:
    times: set[float] = set()
    for s, e in scenes:
        if e - s >= 0.3:
            times.add(round(s + min(0.6, (e - s) / 2), 2))   # just after the cut (titles appear early)
            if e - s > 4:
                times.add(round((s + e) / 2, 2))
    t = 0.5
    while t < max(duration - 0.2, 0.6):
        times.add(round(t, 2))
        t += interval
    return sorted(x for x in times if x < max(duration - 0.05, 0.1))


def select_keyframes(ffmpeg: str, src: Path, duration: float, scenes: list[tuple[float, float]], frames_dir: Path,
                     max_frames: int, dedupe_distance: int = 6) -> list[dict]:
    """Extract and de-duplicate keyframes. Returns [{t, path, hash}] sorted by time."""
    frames_dir.mkdir(parents=True, exist_ok=True)
    interval = 2.0 if duration <= 90 else 4.0 if duration <= 300 else max(6.0, duration / 80)
    times = candidate_times(duration, scenes, interval)
    if len(times) > max_frames * 6:  # bound the work on long videos
        step = len(times) / (max_frames * 6)
        times = [times[int(i * step)] for i in range(max_frames * 6)]
    kept: list[dict] = []
    for i, t in enumerate(times):
        p = frames_dir / f"cand_{i:04d}.jpg"
        if not grab_frame(ffmpeg, src, t, p):
            continue
        h = dhash(p)
        if any(hamming(h, k["hash"]) <= dedupe_distance for k in kept[-8:]):
            p.unlink(missing_ok=True)
            continue
        kept.append({"t": t, "path": p, "hash": h})
    if len(kept) > max_frames:
        # Keep an even spread across the video
        step = len(kept) / max_frames
        chosen = {int(i * step) for i in range(max_frames)}
        for i, k in enumerate(kept):
            if i not in chosen:
                k["path"].unlink(missing_ok=True)
        kept = [k for i, k in enumerate(kept) if i in chosen]
    out = []
    for idx, k in enumerate(kept):
        final = frames_dir / f"{idx}.jpg"
        k["path"].replace(final)
        out.append({"t": k["t"], "path": final, "hash": k["hash"]})
    for stale in frames_dir.glob("cand_*.jpg"):
        stale.unlink(missing_ok=True)
    return out


def frame_hash_similarity(a: list[int], b: list[int], max_dist: int = 8) -> float:
    """Fraction of frames in the shorter list that have a near-identical frame in the other."""
    if not a or not b:
        return 0.0
    short, long_ = (a, b) if len(a) <= len(b) else (b, a)
    hits = sum(1 for x in short if any(hamming(x, y) <= max_dist for y in long_))
    return hits / len(short)
