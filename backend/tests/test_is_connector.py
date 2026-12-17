import logging
import ssl

import httpx
import pytest

from app.scanner.is_connector import (
    OPERATIONS,
    ISAuthError,
    ISConnector,
    ISConnectorConfig,
    ISHTTPError,
    ISNetworkError,
    ISNotAllowedError,
    ISPermissionError,
    ISTimeoutError,
    ISTLSError,
)

PW = "s3cr3t-P@ssw0rd"


def make(handler, **kw):
    kw.setdefault("min_interval_s", 0.0)  # pacing/back-off are tested separately below
    kw.setdefault("timeout_cooldown_s", 0.0)
    kw.setdefault("breaker_cooldown_s", 0.0)
    cfg = ISConnectorConfig(host="is.example", port=5555, protocol="http", username="admin",
                            password=PW, **kw)
    sleeps: list[float] = []

    async def fake_sleep(d):
        sleeps.append(d)

    c = ISConnector(cfg, transport=httpx.MockTransport(handler), sleep=fake_sleep)
    c.sleeps = sleeps
    return c


async def test_parsing_preserves_raw_and_sends_basic_auth():
    seen = {}

    def h(req):
        seen["auth"] = req.headers["authorization"]
        seen["url"] = str(req.url)
        return httpx.Response(200, json={"packages": [{"name": "WmPublic"}]})

    async with make(h) as c:
        r = await c.list_packages()
    assert r.data == {"packages": [{"name": "WmPublic"}]}
    assert '"WmPublic"' in r.raw_text
    assert seen["auth"].startswith("Basic ")
    assert seen["url"].endswith("/admin/package?expand=true")


async def test_non_json_body_kept_raw():
    async with make(lambda r: httpx.Response(200, text="<html/>")) as c:
        r = await c.get_swagger()
    assert r.data is None and r.raw_text == "<html/>"


async def test_auth_error_no_retry():
    n = 0

    def h(req):
        nonlocal n
        n += 1
        return httpx.Response(401)

    async with make(h) as c:
        with pytest.raises(ISAuthError):
            await c.list_packages()
    assert n == 1


async def test_permission_error():
    async with make(lambda r: httpx.Response(403)) as c:
        with pytest.raises(ISPermissionError):
            await c.list_packages()


async def test_404_no_retry():
    n = 0

    def h(req):
        nonlocal n
        n += 1
        return httpx.Response(404)

    async with make(h) as c:
        with pytest.raises(ISHTTPError) as ei:
            await c.get_package("Nope")
    assert n == 1 and ei.value.status_code == 404


async def test_5xx_retry_then_success_with_backoff():
    codes = iter([503, 429, 200])

    def h(req):
        return httpx.Response(next(codes), json={})

    async with make(h) as c:
        r = await c.list_asset_types()
        sleeps = c.sleeps
    assert r.status_code == 200
    assert sleeps == [0.5, 1.0]


async def test_5xx_exhausted():
    async with make(lambda r: httpx.Response(503), max_retries=2) as c:
        with pytest.raises(ISHTTPError) as ei:
            await c.list_packages()
        assert len(c.sleeps) == 2
    assert ei.value.status_code == 503


async def test_deterministic_500_is_not_retried():
    async with make(lambda r: httpx.Response(500, text="Category or Type must be provided"), max_retries=3) as c:
        with pytest.raises(ISHTTPError) as ei:
            await c.list_assets({"package": "X"})
        assert c.sleeps == []
    assert "Category or Type must be provided" in str(ei.value)


async def test_timeout_retried_then_raised():
    n = 0

    def h(req):
        nonlocal n
        n += 1
        raise httpx.ReadTimeout("slow", request=req)

    async with make(h, max_retries=1) as c:
        with pytest.raises(ISTimeoutError):
            await c.list_packages()
    assert n == 2


async def test_tls_error_not_retried():
    n = 0

    def h(req):
        nonlocal n
        n += 1
        err = httpx.ConnectError("boom", request=req)
        err.__cause__ = ssl.SSLCertVerificationError("CERTIFICATE_VERIFY_FAILED")
        raise err

    async with make(h) as c:
        with pytest.raises(ISTLSError):
            await c.list_packages()
    assert n == 1


async def test_network_error_retried():
    def h(req):
        raise httpx.ConnectError("refused", request=req)

    async with make(h, max_retries=2) as c:
        with pytest.raises(ISNetworkError):
            await c.list_packages()
        assert len(c.sleeps) == 2


async def test_password_not_in_logs_or_exceptions(caplog):
    caplog.set_level(logging.DEBUG)

    def h(req):
        raise httpx.ConnectError(f"cannot reach with {PW}", request=req)

    async with make(h, max_retries=0) as c:
        with pytest.raises(ISNetworkError) as ei:
            await c.list_packages()
        res = await c.test_connection()
    assert PW not in str(ei.value) and PW not in repr(ei.value)
    assert PW not in caplog.text
    assert PW not in res.model_dump_json()
    assert PW not in repr(c.config)


