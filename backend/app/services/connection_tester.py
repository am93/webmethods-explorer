"""Concrete ConnectionTester built on ISConnector.test_connection()."""
from __future__ import annotations

import asyncio
import concurrent.futures
import logging
from collections.abc import Callable

from pydantic import SecretStr

from app.api.deps import ConnectionTarget, TestResult, TestStep
from app.scanner.is_connector import ISConnector, ISConnectorConfig

log = logging.getLogger("wm_explorer.connection_tester")

ConnectorFactory = Callable[[ISConnectorConfig], ISConnector]


class ISConnectionTester:
    """Sync tester (called from a threadpool endpoint). ``connector_factory`` is injectable
    so tests can supply an ISConnector with an ``httpx.MockTransport``."""

    def __init__(self, connector_factory: ConnectorFactory | None = None) -> None:
        self._factory = connector_factory or ISConnector

    def test(self, target: ConnectionTarget) -> TestResult:
        if not target.password:
            return TestResult(
                ok=False, error_category="auth",
                steps=[TestStep(name="credentials", ok=False,
                                detail="no password available (credential store / env variable)")],
            )
        config = ISConnectorConfig(
            host=target.host, port=target.port, protocol=target.protocol,
            username=target.username, password=SecretStr(target.password),
            verify_tls=target.verify_tls, ca_bundle_path=target.ca_bundle_path,
            timeout_s=float(target.timeout_s), max_retries=0,
        )
        secret = target.password

        async def run():
            async with self._factory(config) as conn:
                return await conn.test_connection()

        try:
            res = _run(run())
        except Exception as exc:  # noqa: BLE001 - never leak details that might hold secrets
            log.warning("connection test crashed: %s", type(exc).__name__)
            return TestResult(
                ok=False, error_category="other",
                steps=[TestStep(name="connector", ok=False, detail=type(exc).__name__)],
            )

        def clean(text: str) -> str:
            return text.replace(secret, "***") if secret else text

        return TestResult(
            ok=res.ok,
            steps=[TestStep(name=s.name, ok=s.ok, detail=clean(s.detail)) for s in res.steps],
            server_version=clean(res.server_version) if res.server_version else None,
            error_category=None if res.ok else (res.error_category or "other"),
        )


def _run(coro):
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    # Called from inside a running loop: use a worker thread with its own loop.
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
        return ex.submit(asyncio.run, coro).result()
