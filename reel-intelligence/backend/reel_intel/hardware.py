"""Hardware discovery and model recommendations.

Detection is done at runtime on the machine that actually runs the service, so
model choices follow the real GPU/VRAM rather than an assumed spec sheet.
"""
from __future__ import annotations

import os
import platform
import shutil
import subprocess
from functools import lru_cache
from typing import Any


def _run(cmd: list[str], timeout: float = 8) -> str | None:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return out.stdout if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def gpus() -> list[dict[str, Any]]:
    """Query NVIDIA GPUs via nvidia-smi (ships with the driver on Windows and Linux)."""
    smi = shutil.which("nvidia-smi")
    if not smi and os.name == "nt":
        cand = r"C:\Windows\System32\nvidia-smi.exe"
        smi = cand if os.path.exists(cand) else None
    if not smi:
        return []
    out = _run([smi, "--query-gpu=name,memory.total,memory.free,driver_version,compute_cap",
                "--format=csv,noheader,nounits"])
    result = []
    for line in (out or "").strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 4:
            continue
        try:
            result.append({
                "name": parts[0],
                "vram_total_mb": int(float(parts[1])),
                "vram_free_mb": int(float(parts[2])),
                "driver": parts[3],
                "compute_capability": parts[4] if len(parts) > 4 else None,
            })
        except ValueError:
            continue
    return result


@lru_cache(maxsize=1)
def cpu_info() -> dict[str, Any]:
    model = platform.processor() or ""
    if os.name == "nt":
        out = _run(["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).Name"])
        if out and out.strip():
            model = out.strip().splitlines()[0]
    elif os.path.exists("/proc/cpuinfo"):
        with open("/proc/cpuinfo", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.startswith("model name"):
                    model = line.split(":", 1)[1].strip()
                    break
    threads = os.cpu_count() or 1
    cores = threads
    try:
        import psutil  # optional
        cores = psutil.cpu_count(logical=False) or threads
    except Exception:
        if os.name == "nt":
            out = _run(["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).NumberOfCores"])
            if out and out.strip().isdigit():
                cores = int(out.strip())
    return {"model": model or platform.machine(), "cores": cores, "threads": threads}


def ram_gb() -> float | None:
    try:
        if os.name == "nt":
            import ctypes

            class MEMSTAT(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                            ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                            ("sullAvailExtendedVirtual", ctypes.c_ulonglong)]
            st = MEMSTAT()
            st.dwLength = ctypes.sizeof(MEMSTAT)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st))
            return round(st.ullTotalPhys / 1024 ** 3, 1)
        return round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 1024 ** 3, 1)
    except Exception:
        return None


def cuda_available_for_ctranslate2() -> bool:
    try:
        import ctranslate2
        return ctranslate2.get_cuda_device_count() > 0
    except Exception:
        return False


def snapshot() -> dict[str, Any]:
    return {
        "os": platform.platform(),
        "python": platform.python_version(),
        "cpu": cpu_info(),
        "ram_gb": ram_gb(),
        "gpus": gpus(),
        "cuda_ctranslate2": cuda_available_for_ctranslate2(),
    }


def recommend_whisper(vram_mb: int | None, cuda: bool) -> tuple[str, str, str]:
    """(model, device, compute_type) for the detected hardware."""
    if cuda and vram_mb and vram_mb >= 6000:
        return "large-v3-turbo", "cuda", "float16"
    if cuda and vram_mb and vram_mb >= 3000:
        return "small", "cuda", "int8_float16"
    threads = cpu_info()["threads"]
    # Measured: large-v3-turbo int8 runs at ~0.32x realtime on 4 cores, so 12+ threads handle it comfortably.
    return ("large-v3-turbo" if threads >= 12 else "small" if threads >= 8 else "base"), "cpu", "int8"


# Preference order for the local LLM. Qwen 3.5 models are natively multimodal
# (text + images), so one model can serve both analysis and frame description.
TEXT_MODEL_PREFS = ["qwen3.8", "qwen3.6", "qwen3.5", "qwen3-vl", "qwen3", "qwen2.5vl", "qwen2.5", "qwen"]
VISION_MODEL_PREFS = ["qwen3.5", "qwen3.6", "qwen3.8", "qwen3-vl", "qwen2.5vl", "llava", "gemma3", "minicpm-v"]
EMBED_MODEL_PREFS = ["qwen3-embedding", "nomic-embed-text", "mxbai-embed-large", "bge-m3", "all-minilm", "snowflake-arctic-embed"]
VISION_CAPABLE = ("qwen3.5", "qwen3.6", "qwen3.8", "qwen3-vl", "qwen2.5vl", "llava", "gemma3", "minicpm-v", "llama3.2-vision", "moondream")


def _size_b(name: str) -> float:
    import re
    m = re.search(r":(\d+(?:\.\d+)?)b", name)
    return float(m.group(1)) if m else 8.0


def pick_model(available: list[str], prefs: list[str], vram_mb: int | None, *, embed: bool = False,
               require_vision: bool = False) -> str | None:
    """Choose the best installed model that fits in VRAM (largest that fits, by family preference)."""
    budget_b = 14.0 if not vram_mb else max(1.0, (vram_mb / 1024 - 3.0) / 0.68)  # ~0.68 GB per B params at Q4 + overhead
    names = [a for a in available if (("embed" in a) == embed)]
    if require_vision:
        names = [a for a in names if any(a.startswith(v) for v in VISION_CAPABLE)]
    for fam in prefs:
        cands = [a for a in names if a.split(":")[0] == fam]
        fitting = sorted([c for c in cands if _size_b(c) <= budget_b], key=_size_b, reverse=True)
        if fitting:
            return fitting[0]
        if cands and embed:
            return sorted(cands, key=_size_b)[0]
    return None


def recommended_pulls(vram_mb: int | None) -> dict[str, str]:
    """Models the installer pulls when nothing suitable is installed."""
    if vram_mb and vram_mb >= 14000:
        return {"text": "qwen3.5:9b", "vision": "qwen3.5:9b", "embed": "qwen3-embedding:0.6b"}
    if vram_mb and vram_mb >= 7000:
        return {"text": "qwen3.5:4b", "vision": "qwen3.5:4b", "embed": "qwen3-embedding:0.6b"}
    return {"text": "qwen3.5:2b", "vision": "qwen3.5:2b", "embed": "qwen3-embedding:0.6b"}
