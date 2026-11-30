"""Settings, data-directory layout and secrets.

Everything lives under one data directory (``RI_DATA_DIR``, default
``~/ReelIntelligence``) so the whole library can be backed up or moved by
copying a single folder. Video storage can be pointed elsewhere (e.g. a large
secondary drive) with the ``storage_dir`` setting.
"""
from __future__ import annotations

import json
import os
import secrets
import threading
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, field_validator

VERSION = "1.0.0"

DEFAULT_CATEGORIES = [
    {"key": "ai", "label": "AI"},
    {"key": "software_development", "label": "Software development"},
    {"key": "cybersecurity", "label": "Cybersecurity"},
    {"key": "entrepreneurship", "label": "Entrepreneurship"},
    {"key": "marketing", "label": "Marketing"},
    {"key": "productivity", "label": "Productivity"},
    {"key": "design", "label": "Design"},
    {"key": "finance", "label": "Finance"},
    {"key": "career", "label": "Career"},
    {"key": "other", "label": "Other"},
]

WHISPER_MODELS = ["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo", "distil-large-v3"]


class Settings(BaseModel):
    storage_dir: str = ""
    keep_videos: bool = True
    max_duration_s: int = Field(1200, ge=10, le=4 * 3600)
    max_upload_mb: int = Field(2048, ge=1, le=20480)

    whisper_model: str = "auto"
    whisper_device: str = "auto"  # auto | cuda | cpu
    whisper_compute_type: str = "auto"  # auto | float16 | int8_float16 | int8 | float32
    whisper_language: str | None = None

    llm_base_url: str = "http://127.0.0.1:11434"
    text_model: str = "auto"
    vision_model: str = "auto"
    embed_model: str = "auto"
    enable_vision: bool = True
    max_keyframes: int = Field(12, ge=1, le=60)
    vision_frames: int = Field(6, ge=0, le=24)
    llm_context_tokens: int = Field(16384, ge=2048, le=262144)
    llm_timeout_s: int = Field(600, ge=30, le=7200)
    low_vram_mode: bool = False

    max_attempts: int = Field(3, ge=1, le=10)
    allow_direct_urls: bool = True

    user_profile: str = (
        "Developer and entrepreneur. Wants practical, implementable insights that improve "
        "existing projects, security and business outcomes."
    )
    categories: list[dict[str, str]] = Field(default_factory=lambda: [dict(c) for c in DEFAULT_CATEGORIES])

    @field_validator("whisper_device")
    @classmethod
    def _dev(cls, v: str) -> str:
        if v not in {"auto", "cuda", "cpu"}:
            raise ValueError("whisper_device must be auto, cuda or cpu")
        return v

    @field_validator("whisper_compute_type")
    @classmethod
    def _ct(cls, v: str) -> str:
        if v not in {"auto", "float16", "int8_float16", "int8", "float32", "bfloat16"}:
            raise ValueError("unsupported compute type")
        return v

    @field_validator("whisper_model")
    @classmethod
    def _wm(cls, v: str) -> str:
        if v != "auto" and v not in WHISPER_MODELS:
            raise ValueError(f"whisper_model must be one of auto, {', '.join(WHISPER_MODELS)}")
        return v

    @field_validator("llm_base_url")
    @classmethod
    def _llm_url(cls, v: str) -> str:
        v = v.strip().rstrip("/")
        if not (v.startswith("http://") or v.startswith("https://")):
            raise ValueError("llm_base_url must start with http:// or https://")
        return v

    @field_validator("categories")
    @classmethod
    def _cats(cls, v: list[dict[str, str]]) -> list[dict[str, str]]:
        out, seen = [], set()
        for c in v:
            key = str(c.get("key", "")).strip().lower().replace(" ", "_")[:40]
            label = str(c.get("label", key)).strip()[:60]
            if key and key not in seen:
                seen.add(key)
                out.append({"key": key, "label": label or key})
        if "other" not in seen:
            out.append({"key": "other", "label": "Other"})
        return out


