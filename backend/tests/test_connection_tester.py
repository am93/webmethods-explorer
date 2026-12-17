import httpx

from app.api.deps import ConnectionTarget
from app.scanner.is_connector import ISConnector
from app.services.connection_tester import ISConnectionTester

SECRET = "tOp-s3cret"


def make_tester(handler):
    return ISConnectionTester(lambda cfg: ISConnector(cfg, transport=httpx.MockTransport(handler)))


def target(pw=SECRET):
    return ConnectionTarget(host="is.example.com", port=5555, protocol="https",
                            username="admin", verify_tls=True, timeout_s=5, password=pw)


def test_success_with_version():
    def h(req):
        if req.url.path == "/admin/swagger/integrationServer":
            return httpx.Response(200, json={"info": {"version": "11.1.0"}})
        return httpx.Response(200, json=[])

    r = make_tester(h).test(target())
    assert r.ok and r.server_version == "11.1.0" and r.error_category is None
    assert [s.name for s in r.steps] == ["connect", "list_packages"] and all(s.ok for s in r.steps)


def test_auth_failure():
    r = make_tester(lambda req: httpx.Response(401)).test(target())
    assert not r.ok and r.error_category == "auth"


def test_permission_on_packages():
    def h(req):
        return httpx.Response(200, json={}) if "swagger" in req.url.path else httpx.Response(403)

    r = make_tester(h).test(target())
    assert not r.ok and r.error_category == "permission"
    assert r.steps[0].ok and not r.steps[1].ok


def test_timeout_and_network():
    def boom(req):
        raise httpx.ConnectTimeout("t")

    assert make_tester(boom).test(target()).error_category == "timeout"

    def refused(req):
        raise httpx.ConnectError("refused")

    assert make_tester(refused).test(target()).error_category == "network"


def test_missing_password():
    r = make_tester(lambda req: httpx.Response(200)).test(target(pw=None))
    assert not r.ok and r.error_category == "auth"


def test_secret_never_leaks():
    def h(req):
        raise httpx.ConnectError(f"cannot reach with {SECRET}")

    r = make_tester(h).test(target())
    assert SECRET not in r.model_dump_json()


def test_factory_crash_does_not_leak():
    def factory(cfg):
        raise RuntimeError(SECRET)

    r = ISConnectionTester(factory).test(target())
    assert not r.ok and SECRET not in r.model_dump_json()
