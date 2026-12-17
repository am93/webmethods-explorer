"""Scheduled scans: a small asyncio loop driven by the ``scheduled_scan`` setting.

Settings are re-read every tick, so changes apply without a restart. An instance is
due when its most recent scan (of any kind) started at least ``interval_minutes``
ago, or when it has never been scanned. A scan already running for an instance is
never duplicated (the manager's conflict error is swallowed).
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
from datetime import UTC, datetime, timedelta

from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from app.database.models import IntegrationServerInstance, Scan
from app.services.scan_service import ACTIVE_STATUSES, ScanConflictError, get_manager
from app.services.settings_service import ScheduledScan, get_scheduled_scan

log = logging.getLogger("wm_explorer.scheduler")
TICK_SECONDS = 30.0


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def due_instances(sf: sessionmaker[Session], cfg: ScheduledScan, now: datetime) -> list[str]:
    if not cfg.enabled:
        return []
    interval = timedelta(minutes=cfg.interval_minutes)
    with sf() as s:
        last = dict(
            s.execute(
                select(Scan.instance_id, func.max(Scan.started_at)).group_by(Scan.instance_id)
            ).all()
        )
        ids = list(s.scalars(select(IntegrationServerInstance.id)))
        busy = set(s.scalars(select(Scan.instance_id).where(Scan.status.in_(ACTIVE_STATUSES))))
    return [
        i for i in ids
        if i not in busy and (last.get(i) is None or now - _aware(last[i]) >= interval)
    ]


async def run_once(app: FastAPI, now: datetime | None = None) -> list[str]:
    """Start scans for every due instance; returns the instance ids started."""
    sf = app.state.session_factory
    now = now or datetime.now(UTC)

    def read() -> ScheduledScan:
        with sf() as s:
            return get_scheduled_scan(s)

    cfg = await asyncio.to_thread(read)
    started: list[str] = []
    for iid in await asyncio.to_thread(due_instances, sf, cfg, now):
        try:
            await get_manager(app).start(iid, cfg.kind)
            started.append(iid)
        except ScanConflictError:
            continue
        except Exception:  # noqa: BLE001 - one bad instance must not stop the schedule
            log.exception("Scheduled scan could not start for instance %s", iid)
    return started


async def _loop(app: FastAPI, tick: float) -> None:
    while True:
        try:
            await run_once(app)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("Scheduler tick failed")
        await asyncio.sleep(tick)


def start_scheduler(app: FastAPI, tick: float = TICK_SECONDS) -> None:
    app.state.scheduler_task = asyncio.create_task(_loop(app, tick))


async def stop_scheduler(app: FastAPI) -> None:
    task = getattr(app.state, "scheduler_task", None)
    if task is not None:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
