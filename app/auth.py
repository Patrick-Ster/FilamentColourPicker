"""Login met een sessiecookie, alleen verplicht voor toegang van buitenaf.

Wanneer is een request "extern"?
- Er zit een proxy-header in (`Cf-Connecting-Ip`, `Cf-Ray`, `X-Forwarded-For`, `Forwarded`).
  Cloudflare (ook via cloudflared in Home Assistant) zet die altijd; een bezoeker van buitenaf
  kan ze niet weghalen.
- Of het directe IP-adres is geen privé-/loopback-adres.

Direct in het thuisnetwerk via `http://<ip>:8090` heeft geen van beide → geen login.
Bij twijfel (onleesbaar adres) geldt het request als extern.

AUTH_MODE:
- `external` (standaard): login alleen voor externe requests.
- `always`: altijd login.
- `off`: nooit login (ook niet van buitenaf).

Zonder AUTH_USERNAME/AUTH_PASSWORD worden externe requests geweigerd (403), zodat een
tunnel nooit per ongeluk een open app publiceert.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

PROXY_HEADERS = ("cf-connecting-ip", "cf-ray", "x-forwarded-for", "forwarded")
COOKIE_NAME = "fw_session"
MAX_FAILURES = 10
FAILURE_WINDOW = 15 * 60


@dataclass(frozen=True)
class AuthConfig:
    mode: str = "external"
    username: Optional[str] = None
    password: Optional[str] = None
    session_days: int = 30
    secret: bytes = b""

    @property
    def configured(self) -> bool:
        return bool(self.username and self.password)


def load_secret(data_dir: Path) -> bytes:
    """SESSION_SECRET uit env, anders een willekeurige sleutel die in /data bewaard wordt."""
    env = os.environ.get("SESSION_SECRET")
    if env:
        return env.encode()
    path = data_dir / "session_secret"
    if path.exists():
        return path.read_bytes().strip()
    value = secrets.token_hex(32).encode()
    path.write_bytes(value)
    path.chmod(0o600)
    return value


def client_ip(request) -> str:
    cf = request.headers.get("cf-connecting-ip")
    if cf:
        return cf.strip()
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "?"


def is_external(request) -> bool:
    if any(h in request.headers for h in PROXY_HEADERS):
        return True
    host = request.client.host if request.client else ""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return True
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return not (ip.is_private or ip.is_loopback or ip.is_link_local)


def login_required(cfg: AuthConfig, request) -> bool:
    if cfg.mode == "off":
        return False
    if cfg.mode == "always":
        return True
    return is_external(request)


def is_https(request) -> bool:
    if request.url.scheme == "https":
        return True
    if request.headers.get("x-forwarded-proto", "").lower() == "https":
        return True
    return '"scheme":"https"' in request.headers.get("cf-visitor", "").replace(" ", "")


# ---------- sessiecookie ----------
def _key(cfg: AuthConfig) -> bytes:
    # Wachtwoord zit in de sleutel: een nieuw wachtwoord maakt alle oude sessies ongeldig.
    return hmac.new(cfg.secret, (cfg.password or "").encode(), hashlib.sha256).digest()


def make_session(cfg: AuthConfig, remember: bool) -> tuple[str, Optional[int]]:
    max_age = cfg.session_days * 86400 if remember else None
    exp = int(time.time()) + (max_age or 12 * 3600)
    payload = base64.urlsafe_b64encode(json.dumps({"u": cfg.username, "exp": exp}).encode()).decode().rstrip("=")
    sig = hmac.new(_key(cfg), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}", max_age


def read_session(cfg: AuthConfig, token: Optional[str]) -> Optional[str]:
    if not token or "." not in token or not cfg.configured:
        return None
    payload, sig = token.rsplit(".", 1)
    expected = hmac.new(_key(cfg), payload.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (ValueError, json.JSONDecodeError):
        return None
    if data.get("exp", 0) < time.time() or data.get("u") != cfg.username:
        return None
    return data["u"]


def check_credentials(cfg: AuthConfig, username: str, password: str) -> bool:
    if not cfg.configured:
        return False
    ok_user = hmac.compare_digest(username.encode(), cfg.username.encode())
    ok_pw = hmac.compare_digest(password.encode(), cfg.password.encode())
    return ok_user and ok_pw


# ---------- eenvoudige rem op wachtwoord raden ----------
class FailureLimiter:
    def __init__(self, limit: int = MAX_FAILURES, window: int = FAILURE_WINDOW):
        self.limit, self.window = limit, window
        self._fails: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _recent(self, ip: str) -> list[float]:
        now = time.time()
        fails = [t for t in self._fails.get(ip, []) if now - t < self.window]
        self._fails[ip] = fails
        return fails

    def blocked(self, ip: str) -> bool:
        with self._lock:
            return len(self._recent(ip)) >= self.limit

    def fail(self, ip: str) -> None:
        with self._lock:
            self._recent(ip).append(time.time())

    def reset(self, ip: str) -> None:
        with self._lock:
            self._fails.pop(ip, None)


def safe_next(value: Optional[str]) -> str:
    """Alleen lokale paden als doel na inloggen (geen open redirect)."""
    if not value or not value.startswith("/") or value.startswith("//") or "\\" in value:
        return "/"
    return value