class AppConfig:
    """Process-wide configuration: paths, persisted settings and secrets."""

    def __init__(self, data_dir: str | os.PathLike[str] | None = None):
        self.data_dir = Path(data_dir or os.environ.get("RI_DATA_DIR") or Path.home() / "ReelIntelligence").expanduser().resolve()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.settings_path = self.data_dir / "settings.json"
        self.secret_path = self.data_dir / "secret.json"
        self.db_path = self.data_dir / "library.db"
        self.log_dir = self.data_dir / "logs"
        self.log_dir.mkdir(exist_ok=True)
        self._lock = threading.RLock()
        self.settings = self._load_settings()
        self._secret = self._load_secret()

    # ----- settings -------------------------------------------------------
    def _load_settings(self) -> Settings:
        if self.settings_path.exists():
            try:
                raw = json.loads(self.settings_path.read_text("utf-8"))
                return Settings(**{k: v for k, v in raw.items() if k in Settings.model_fields})
            except Exception:  # corrupt file → keep a copy, fall back to defaults
                self.settings_path.rename(self.settings_path.with_suffix(".corrupt.json"))
        s = Settings()
        self._write_settings(s)
        return s

    def _write_settings(self, s: Settings) -> None:
        tmp = self.settings_path.with_suffix(".tmp")
        tmp.write_text(s.model_dump_json(indent=2), "utf-8")
        os.replace(tmp, self.settings_path)

    def update_settings(self, patch: dict[str, Any]) -> Settings:
        with self._lock:
            data = self.settings.model_dump()
            for k, v in patch.items():
                if k in Settings.model_fields:
                    data[k] = v
            new = Settings(**data)
            if new.storage_dir:
                p = Path(new.storage_dir).expanduser()
                p.mkdir(parents=True, exist_ok=True)
                new.storage_dir = str(p.resolve())
            self._write_settings(new)
            self.settings = new
            return new

    @property
    def storage_dir(self) -> Path:
        p = Path(self.settings.storage_dir).expanduser() if self.settings.storage_dir else self.data_dir / "media"
        p.mkdir(parents=True, exist_ok=True)
        return p

    def video_dir(self, video_id: int) -> Path:
        p = self.storage_dir / f"v{int(video_id):06d}"
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def tmp_dir(self) -> Path:
        p = self.storage_dir / "_incoming"
        p.mkdir(parents=True, exist_ok=True)
        return p

    # ----- secrets --------------------------------------------------------
    def _load_secret(self) -> dict[str, str]:
        if self.secret_path.exists():
            try:
                data = json.loads(self.secret_path.read_text("utf-8"))
                if data.get("access_token") and data.get("session_key"):
                    if not (self.data_dir / "access-token.txt").exists():
                        self._write_secret(data)
                    return data
            except Exception:
                pass
        env_token = os.environ.get("RI_ACCESS_TOKEN")
        data = {
            "access_token": env_token or secrets.token_urlsafe(24),
            "session_key": secrets.token_hex(32),
        }
        self._write_secret(data)
        return data

    def _write_secret(self, data: dict[str, str]) -> None:
        tmp = self.secret_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2), "utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        os.replace(tmp, self.secret_path)
        # Human-readable copy for the start script and for signing in on a new device.
        tok = self.data_dir / "access-token.txt"
        tok.write_text(data["access_token"] + "\n", "utf-8")
        try:
            os.chmod(tok, 0o600)
        except OSError:
            pass

    @property
    def access_token(self) -> str:
        return self._secret["access_token"]

    @property
    def session_key(self) -> bytes:
        return bytes.fromhex(self._secret["session_key"])

    def rotate_token(self) -> str:
        with self._lock:
            # A new session key also invalidates every existing login cookie.
            self._secret = {"access_token": secrets.token_urlsafe(24), "session_key": secrets.token_hex(32)}
            self._write_secret(self._secret)
            return self._secret["access_token"]
