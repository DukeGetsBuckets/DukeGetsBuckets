"""End-to-end component checks used by the Settings → Self-test button and `reel-intel doctor`."""
from __future__ import annotations

import subprocess
import tempfile
import time
from pathlib import Path
from typing import TYPE_CHECKING

from PIL import Image, ImageDraw, ImageFont

from . import hardware
from .fetch import ffmpeg_binaries

if TYPE_CHECKING:
    from .pipeline import Services


def _font(size: int):
    for name in ("arial.ttf", "segoeui.ttf", "DejaVuSans.ttf", "LiberationSans-Regular.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def test_image(path: Path, text: str = "Reel Intelligence 2026") -> Path:
    im = Image.new("RGB", (900, 260), "white")
    d = ImageDraw.Draw(im)
    d.text((40, 90), text, fill="black", font=_font(64))
    im.save(path, quality=92)
    return path


def run_selftest(svc: "Services") -> list[dict]:
    results: list[dict] = []

    def check(name: str, fn) -> None:
        t0 = time.time()
        try:
            detail = fn()
            results.append({"name": name, "ok": True, "detail": detail, "seconds": round(time.time() - t0, 2)})
        except Exception as e:
            results.append({"name": name, "ok": False, "detail": str(e)[:400], "seconds": round(time.time() - t0, 2)})

    tmp = Path(tempfile.mkdtemp(prefix="ri-selftest-"))
    ff, fp = ffmpeg_binaries()

    def hw():
        g = hardware.gpus()
        cpu = hardware.cpu_info()
        gpu = ", ".join(f"{x['name']} {x['vram_total_mb'] // 1024} GB (driver {x['driver']})" for x in g) or "no NVIDIA GPU"
        return f"{cpu['model']} · {cpu['threads']} threads · {hardware.ram_gb()} GB RAM · {gpu} · CUDA for Whisper: {hardware.cuda_available_for_ctranslate2()}"

    def ffmpeg():
        if not ff or not fp:
            raise RuntimeError("ffmpeg/ffprobe not on PATH")
        out = subprocess.run([ff, "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                              "-ar", "16000", "-ac", "1", str(tmp / "tone.wav")], capture_output=True,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if out.returncode != 0:
            raise RuntimeError(out.stderr.decode(errors="ignore")[:200])
        return f"{ff}"

    def whisper():
        s = svc.config.settings
        wav = tmp / "tone.wav"
        if not wav.exists():
            raise RuntimeError("needs ffmpeg")
        with svc.gpu_lock:
            res = svc.whisper.transcribe(wav, model=s.whisper_model, device=s.whisper_device,
                                         compute_type=s.whisper_compute_type, language="en", duration=2,
                                         progress=lambda *_: None)
        extra = f" — {res['fallback_reason']}" if res.get("fallback_reason") else ""
        return f"faster-whisper {res['model']} on {res['device']}/{res['compute_type']} ran in {res['seconds']}s{extra}"

    def ocr():
        img = test_image(tmp / "ocr.jpg")
        lines = svc.ocr.read(img)
        txt = " ".join(l["text"] for l in lines)
        if "reel" not in txt.lower():
            raise RuntimeError(f"unexpected OCR output: {txt!r}")
        return f"read: {txt!r}"

    def llm():
        c = svc.llm
        if not c.reachable():
            raise RuntimeError(f"no LLM server at {svc.config.settings.llm_base_url} (start Ollama)")
        m = svc.resolved_models()
        if not m["text"]:
            raise RuntimeError("no text model installed")
        out = c.chat_json(m["text"], "Return JSON only.", 'Return {"ok": true, "sum": 2+3 as a number}.',
                          {"type": "object", "properties": {"ok": {"type": "boolean"}, "sum": {"type": "number"}},
                           "required": ["ok", "sum"]}, max_tokens=50, num_ctx=2048)
        return f"{c.provider()} · {m['text']} → {out}"

    def vision():
        c = svc.llm
        m = svc.resolved_models() if c.reachable() else {}
        if not m.get("vision"):
            raise RuntimeError("no vision-capable model installed")
        img = test_image(tmp / "vision.jpg", "HELLO 42")
        out = c.chat(m["vision"], "Answer briefly.", "What text is written in this image?", images=[img],
                     max_tokens=40, num_ctx=4096)
        return f"{m['vision']} → {out.strip()[:80]!r}"

    def embed():
        c = svc.llm
        m = svc.resolved_models() if c.reachable() else {}
        if not m.get("embed"):
            raise RuntimeError("no embedding model installed (semantic search uses keyword fallback)")
        v = c.embed(m["embed"], ["hello world"])[0]
        return f"{m['embed']} · {len(v)} dimensions"

    def storage():
        p = svc.config.storage_dir / ".write-test"
        p.write_text("ok")
        p.unlink()
        return str(svc.config.storage_dir)

    for name, fn in (("Hardware", hw), ("FFmpeg", ffmpeg), ("Transcription (Faster-Whisper)", whisper),
                     ("OCR (RapidOCR)", ocr), ("Local LLM", llm), ("Vision model", vision),
                     ("Embeddings", embed), ("Storage", storage)):
        check(name, fn)
    return results
