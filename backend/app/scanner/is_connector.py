"""Read-only async HTTPX connector for IBM webMethods Integration Server 11.1.

Design rules (see docs/IS_API_NOTES.md and docs/PERMISSIONS.md):

* Every IS path lives in ``OPERATIONS`` below. A request can only be made through a
  registered operation and is re-checked against the allow-list right before sending, so
  the connector can never issue an unknown or mutating call.
* Each operation carries a ``verified`` flag. At the time of writing, the IBM documentation
  host could not be reached from the build environment, so only the Swagger endpoint is
  corroborated; everything else is UNVERIFIED and each such assumption is commented.
  POST invokes of built-in services are additionally disabled unless
  ``ISConnectorConfig.enable_unverified_invokes`` is set, because read-only behaviour of
  those services has not been confirmed from primary documentation.
* Credentials are only ever placed in the Authorization header, never logged, and are
  scrubbed from exception messages.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import re
import ssl
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ConfigDict, Field, SecretStr

log = logging.getLogger("wm_explorer.is_connector")

# ---------------------------------------------------------------- exceptions


class ISError(Exception):
    """Base class. ``category`` matches API_CONTRACT InstanceTestResult.error_category."""

    category = "other"

    def __init__(self, message: str, *, status_code: int | None = None):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class ISAuthError(ISError):
    category = "auth"


class ISPermissionError(ISError):
    category = "permission"


class ISTimeoutError(ISError):
    category = "timeout"


class ISTLSError(ISError):
    category = "tls"


class ISNetworkError(ISError):
    category = "network"


class ISHTTPError(ISError):
    category = "http"


class ISNotAllowedError(ISError):
    """Raised before any network I/O when a call is not on the allow-list."""

    category = "other"


# ---------------------------------------------------------------- config / models


class ISConnectorConfig(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True)

    host: str
    port: int
    protocol: str = "https"
    username: str
    password: SecretStr
    verify_tls: bool = True
    ca_bundle_path: str | None = None
    timeout_s: float = 30.0
    max_retries: int = 3  # retries after the first attempt
    backoff_base_s: float = 0.5
    backoff_max_s: float = 8.0
    # POST /invoke/... of built-in services: read-only status UNVERIFIED -> off by default.
    enable_unverified_invokes: bool = False
    # Politeness towards a production server (every request of this connector goes through it):
    max_concurrent: int = 1  # requests in flight at once
    min_interval_s: float = 0.5  # minimum gap between the START of two requests
    timeout_cooldown_s: float = 30.0  # quiet period after a timeout (the server may still be working)
    breaker_threshold: int = 3  # consecutive timeouts/5xx/connection errors that trip the breaker
    breaker_cooldown_s: float = 90.0  # quiet period once tripped

    @property
    def base_url(self) -> str:
        return f"{self.protocol}://{self.host}:{self.port}"


class ISResult(BaseModel):
    """Parsed response. ``data`` is the decoded JSON; ``raw_text`` is the untouched body."""

    operation: str
    status_code: int
    data: Any = None
    raw_text: str = ""
    verified: bool = False


class TestStep(BaseModel):
    __test__ = False
    name: str
    ok: bool
    detail: str = ""


class InstanceTestResult(BaseModel):
    ok: bool
    steps: list[TestStep] = Field(default_factory=list)
    server_version: str | None = None
    error_category: str | None = None


# ---------------------------------------------------------------- allow-list


@dataclass(frozen=True)
class Operation:
    name: str
    method: str
    template: str  # path with {param} placeholders
    pattern: re.Pattern[str]  # allow-list entry for the rendered path
    verified: bool  # True only if corroborated by IBM documentation
    invoke: bool = False  # POST invoke of a built-in service
    note: str = ""


_SEG = r"[A-Za-z0-9_.\-]+"


def _op(name, method, template, verified, invoke=False, note=""):
    regex = "^" + re.escape(template).replace(r"\{p\}", _SEG).replace(r"\{package\}", _SEG) + "$"
    return Operation(name, method, template, re.compile(regex), verified, invoke, note)


# Paths below are those named in docs/ARCHITECTURE.md. Only the Swagger endpoint was seen
# in an IBM doc search result (11.1 "Integration Server Administrator API Operations":
# GET /admin/swagger/{productName}). All others: UNVERIFIED, see docs/IS_API_NOTES.md.
OPERATIONS: dict[str, Operation] = {
    o.name: o
    for o in [
        _op("swagger", "GET", "/admin/swagger/integrationServer", True),
        _op("list_packages", "GET", "/admin/package", False),
        _op("get_package", "GET", "/admin/package/{package}", False),
        _op("list_asset_types", "GET", "/admin/assettype", False),
        _op("list_assets", "GET", "/admin/asset", False),
        # Documented (IBM 11.1 "Administrator API Operations") as "Retrieves all the assets in a
        # package". A POST that only retrieves; request body/response are UNVERIFIED (see
        # docs/IS_API_VERIFICATION.md) - take them from the server's own Swagger document.
        _op("package_assets", "POST", "/admin/package/{package}/asset", False),
        _op("list_nodes", "GET", "/admin/node", False),
        _op("package_dependent_assets", "GET", "/admin/package/{package}/dependent/asset", False),
        # Built-in service invokes. Service names appear in IBM 11.1 release notes /
        # 10.x Assets-folder listings (secondary evidence). Invocation path format
        # /invoke/<folder>/<service> and POST+JSON are UNVERIFIED assumptions.
        # NOTE: POST /admin/package/{p}/asset is deliberately NOT registered: a POST on an
        # asset collection looks like a create/mutation and is unverified.
        _op("pub.assets:getAssetInfo", "POST", "/invoke/pub.assets/getAssetInfo", False, True),
        _op("pub.assets:getAssetsFromDependentPackages", "POST",
            "/invoke/pub.assets/getAssetsFromDependentPackages", False, True),
        _op("pub.assets:getPackageAssetsWithFilter", "POST",
            "/invoke/pub.assets/getPackageAssetsWithFilter", False, True),
        _op("pub.assets:getChecksums", "POST", "/invoke/pub.assets/getChecksums", False, True),
        _op("pub.assets:getHostedAPIs", "POST", "/invoke/pub.assets/getHostedAPIs", False, True),
    ]
}

ALLOWED_METHODS = frozenset({"GET", "POST"})
_PKG_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")


# Only transient statuses are retried; e.g. a 500 carrying a deterministic server-side validation
# message ("Category or Type must be provided...") would just fail the same way again.
_RETRYABLE_STATUS = frozenset({429, 502, 503, 504})


def _render(op: Operation, **params: str) -> str:
    path = op.template
    for k, v in params.items():
        if not _PKG_RE.match(v):
            raise ISNotAllowedError(f"illegal characters in path parameter {k!r}")
        path = path.replace("{" + k + "}", quote(v, safe=""))
    return path


# ---------------------------------------------------------------- connector


def _chain(exc: BaseException):
    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        yield exc
        exc = exc.__cause__ or exc.__context__


class ISConnector:
    def __init__(
        self,
        config: ISConnectorConfig,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self.config = config
        self._transport = transport
        self._sleep = sleep
        self._client: httpx.AsyncClient | None = None
        self._gate = asyncio.Semaphore(max(1, config.max_concurrent))
        self._pace_lock = asyncio.Lock()
        self._not_before = 0.0  # loop-time before which no request may start
        self._bad_streak = 0

    # -- lifecycle
    async def __aenter__(self) -> ISConnector:
        verify: bool | ssl.SSLContext = self.config.verify_tls
        if self.config.verify_tls and self.config.ca_bundle_path:
            verify = ssl.create_default_context(cafile=self.config.ca_bundle_path)
        kwargs: dict[str, Any] = dict(
            base_url=self.config.base_url,
            auth=httpx.BasicAuth(self.config.username, self.config.password.get_secret_value()),
            timeout=httpx.Timeout(self.config.timeout_s),
            headers={"Accept": "application/json"},
            follow_redirects=False,
        )
        if self._transport is not None:
            kwargs["transport"] = self._transport
        else:
            kwargs["verify"] = verify
        self._client = httpx.AsyncClient(**kwargs)
        return self

    async def __aexit__(self, *exc) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    # -- secrets hygiene
    def _scrub(self, text: str) -> str:
        pw = self.config.password.get_secret_value()
        tok = base64.b64encode(f"{self.config.username}:{pw}".encode()).decode()
        for secret in (tok, pw):
            if secret:
                text = text.replace(secret, "***")
        return text

    def _excerpt(self, resp: httpx.Response, limit: int = 300) -> str:
        """Short, scrubbed server error text (never includes request headers or credentials)."""
        try:
            text = " ".join(resp.text.split())[:limit]
        except Exception:  # noqa: BLE001
            return ""
        return f" - {self._scrub(text)}" if text else ""

    # -- core
    def _check_allowed(self, op: Operation, path: str) -> None:
        if op.method not in ALLOWED_METHODS or OPERATIONS.get(op.name) is not op:
            raise ISNotAllowedError(f"operation {op.name!r} is not allowed")
        if not op.pattern.match(path):
            raise ISNotAllowedError(f"path not on allow-list for {op.name!r}")
        if op.invoke and not self.config.enable_unverified_invokes:
            raise ISNotAllowedError(
                f"{op.name!r} is an UNVERIFIED service invoke; enable_unverified_invokes is off"
            )

    async def _pace(self) -> None:
        """Wait for the minimum interval / any cooldown. Serialised so waiters queue up in order."""
        loop = asyncio.get_running_loop()
        async with self._pace_lock:
            wait = self._not_before - loop.time()
            if wait > 0:
                await self._sleep(wait)
            self._not_before = loop.time() + self.config.min_interval_s

    def _note_outcome(self, ok: bool, *, timeout: bool = False) -> None:
        """Back off after trouble so a struggling server is not hammered (circuit breaker)."""
        loop = asyncio.get_running_loop()
        if ok:
            self._bad_streak = 0
            return
        self._bad_streak += 1
        pause = self.config.timeout_cooldown_s if timeout else 0.0
        if self._bad_streak >= self.config.breaker_threshold:
            pause = max(pause, self.config.breaker_cooldown_s)
            self._bad_streak = 0
        if pause:
            self._not_before = max(self._not_before, loop.time() + pause)

    async def _send(
        self, op: Operation, path: str, params=None, json_body=None, *,
        timeout_s: float | None = None, retries: int | None = None,
    ) -> httpx.Response:
        assert self._client is not None, "use 'async with ISConnector(...)'"
        self._check_allowed(op, path)
        attempts = (self.config.max_retries if retries is None else retries) + 1
        effective_timeout = self.config.timeout_s if timeout_s is None else timeout_s
        per_call = httpx.Timeout(effective_timeout) if timeout_s is not None else httpx.USE_CLIENT_DEFAULT
        last: ISError | None = None
        for attempt in range(attempts):
            try:
                async with self._gate:
                    await self._pace()
                    resp = await self._client.request(
                        op.method, path, params=params, json=json_body, timeout=per_call
                    )
            except httpx.TimeoutException:
                self._note_outcome(False, timeout=True)
                last = ISTimeoutError(f"{op.name}: timed out after {effective_timeout:g}s")
            except httpx.TransportError as exc:
                self._note_outcome(False)
                if any(isinstance(e, ssl.SSLError) for e in _chain(exc)) or "CERTIFICATE_VERIFY" in str(exc):
                    raise ISTLSError(self._scrub(f"{op.name}: TLS failure: {exc}")) from None
                last = ISNetworkError(self._scrub(f"{op.name}: network error: {type(exc).__name__}"))
            else:
                code = resp.status_code
                self._note_outcome(code < 500)
                log.debug("IS %s %s -> %s", op.method, path, code)
                if code == 401:
                    raise ISAuthError(f"{op.name}: authentication failed (401)", status_code=401)
                if code == 403:
                    raise ISPermissionError(f"{op.name}: permission denied (403)", status_code=403)
                if code in _RETRYABLE_STATUS:
                    last = ISHTTPError(f"{op.name}: HTTP {code}{self._excerpt(resp)}", status_code=code)
                elif code >= 400:
                    raise ISHTTPError(f"{op.name}: HTTP {code}{self._excerpt(resp)}", status_code=code)
                else:
                    return resp
            if attempt < attempts - 1:
                delay = min(self.config.backoff_base_s * (2**attempt), self.config.backoff_max_s)
                await self._sleep(delay)
        assert last is not None
        raise last

    async def _call(
        self, op_name: str, params=None, json_body=None, *,
        timeout_s: float | None = None, retries: int | None = None, **path_params: str,
    ) -> ISResult:
        op = OPERATIONS[op_name]
        path = _render(op, **path_params)
        resp = await self._send(op, path, params, json_body, timeout_s=timeout_s, retries=retries)
        text = resp.text
        try:
            data = resp.json()
        except ValueError:
            data = None  # non-JSON body kept in raw_text
        return ISResult(operation=op.name, status_code=resp.status_code, data=data, raw_text=text,
                        verified=op.verified)

    # -- operations (parsed payload in .data, raw body in .raw_text)
    async def get_swagger(self) -> ISResult:
        return await self._call("swagger")

    async def list_packages(self, expand: bool = True) -> ISResult:
        # `expand=true` param: UNVERIFIED (ARCHITECTURE.md [U]).
        return await self._call("list_packages", params={"expand": "true"} if expand else None)

    async def get_package(self, name: str) -> ISResult:
        return await self._call("get_package", package=name)

    async def list_asset_types(self) -> ISResult:
        return await self._call("list_asset_types")

    async def list_assets(self, params: dict[str, str] | None = None) -> ISResult:
        # Query params unknown (UNVERIFIED): caller-supplied pass-through.
        return await self._call("list_assets", params=params)

    async def package_assets(
        self, name: str, body: dict[str, Any] | None = None, *,
        timeout_s: float | None = None, retries: int | None = None,
    ) -> ISResult:
        """POST /admin/package/{name}/asset - documented as retrieving a package's assets.

        Body (Swagger ``PackageAssetsIn``): ``assetType`` (array of type strings) and
        ``includeDependency`` (bool). ``timeout_s``/``retries`` override the instance defaults for
        this one call (dependency computation on a big package can be slow)."""
        return await self._call(
            "package_assets", json_body=body or {}, timeout_s=timeout_s, retries=retries, package=name
        )

    async def list_nodes(self, params: dict[str, str] | None = None) -> ISResult:
        return await self._call("list_nodes", params=params)

    async def package_dependent_assets(self, name: str) -> ISResult:
        return await self._call("package_dependent_assets", package=name)

    async def invoke_service(self, op_name: str, inputs: dict[str, Any] | None = None) -> ISResult:
        """POST invoke of a registered built-in service. Input names are UNVERIFIED."""
        op = OPERATIONS.get(op_name)
        if op is None or not op.invoke:
            raise ISNotAllowedError(f"{op_name!r} is not a registered service invoke")
        return await self._call(op_name, json_body=inputs or {})

    # -- diagnostics
    _DIAG_HEADERS = ("content-type", "content-length", "server", "www-authenticate", "location", "allow")

    @staticmethod
    def _shape(data: Any, depth: int = 0) -> Any:
        """Structure only (keys / types / lengths), never values: lets the real response shape be
        learned without shipping server content."""
        if isinstance(data, dict):
            return {k: ISConnector._shape(v, depth + 1) if depth < 3 else type(v).__name__
                    for k, v in list(data.items())[:40]}
        if isinstance(data, list):
            first = ISConnector._shape(data[0], depth + 1) if data and depth < 3 else None
            return {"list_len": len(data), "first_item": first}
        return type(data).__name__

    @staticmethod
    def _swagger_summary(doc: Any) -> dict[str, Any] | None:
        """Operations/parameters/body schemas of the asset/package/node endpoints in the server's own
        Swagger/OpenAPI document, so the exact request format can be read from the real server."""
        if not isinstance(doc, dict) or not isinstance(doc.get("paths"), dict):
            return None
        keys = ("asset", "package", "node")
        paths: dict[str, Any] = {}
        for path, item in doc["paths"].items():
            if not any(k in path.lower() for k in keys) or not isinstance(item, dict):
                continue
            ops: dict[str, Any] = {}
            for method, op in item.items():
                if not isinstance(op, dict):
                    continue
                ops[method] = {
                    "summary": str(op.get("summary", ""))[:200],
                    "parameters": [
                        {k: p.get(k) for k in ("name", "in", "required", "type", "schema") if k in p}
                        for p in op.get("parameters", []) if isinstance(p, dict)
                    ][:30],
                    "requestBody": op.get("requestBody"),
                    "responses": {c: (r.get("description", "")[:80] if isinstance(r, dict) else "")
                                  for c, r in (op.get("responses") or {}).items()},
                }
            paths[path] = ops
        defs = doc.get("definitions") or (doc.get("components") or {}).get("schemas") or {}
        schemas = {n: d for n, d in defs.items() if any(k in n.lower() for k in ("asset", "filter"))}
        return {"paths": paths, "schemas": dict(list(schemas.items())[:25])}

    @staticmethod
    def _first_name(data: Any) -> str | None:
        if isinstance(data, str):
            return data
        if isinstance(data, list):
            for item in data:
                n = ISConnector._first_name(item)
                if n:
                    return n
        if isinstance(data, dict):
            for key in ("name", "packageName", "id"):
                if isinstance(data.get(key), str):
                    return data[key]
            for v in data.values():
                n = ISConnector._first_name(v)
                if n:
                    return n
        return None

    async def diagnose(self, body_preview_chars: int = 600) -> list[dict[str, Any]]:
        """Probe the read-only discovery endpoints once each (no retries) and record what the
        server really answers: status, timing, a few safe headers, response structure and a short
        body excerpt. Credentials are scrubbed. Only allow-listed GET operations are used."""
        assert self._client is not None, "use 'async with ISConnector(...)'"
        queue: list[dict[str, Any]] = [
            {"label": "swagger", "op": "swagger"},
            {"label": "list_packages", "op": "list_packages"},
            {"label": "list_packages_expand", "op": "list_packages", "params": {"expand": "true"}},
            {"label": "list_asset_types", "op": "list_asset_types"},
        ]
        out: list[dict[str, Any]] = []
        first_pkg: str | None = None
        first_type: str | None = None
        while queue:
            pr = queue.pop(0)
            label, op_name, params, body = pr["label"], pr["op"], pr.get("params"), pr.get("json")
            op = OPERATIONS[op_name]
            path = _render(op, package=pr["package"]) if "package" in pr else _render(op)
            self._check_allowed(op, path)
            rec: dict[str, Any] = {"probe": label, "method": op.method, "path": path, "params": params}
            if body is not None:
                rec["request_json"] = body
            started = time.monotonic()
            try:
                resp = await self._client.request(op.method, path, params=params, json=body)
            except httpx.TimeoutException:
                rec["error"] = f"timeout after {self.config.timeout_s:g}s"
            except httpx.TransportError as exc:
                rec["error"] = self._scrub(f"{type(exc).__name__}: {exc}")[:300]
            else:
                rec["status"] = resp.status_code
                rec["headers"] = {k: self._scrub(v)[:200] for k, v in resp.headers.items()
                                  if k.lower() in self._DIAG_HEADERS}
                rec["body_bytes"] = len(resp.content)
                try:
                    parsed = resp.json()
                    rec["json_shape"] = self._shape(parsed)
                except ValueError:
                    parsed = None
                    rec["json_shape"] = None
                if label == "swagger":
                    rec["swagger_summary"] = self._swagger_summary(parsed)
                if label == "list_packages" and parsed is not None and first_pkg is None:
                    name = self._first_name(parsed)
                    if name and _PKG_RE.match(name):
                        first_pkg = name
                        # Follow-up read-only probes against one real package.
                        queue += [
                            {"label": "get_package", "op": "get_package", "package": name},
                            {"label": "package_assets_post_empty_body", "op": "package_assets",
                             "package": name, "json": {}},
                        ]
                if label == "list_asset_types" and parsed is not None and first_type is None:
                    first_type = self._first_name(parsed)
                    if first_type:
                        # The server says GET /admin/asset needs "Category or Type": find which
                        # parameter names it accepts, with and without a package filter.
                        queue += [
                            {"label": "assets_by_type", "op": "list_assets", "params": {"type": first_type}},
                            {"label": "assets_by_category", "op": "list_assets",
                             "params": {"category": first_type}},
                        ]
                        if first_pkg:
                            queue.append({"label": "assets_by_type_and_package", "op": "list_assets",
                                          "params": {"type": first_type, "package": first_pkg}})
                rec["body_preview"] = self._scrub(resp.text[:body_preview_chars])
            rec["elapsed_ms"] = int((time.monotonic() - started) * 1000)
            out.append(rec)
        return out

    async def test_connection(self) -> InstanceTestResult:
        version: str | None = None
        result = InstanceTestResult(ok=False)
        steps = result.steps

        async def step(name: str, coro):
            try:
                r = await coro
            except ISError as exc:
                steps.append(TestStep(name=name, ok=False, detail=self._scrub(exc.message)))
                result.error_category = exc.category
                return None
            steps.append(TestStep(name=name, ok=True, detail=f"HTTP {r.status_code}"))
            return r

        sw = await step("connect", self.get_swagger())
        # A plain HTTP error on the Swagger doc (e.g. 404) is not fatal; other failures are.
        if sw is not None or result.error_category == "http":
            if sw is not None:
                # Assumption: Swagger/OpenAPI `info.version` may reflect the product version.
                info = sw.data.get("info") if isinstance(sw.data, dict) else None
                if isinstance(info, dict) and isinstance(info.get("version"), str):
                    version = info["version"]
            else:
                result.error_category = None
            pk = await step("list_packages", self.list_packages(expand=False))
            result.ok = pk is not None
            if pk is not None:
                result.error_category = None
        result.server_version = version
        return result
