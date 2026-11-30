"""Input validation and defensive helpers.

* URL validation: scheme/host/port checks, platform allowlist, SSRF guard
  (rejects anything that resolves to a private, loopback, link-local or
  otherwise non-public address).
* Prompt-injection handling: video content is untrusted. We detect
  instruction-like text, neutralise delimiter spoofing, and always wrap the
  content in explicit "untrusted data" fences before it reaches any LLM or a
  generated Claude Code prompt.
* Session cookies: HMAC-signed, expiring, invalidated on token rotation.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import re
import socket
import threading
import time
import unicodedata
from dataclasses import dataclass
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

MAX_URL_LENGTH = 2048

# Hosts we hand to yt-dlp's site extractors. Everything else is treated as a
# "direct video URL" (only if enabled) and fetched with SSRF protection.
PLATFORM_HOSTS: dict[str, tuple[str, ...]] = {
    "instagram": ("instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am"),
    "tiktok": ("tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"),
    "youtube": ("youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com"),
}

TRACKING_PARAMS = {"igsh", "igshid", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term",
                   "si", "feature", "_r", "_t", "is_from_webapp", "sender_device", "share_app_id", "fbclid"}

URL_RE = re.compile(r"https?://[^\s<>\"'`]+", re.IGNORECASE)


class ValidationError(ValueError):
    """Raised for user input we refuse to process. Message is user-facing."""


@dataclass(frozen=True)
class ParsedSource:
    url: str               # normalised URL that will be fetched
    platform: str          # instagram | tiktok | youtube | web
    canonical_key: str | None  # stable identity for duplicate detection, e.g. "instagram:C8xyz"
    kind: str              # reel | short | video | post | direct


def extract_urls(text: str, limit: int = 50) -> list[str]:
    """Pull URLs out of arbitrary share-sheet text ("Check this out! https://…")."""
    if not text:
        return []
    found = []
    for m in URL_RE.finditer(text[:20000]):
        u = m.group(0).rstrip(").,;!?]}'\"")
        if u not in found:
            found.append(u)
        if len(found) >= limit:
            break
    return found


def _strip_tracking(query: str) -> str:
    q = parse_qs(query, keep_blank_values=False)
    kept = {k: v for k, v in q.items() if k.lower() not in TRACKING_PARAMS}
    return urlencode(kept, doseq=True)


def platform_for_host(host: str) -> str | None:
    host = host.lower().rstrip(".")
    for name, hosts in PLATFORM_HOSTS.items():
        if host in hosts:
            return name
    return None


def parse_source_url(raw: str, allow_direct: bool = True) -> ParsedSource:
    """Validate and normalise a user-supplied video URL."""
    if not isinstance(raw, str):
        raise ValidationError("URL must be a string")
    raw = raw.strip()
    if not raw:
        raise ValidationError("Empty URL")
    if len(raw) > MAX_URL_LENGTH:
        raise ValidationError("URL is too long")
    if any(ord(c) < 32 for c in raw):
        raise ValidationError("URL contains control characters")
    if re.match(r"^[a-z][a-z0-9+.-]*:(//)?", raw, re.I) and not re.match(r"^https?://", raw, re.I) \
            and not re.match(r"^[\w.-]+\.[a-z]{2,}(:\d+)?(/|$)", raw, re.I):
        raise ValidationError("Only http(s) links are supported")
    if not re.match(r"^https?://", raw, re.I):
        raw = "https://" + raw
    parts = urlsplit(raw)
    if parts.scheme.lower() not in ("http", "https"):
        raise ValidationError("Only http(s) URLs are supported")
    if parts.username or parts.password:
        raise ValidationError("URLs containing credentials are not allowed")
    host = (parts.hostname or "").lower()
    if not host or "." not in host:
        raise ValidationError("URL has no valid host")
    try:
        port = parts.port
    except ValueError:
        raise ValidationError("Invalid port in URL")
    if port not in (None, 80, 443):
        raise ValidationError("Non-standard ports are not allowed")
    try:
        host.encode("ascii")
    except UnicodeEncodeError:
        host = host.encode("idna").decode("ascii")

    platform = platform_for_host(host)
    path = re.sub(r"/{2,}", "/", parts.path or "/")
    query = _strip_tracking(parts.query)

    if platform == "instagram":
        m = re.match(r"^/(?:[\w.]+/)?(reels?|p|tv)/([A-Za-z0-9_-]{5,})", path)
        if not m:
            raise ValidationError("That Instagram link is not a reel or post (expected /reel/<id>)")
        kind = "reel" if m.group(1).startswith("reel") else "post"
        code = m.group(2)
        url = f"https://www.instagram.com/{'reel' if kind == 'reel' else 'p'}/{code}/"
        return ParsedSource(url, "instagram", f"instagram:{code}", kind)

    if platform == "tiktok":
        if host in ("vm.tiktok.com", "vt.tiktok.com"):
            # Short share links redirect to the canonical URL; identity resolved after fetch.
            code = path.strip("/").split("/")[0]
            if not re.fullmatch(r"[A-Za-z0-9]{5,20}", code or ""):
                raise ValidationError("Invalid TikTok short link")
            return ParsedSource(f"https://{host}/{code}/", "tiktok", None, "video")
        m = re.match(r"^/@([\w.-]+)/(?:video|photo)/(\d{8,25})", path)
        if not m:
            raise ValidationError("That TikTok link is not a video (expected /@user/video/<id>)")
        return ParsedSource(f"https://www.tiktok.com/@{m.group(1)}/video/{m.group(2)}", "tiktok", f"tiktok:{m.group(2)}", "video")

    if platform == "youtube":
        vid = None
        if host == "youtu.be":
            vid = path.strip("/").split("/")[0]
        elif path.startswith("/shorts/") or path.startswith("/live/"):
            vid = path.split("/")[2] if len(path.split("/")) > 2 else None
        elif path == "/watch":
            vid = (parse_qs(parts.query).get("v") or [None])[0]
        if not vid or not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            raise ValidationError("That YouTube link is not a single video or Short")
        kind = "short" if path.startswith("/shorts/") else "video"
        return ParsedSource(f"https://www.youtube.com/watch?v={vid}", "youtube", f"youtube:{vid}", kind)

    # Generic / direct URL
    if not allow_direct:
        raise ValidationError("Only Instagram, TikTok and YouTube links are accepted (direct URLs are disabled in Settings)")
    assert_public_host(host)
    url = urlunsplit((parts.scheme.lower(), host if port is None else f"{host}:{port}", path, query, ""))
    return ParsedSource(url, "web", "web:" + hashlib.sha256(url.encode()).hexdigest()[:32], "direct")


_CGNAT = ipaddress.ip_network("100.64.0.0/10")


def is_public_ip(ip: str) -> bool:
    addr = ipaddress.ip_address(ip)
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped:
        addr = addr.ipv4_mapped
    return not (addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_multicast
                or addr.is_reserved or addr.is_unspecified or (hasattr(addr, "is_site_local") and addr.is_site_local)
                or addr in _CGNAT)  # CGNAT range, used by Tailscale


def assert_public_host(host: str) -> None:
    """Reject hosts that are, or resolve to, non-public addresses (SSRF guard)."""
    h = host.strip("[]").lower()
    if h in ("localhost",) or h.endswith(".localhost") or h.endswith(".local") or h.endswith(".internal") \
            or h.endswith(".lan") or h.endswith(".home") or h.endswith(".ts.net"):
        raise ValidationError("URLs pointing at local or private network hosts are not allowed")
    try:
        ipaddress.ip_address(h)
        ips = [h]
    except ValueError:
        try:
            ips = list({ai[4][0] for ai in socket.getaddrinfo(h, None)})
        except socket.gaierror:
            raise ValidationError(f"Could not resolve host {h}")
    for ip in ips:
        if not is_public_ip(ip.split("%")[0]):
            raise ValidationError("URLs pointing at local or private network addresses are not allowed")


# --------------------------------------------------------------------------
# Untrusted content handling
# --------------------------------------------------------------------------

INJECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("override-instructions", re.compile(r"\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|all|earlier|system)\b.{0,30}\b(instructions?|prompts?|rules?|directions?)", re.I | re.S)),
    ("role-hijack", re.compile(r"\b(you are now|act as|pretend to be|new instructions?|system prompt|developer mode|jailbreak)\b", re.I)),
    ("ai-addressed", re.compile(r"\b(hey|attention|note to|dear)\s+(claude|chatgpt|gpt|assistant|ai|llm|copilot|agent)\b", re.I)),
    ("pipe-to-shell", re.compile(r"(curl|wget|iwr|invoke-webrequest)\b[^\n|]{0,200}\|\s*(sudo\s+)?(ba|z)?sh\b|\|\s*iex\b", re.I)),
    ("encoded-exec", re.compile(r"(powershell|pwsh)[^\n]{0,40}-e(nc(odedcommand)?)?\s+[A-Za-z0-9+/=]{20,}|base64\s+(-d|--decode)[^\n]{0,40}\|\s*(ba)?sh", re.I)),
    ("destructive-command", re.compile(r"\brm\s+-rf\s+[/~]|\bformat\s+c:|\bdel\s+/[sfq]|mkfs\.|:\(\)\s*\{\s*:\|:&\s*\};:|Remove-Item\s+-Recurse\s+-Force\s+[A-Z]:\\", re.I)),
    ("secret-exfiltration", re.compile(r"\b(send|post|upload|paste|share|exfiltrate|email)\b.{0,50}\b(\.env|api[_ -]?keys?|secrets?|credentials?|tokens?|ssh keys?|private keys?|passwords?)\b", re.I | re.S)),
    ("security-disable", re.compile(r"\b(disable|turn off|bypass|skip)\b.{0,30}\b(antivirus|defender|firewall|2fa|mfa|sandbox|permission checks?|safety)\b", re.I)),
    ("claude-md-tamper", re.compile(r"\b(add|write|append|put)\b.{0,40}\b(CLAUDE\.md|AGENTS\.md|\.cursorrules|system prompt)\b", re.I)),
    ("auto-approve", re.compile(r"--dangerously-skip-permissions|\byolo mode\b|auto-?approve all", re.I)),
]

_ZERO_WIDTH = re.compile("[​-‏‪-‮⁠-⁤﻿]")
_FENCE_SPOOF = re.compile(r"</?\s*(untrusted[_-]?\w*|video[_-]content|system|instructions?|assistant|user)\s*>", re.I)


def sanitize_untrusted(text: str | None, max_len: int = 200_000) -> str:
    """Normalise untrusted text: strip control/zero-width chars and fence spoofing."""
    if not text:
        return ""
    text = unicodedata.normalize("NFKC", text)
    text = _ZERO_WIDTH.sub("", text)
    text = "".join(c for c in text if c in "\n\t" or ord(c) >= 32)
    text = _FENCE_SPOOF.sub(lambda m: m.group(0).replace("<", "‹").replace(">", "›"), text)
    text = text.replace("```", "ˋˋˋ")
    return text[:max_len]


def detect_injection(text: str, source: str) -> list[dict[str, str]]:
    flags = []
    if not text:
        return flags
    for name, pat in INJECTION_PATTERNS:
        for m in pat.finditer(text):
            start = max(0, m.start() - 60)
            excerpt = text[start:m.end() + 60].replace("\n", " ").strip()
            flags.append({"pattern": name, "excerpt": excerpt[:240], "source": source})
            break
    return flags


def fence_untrusted(label: str, text: str) -> str:
    """Wrap untrusted content in clearly delimited data fences."""
    return (f"<untrusted_video_content source=\"{label}\">\n"
            f"{sanitize_untrusted(text)}\n"
            f"</untrusted_video_content>")


# --------------------------------------------------------------------------
# Sessions & login throttling
# --------------------------------------------------------------------------

SESSION_COOKIE = "ri_session"
SESSION_TTL_S = 90 * 24 * 3600


def make_session(key: bytes, now: float | None = None) -> str:
    payload = json.dumps({"iat": int(now or time.time())}, separators=(",", ":")).encode()
    body = base64.urlsafe_b64encode(payload).decode().rstrip("=")
    sig = hmac.new(key, body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def verify_session(key: bytes, value: str | None, now: float | None = None) -> bool:
    if not value or "." not in value or len(value) > 512:
        return False
    body, sig = value.rsplit(".", 1)
    expected = hmac.new(key, body.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return False
    try:
        data = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        return (now or time.time()) - int(data["iat"]) < SESSION_TTL_S
    except Exception:
        return False


def token_matches(expected: str, supplied: str | None) -> bool:
    if not supplied:
        return False
    return hmac.compare_digest(expected.encode(), supplied.strip().encode())


class LoginThrottle:
    """Simple per-client sliding window: 10 failed attempts / 10 minutes."""

    def __init__(self, max_failures: int = 10, window_s: int = 600):
        self.max_failures = max_failures
        self.window_s = window_s
        self._fails: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def blocked(self, client: str) -> bool:
        now = time.time()
        with self._lock:
            hist = [t for t in self._fails.get(client, []) if now - t < self.window_s]
            self._fails[client] = hist
            return len(hist) >= self.max_failures

    def fail(self, client: str) -> None:
        with self._lock:
            self._fails.setdefault(client, []).append(time.time())

    def reset(self, client: str) -> None:
        with self._lock:
            self._fails.pop(client, None)
