"""Faster-Whisper transcription with GPU → CPU fallback and VRAM management.

* The model is loaded lazily and cached; it is released after an idle timeout
  (or immediately in low-VRAM mode) so the LLM can use the GPU.
* If CUDA initialisation or inference fails (missing cuDNN, unsupported GPU
  architecture, out-of-memory), the service retries on CPU and records why,
  so a misconfigured driver degrades speed rather than breaking the pipeline.
"""
from __future__ import annotations

import gc
import glob
import logging
import os
import sys
import threading
import time
from pathlib import Path
from typing import Callable

from . import hardware

log = logging.getLogger("reel_intel.whisper")

_dll_dirs_added = False


def ensure_cuda_dlls() -> None:
    """On Windows, expose cuBLAS/cuDNN DLLs shipped by the nvidia-* pip wheels."""
    global _dll_dirs_added
    if _dll_dirs_added or os.name != "nt":
        return
    _dll_dirs_added = True
    for base in sys.path:
        for d in glob.glob(os.path.join(base, "nvidia", "*", "bin")):
            try:
                os.add_dll_directory(d)
                os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
            except OSError:
                pass


def load_wav(path: Path):
    """Read the 16 kHz mono PCM WAV produced by the audio stage into float32 samples.

    Passing samples directly avoids faster-whisper's PyAV decoder (fewer native
    dependencies, no PyAV version coupling).
    """
    import wave

    import numpy as np
    with wave.open(str(path), "rb") as w:
        if w.getsampwidth() != 2 or w.getnchannels() != 1 or w.getframerate() != 16000:
            raise ValueError("expected 16 kHz mono 16-bit PCM")
        data = w.readframes(w.getnframes())
    return np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0


class WhisperService:
    def __init__(self, idle_unload_s: int = 300):
        self._model = None
        self._key: tuple[str, str, str] | None = None
        self._lock = threading.RLock()
        self._last_used = 0.0
        self.idle_unload_s = idle_unload_s
        self.last_fallback_reason: str | None = None
        self.cuda_broken = False

    def resolve(self, model: str, device: str, compute_type: str) -> tuple[str, str, str]:
        gpus = hardware.gpus()
        vram = gpus[0]["vram_total_mb"] if gpus else None
        cuda_ok = hardware.cuda_available_for_ctranslate2() and not self.cuda_broken
        rec_model, rec_device, rec_ct = hardware.recommend_whisper(vram, cuda_ok)
        dev = rec_device if device == "auto" else device
        if dev == "cuda" and not cuda_ok:
            dev = "cpu"
        m = rec_model if model == "auto" else model
        if model == "auto" and dev == "cpu" and rec_device == "cuda":
            m = "small"
        ct = compute_type
        if ct == "auto":
            ct = (rec_ct if rec_device == dev else None) or ("float16" if dev == "cuda" else "int8")
        if dev == "cpu" and ct in ("float16", "int8_float16", "bfloat16"):
            ct = "int8"
        return m, dev, ct

    def _load(self, key: tuple[str, str, str]):
        from faster_whisper import WhisperModel
        if self._model is not None and self._key == key:
            return self._model
        self.unload()
        name, dev, ct = key
        if dev == "cuda":
            ensure_cuda_dlls()
        threads = 0 if dev == "cuda" else max(1, (os.cpu_count() or 4) - 1)
        t0 = time.time()
        self._model = WhisperModel(name, device=dev, compute_type=ct, cpu_threads=threads)
        self._key = key
        log.info("loaded whisper %s on %s/%s in %.1fs", name, dev, ct, time.time() - t0)
        return self._model

    def unload(self) -> None:
        with self._lock:
            if self._model is not None:
                del self._model
                self._model = None
                self._key = None
                gc.collect()

    def maybe_idle_unload(self) -> None:
        if self._model is not None and time.time() - self._last_used > self.idle_unload_s:
            self.unload()

    @property
    def loaded(self) -> tuple[str, str, str] | None:
        return self._key

    def transcribe(self, audio: Path, *, model: str, device: str, compute_type: str, language: str | None,
                   duration: float, progress: Callable[[float, str], None], glossary: str = "") -> dict:
        key = self.resolve(model, device, compute_type)
        with self._lock:
            try:
                return self._transcribe(key, audio, language, duration, progress, glossary)
            except Exception as e:  # CUDA problems → CPU fallback
                if key[1] != "cuda":
                    raise
                msg = str(e)
                log.warning("GPU transcription failed (%s); falling back to CPU", msg)
                self.last_fallback_reason = msg[:300]
                if "out of memory" not in msg.lower():
                    self.cuda_broken = True  # don't keep retrying a broken CUDA setup this session
                self.unload()
                cpu_key = ("small" if model == "auto" else key[0], "cpu", "int8")
                result = self._transcribe(cpu_key, audio, language, duration, progress, glossary)
                result["fallback_reason"] = f"GPU failed, used CPU: {msg[:160]}"
                return result
            finally:
                self._last_used = time.time()

    def _transcribe(self, key, audio: Path, language: str | None, duration: float,
                    progress: Callable[[float, str], None], glossary: str = "") -> dict:
        m = self._load(key)
        t0 = time.time()
        segments_iter, info = m.transcribe(
            load_wav(audio), language=language or None, beam_size=5, vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 500}, condition_on_previous_text=False,
            # Vocabulary hint from on-screen text (product names, code identifiers). Only biases spelling.
            initial_prompt=f"Glossary: {glossary}." if glossary else None,
        )
        segments = []
        total = duration or info.duration or 1
        for s in segments_iter:
            text = s.text.strip()
            if text:
                segments.append({"start": round(s.start, 2), "end": round(s.end, 2), "text": text})
            progress(min(0.99, s.end / total), f"{s.end:.0f}s / {total:.0f}s")
        elapsed = time.time() - t0
        return {
            "language": info.language,
            "language_probability": round(info.language_probability or 0, 3),
            "segments": segments,
            "text": " ".join(s["text"] for s in segments),
            "model": key[0], "device": key[1], "compute_type": key[2],
            "seconds": round(elapsed, 2),
            "realtime_factor": round(elapsed / total, 3) if total else None,
        }
