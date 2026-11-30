"""Local LLM client.

Talks to Ollama's native API (preferred: structured JSON output, image input,
``think`` control, explicit ``keep_alive`` for VRAM management) and falls back
to any OpenAI-compatible local server (LM Studio, llama.cpp server, vLLM).
The endpoint is expected to be on localhost and is never exposed by this app.
"""
from __future__ import annotations

import base64
import json
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any

import httpx

from . import hardware

log = logging.getLogger("reel_intel.llm")


class LLMError(RuntimeError):
    pass


class LLMClient:
    def __init__(self, base_url: str, timeout_s: int = 600):
        self.base_url = base_url.rstrip("/")
        self.timeout_s = timeout_s
        self._provider: str | None = None
        self._models_cache: tuple[float, list[str]] | None = None
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ discovery
    def _client(self, timeout: float | None = None) -> httpx.Client:
        # trust_env=False: never route local inference through a system proxy.
        return httpx.Client(timeout=timeout or self.timeout_s, trust_env=False)

    def provider(self) -> str | None:
        if self._provider:
            return self._provider
        with self._client(5) as c:
            try:
                if c.get(f"{self.base_url}/api/tags").status_code == 200:
                    self._provider = "ollama"
                    return self._provider
            except httpx.HTTPError:
                pass
            try:
                if c.get(f"{self.base_url}/v1/models").status_code == 200:
                    self._provider = "openai"
                    return self._provider
            except httpx.HTTPError:
                pass
        return None

    def reachable(self) -> bool:
        return self.provider() is not None

    def models(self, refresh: bool = False) -> list[str]:
        if not refresh and self._models_cache and time.time() - self._models_cache[0] < 30:
            return self._models_cache[1]
        prov = self.provider()
        names: list[str] = []
        try:
            with self._client(5) as c:
                if prov == "ollama":
                    names = [m["name"] for m in c.get(f"{self.base_url}/api/tags").json().get("models", [])]
                elif prov == "openai":
                    names = [m["id"] for m in c.get(f"{self.base_url}/v1/models").json().get("data", [])]
        except (httpx.HTTPError, ValueError, KeyError):
            names = []
        self._models_cache = (time.time(), names)
        return names

    def resolve(self, configured: str, role: str, vram_mb: int | None) -> str | None:
        """Resolve "auto" to the best installed model for a role (text | vision | embed)."""
        avail = self.models()
        if configured and configured != "auto":
            if not avail or configured in avail or f"{configured}:latest" in avail:
                return configured
            log.warning("Configured %s model %s is not installed; falling back to auto", role, configured)
        if role == "embed":
            return hardware.pick_model(avail, hardware.EMBED_MODEL_PREFS, vram_mb, embed=True)
        if role == "vision":
            return hardware.pick_model(avail, hardware.VISION_MODEL_PREFS, vram_mb, require_vision=True)
        return hardware.pick_model(avail, hardware.TEXT_MODEL_PREFS, vram_mb)

    # ------------------------------------------------------------------ inference
    def chat(self, model: str, system: str, user: str, *, schema: dict | None = None,
             images: list[Path] | None = None, temperature: float = 0.2, num_ctx: int = 16384,
             keep_alive: str | int = "5m", max_tokens: int = 4096) -> str:
        prov = self.provider()
        if prov is None:
            raise LLMError(f"No local LLM server reachable at {self.base_url}. Start Ollama (or LM Studio) and retry.")
        imgs_b64 = [base64.b64encode(Path(p).read_bytes()).decode() for p in (images or [])]
        t0 = time.time()
        try:
            with self._client() as c:
                if prov == "ollama":
                    msg: dict[str, Any] = {"role": "user", "content": user}
                    if imgs_b64:
                        msg["images"] = imgs_b64
                    body: dict[str, Any] = {
                        "model": model, "stream": False, "think": False, "keep_alive": keep_alive,
                        "messages": [{"role": "system", "content": system}, msg],
                        "options": {"temperature": temperature, "num_ctx": num_ctx, "num_predict": max_tokens},
                    }
                    if schema is not None:
                        body["format"] = schema
                    r = c.post(f"{self.base_url}/api/chat", json=body)
                    if r.status_code == 400 and "think" in r.text:
                        body.pop("think")  # model without thinking support
                        r = c.post(f"{self.base_url}/api/chat", json=body)
                    if r.status_code >= 400:
                        raise LLMError(f"Ollama returned {r.status_code}: {r.text[:300]}")
                    out = r.json()["message"]["content"]
                else:
                    content: Any = user
                    if imgs_b64:
                        content = [{"type": "text", "text": user}] + [
                            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b}"}} for b in imgs_b64]
                    body = {"model": model, "temperature": temperature, "max_tokens": max_tokens,
                            "messages": [{"role": "system", "content": system}, {"role": "user", "content": content}]}
                    if schema is not None:
                        body["response_format"] = {"type": "json_schema", "json_schema": {"name": "result", "schema": schema}}
                    r = c.post(f"{self.base_url}/v1/chat/completions", json=body)
                    if r.status_code >= 400:
                        raise LLMError(f"LLM server returned {r.status_code}: {r.text[:300]}")
                    out = r.json()["choices"][0]["message"]["content"]
        except httpx.TimeoutException as e:
            raise LLMError(f"Local LLM timed out after {self.timeout_s}s ({model})") from e
        except httpx.HTTPError as e:
            raise LLMError(f"Local LLM request failed: {e}") from e
        log.info("llm %s %.1fs", model, time.time() - t0)
        return out

    def chat_json(self, model: str, system: str, user: str, schema: dict, **kw: Any) -> dict:
        raw = self.chat(model, system, user, schema=schema, **kw)
        return parse_json_loose(raw)

    def unload(self, model: str) -> None:
        """Free VRAM held by a model (Ollama only)."""
        if self.provider() != "ollama" or not model:
            return
        try:
            with self._client(15) as c:
                c.post(f"{self.base_url}/api/generate", json={"model": model, "keep_alive": 0})
        except httpx.HTTPError:
            pass

    def embed(self, model: str, texts: list[str]) -> list[list[float]]:
        prov = self.provider()
        if not texts:
            return []
        with self._client(120) as c:
            if prov == "ollama":
                r = c.post(f"{self.base_url}/api/embed", json={"model": model, "input": texts, "keep_alive": "10m"})
                if r.status_code >= 400:
                    raise LLMError(f"Embedding failed: {r.text[:200]}")
                return r.json()["embeddings"]
            if prov == "openai":
                r = c.post(f"{self.base_url}/v1/embeddings", json={"model": model, "input": texts})
                if r.status_code >= 400:
                    raise LLMError(f"Embedding failed: {r.text[:200]}")
                return [d["embedding"] for d in r.json()["data"]]
        raise LLMError("No LLM server reachable for embeddings")


def parse_json_loose(raw: str) -> dict:
    """Parse model output as JSON, tolerating code fences or leading prose."""
    raw = (raw or "").strip()
    raw = re.sub(r"^<think>.*?</think>", "", raw, flags=re.S).strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S)
    try:
        v = json.loads(raw)
        if isinstance(v, dict):
            return v
    except ValueError:
        pass
    start, end = raw.find("{"), raw.rfind("}")
    if start >= 0 and end > start:
        try:
            v = json.loads(raw[start:end + 1])
            if isinstance(v, dict):
                return v
        except ValueError:
            pass
    raise LLMError("Model did not return valid JSON")