async def test_allow_list_blocks_unknown_and_unsafe():
    async with make(lambda r: httpx.Response(200, json={})) as c:
        with pytest.raises(ISNotAllowedError):
            await c.get_package("../../admin/user")
        with pytest.raises(ISNotAllowedError):
            await c.invoke_service("nope")
        # unverified invokes are off by default
        with pytest.raises(ISNotAllowedError):
            await c.invoke_service("pub.assets:getChecksums", {})
        # a forged operation not in the registry is rejected before network I/O
        from app.scanner.is_connector import Operation, _op

        bad = _op("evil", "POST", "/admin/package/{package}/asset", False)
        assert "evil" not in OPERATIONS
        with pytest.raises(ISNotAllowedError):
            await c._send(bad, "/admin/package/X/asset")
        forged = Operation("list_packages", "DELETE", "/admin/package", OPERATIONS["list_packages"].pattern, True)
        with pytest.raises(ISNotAllowedError):
            await c._send(forged, "/admin/package")


async def test_all_registered_methods_are_read_only_verbs():
    assert {o.method for o in OPERATIONS.values()} <= {"GET", "POST"}
    # POSTs are either gated service invokes or the one documented retrieval POST
    # ("Retrieves all the assets in a package", IBM 11.1 Administrator API Operations).
    assert all(o.invoke or o.name == "package_assets" for o in OPERATIONS.values() if o.method == "POST")


async def test_invoke_when_enabled():
    seen = {}

    def h(req):
        seen["path"], seen["method"] = req.url.path, req.method
        return httpx.Response(200, json={"ok": 1})

    async with make(h, enable_unverified_invokes=True) as c:
        r = await c.invoke_service("pub.assets:getChecksums", {"packageName": "X"})
    assert seen == {"path": "/invoke/pub.assets/getChecksums", "method": "POST"}
    assert r.verified is False


async def test_connection_ok_steps_and_version():
    def h(req):
        if req.url.path == "/admin/swagger/integrationServer":
            return httpx.Response(200, json={"info": {"version": "11.1.0"}})
        return httpx.Response(200, json=[])

    async with make(h) as c:
        res = await c.test_connection()
    assert res.ok and res.server_version == "11.1.0"
    assert [s.name for s in res.steps] == ["connect", "list_packages"]


async def test_connection_auth_failure_category():
    async with make(lambda r: httpx.Response(401)) as c:
        res = await c.test_connection()
    assert not res.ok and res.error_category == "auth"


async def test_connection_swagger_404_not_fatal():
    def h(req):
        return httpx.Response(404 if "swagger" in req.url.path else 200, json=[])

    async with make(h) as c:
        res = await c.test_connection()
    assert res.ok and res.steps[0].ok is False and res.error_category is None


# ---- politeness: pacing, one request at a time, back-off after trouble ----------------------
async def test_requests_are_serialised_and_paced():
    import asyncio

    inflight = peak = 0

    async def slow(request):  # MockTransport allows async handlers
        nonlocal inflight, peak
        inflight += 1
        peak = max(peak, inflight)
        await asyncio.sleep(0.01)
        inflight -= 1
        return httpx.Response(200, json={"assetTypes": []})

    async with make(slow, min_interval_s=0.2) as c:
        await asyncio.gather(*(c.list_asset_types() for _ in range(5)))
        sleeps = c.sleeps
    assert peak == 1  # default max_concurrent=1 holds even when 5 callers race
    assert len([x for x in sleeps if x > 0]) >= 4  # each later request waited for its slot
    assert all(x <= 0.2 + 1e-6 for x in sleeps)


async def test_timeout_triggers_a_cooldown_before_the_next_request():
    calls = iter([httpx.ReadTimeout("slow"), httpx.Response(200, json={"assetTypes": []})])

    def h(req):
        r = next(calls)
        if isinstance(r, Exception):
            raise r
        return r

    async with make(h, timeout_cooldown_s=30.0, max_retries=1, backoff_base_s=0.0) as c:
        await c.list_asset_types()
        sleeps = c.sleeps
    assert any(25 <= x <= 30 for x in sleeps)


async def test_breaker_pauses_after_consecutive_server_errors():
    def h(req):
        return httpx.Response(502)

    async with make(h, max_retries=4, backoff_base_s=0.0, breaker_threshold=3, breaker_cooldown_s=90.0) as c:
        with pytest.raises(ISHTTPError):
            await c.list_packages()
        sleeps = c.sleeps
    assert any(80 <= x <= 90 for x in sleeps)  # paused for ~90s after the 3rd consecutive failure
