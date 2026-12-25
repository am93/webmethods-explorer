"""Security helpers: value redaction, request guards (Host / CSRF) and response headers.

The app is a single-user tool bound to the loopback interface and has no login. What protects it from a web
page the user happens to have open is (1) the Host check (a DNS-rebinding page is served under its own host
name), (2) a required custom header on every state-changing request (a cross-origin page cannot send one
without a CORS preflight, which this app never answers) and (3) the response headers below.
"""
from __future__ import annotations

import base64
import hashlib
import ipaddress
import re
from pathlib import Path
from typing import Any

from starlette.responses import PlainTextResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# --- redaction of values read from asset files -------------------------------------------------------------
_SECRET_KEY = re.compile(r"pass|pwd|secret|token|credential|api[-_]?key|private[-_]?key|auth", re.IGNORECASE)
# base64 binary adapter blob: searched for names while scanning, never stored
_OPAQUE_KEYS = {"IRTNODE_PROPERTY"}
MAX_STORED_VALUE = 4096
REDACTED = "[redacted]"


def sanitize_node_values(values: dict[str, Any] | None) -> dict[str, Any] | None:
    """What is kept of the top-level values of a node file: no secret-looking values, no opaque blobs, no
    huge texts. Applied when storing (new scans) and when returning data (older databases)."""
    if not isinstance(values, dict):
        return values
    out: dict[str, Any] = {}
    for key, val in values.items():
        k = str(key)
        if k in _OPAQUE_KEYS:
            out[k] = "[binary value not stored]"
        elif _SECRET_KEY.search(k):
            out[k] = REDACTED
        elif isinstance(val, str) and len(val) > MAX_STORED_VALUE:
            out[k] = f"[{len(val)} characters not stored]"
        else:
            out[k] = val
    return out


def sanitize_raw(raw: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("node"), dict):
        return raw
    return {**raw, "node": sanitize_node_values(raw["node"])}


# --- folder paths ------------------------------------------------------------------------------------------
def is_network_path(p: str) -> bool:
    """UNC / device paths (``\\\\host\\share``, ``//host/share``, ``\\\\?\\``): opening one makes Windows
    contact that host and send the user's credentials hash. Local drives only."""
    return p.strip().replace("/", "\\").startswith("\\\\")


# --- request guards ----------------------------------------------------------------------------------------
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
CSRF_HEADER = "x-requested-with"
CSRF_VALUE = "wm-explorer"
_SAFE = frozenset({"GET", "HEAD", "OPTIONS"})


def host_name(value: str) -> str:
    """Host without port, lower case; IPv6 brackets removed."""
    v = value.strip().lower()
    if v.startswith("["):
        return v[1 : v.find("]")] if "]" in v else v
    return v.rsplit(":", 1)[0] if v.count(":") == 1 else v


def is_loopback_client(address: str) -> bool:
    """Is the peer of the connection this computer?"""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return (getattr(ip, "ipv4_mapped", None) or ip).is_loopback


class RequestGuard:
    """Pure ASGI middleware: rejects foreign Host headers, foreign Origins and state-changing requests that
    lack the custom header. Only ``/api`` is guarded for the header; the Host check covers everything."""

    def __init__(self, app: ASGIApp, allowed_hosts: frozenset[str] = LOOPBACK_HOSTS) -> None:
        self.app = app
        self.allowed = {h.lower() for h in allowed_hosts}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        host = headers.get("host", "")
        if host_name(host) not in self.allowed:
            await PlainTextResponse("Invalid Host header", status_code=400)(scope, receive, send)
            return
        origin = headers.get("origin")
        if origin and origin != "null" and host_name(origin.split("://", 1)[-1]) not in self.allowed:
            await PlainTextResponse("Cross-origin request refused", status_code=403)(scope, receive, send)
            return
        if origin == "null":  # sandboxed iframes / file pages
            await PlainTextResponse("Cross-origin request refused", status_code=403)(scope, receive, send)
            return
        if (
            scope["method"] not in _SAFE
            and scope["path"].startswith("/api")
            and headers.get(CSRF_HEADER) != CSRF_VALUE
        ):
            await PlainTextResponse("Missing X-Requested-With header", status_code=403)(scope, receive, send)
            return
        await self.app(scope, receive, send)


def inline_script_hashes(index_html: Path) -> list[str]:
    """CSP hashes of the inline <script> blocks of the built index.html (the theme boot script)."""
    try:
        html = index_html.read_text(encoding="utf-8")
    except OSError:
        return []
    out = []
    for m in re.finditer(r"<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>", html, re.DOTALL | re.IGNORECASE):
        digest = hashlib.sha256(m.group(1).encode("utf-8")).digest()
        out.append("'sha256-" + base64.b64encode(digest).decode() + "'")
    return out


def security_headers(script_hashes: list[str]) -> list[tuple[bytes, bytes]]:
    csp = (
        "default-src 'self'; "
        f"script-src 'self' {' '.join(script_hashes)}; "
        "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; "
        "connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; "
        "form-action 'self'; frame-ancestors 'none'"
    )
    return [
        (b"content-security-policy", csp.encode()),
        (b"x-frame-options", b"DENY"),
        (b"x-content-type-options", b"nosniff"),
        (b"referrer-policy", b"no-referrer"),
        (b"cross-origin-opener-policy", b"same-origin"),
    ]


class SecurityHeaders:
    def __init__(self, app: ASGIApp, headers: list[tuple[bytes, bytes]]) -> None:
        self.app = app
        self.headers = headers

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def wrapped(message):
            if message["type"] == "http.response.start":
                have = {k.lower() for k, _ in message.get("headers", [])}
                message = {**message, "headers": [*message.get("headers", []),
                                                  *[(k, v) for k, v in self.headers if k not in have]]}
            await send(message)

        await self.app(scope, receive, wrapped)
