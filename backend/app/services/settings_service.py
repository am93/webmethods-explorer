"""Whitelisted application settings persisted in ``application_settings``."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.orm import Session

from app.database.models import ApplicationSettings


class ScheduledScan(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    interval_minutes: int = Field(default=1440, ge=5, le=525_600)
    kind: Literal["full", "incremental"] = "incremental"


class SettingsUpdate(BaseModel):
    """Only whitelisted keys; anything else is rejected with 422."""

    model_config = ConfigDict(extra="forbid")

    scheduled_scan: ScheduledScan | None = None


KEY_SCHEDULED_SCAN = "scheduled_scan"


def get_scheduled_scan(s: Session) -> ScheduledScan:
    row = s.get(ApplicationSettings, KEY_SCHEDULED_SCAN)
    if row is None:
        return ScheduledScan()
    try:
        return ScheduledScan.model_validate(row.value)
    except ValidationError:
        return ScheduledScan()  # corrupt/legacy value: fall back to defaults


def update_settings(s: Session, upd: SettingsUpdate) -> None:
    if upd.scheduled_scan is not None:
        value = upd.scheduled_scan.model_dump()
        row = s.get(ApplicationSettings, KEY_SCHEDULED_SCAN)
        if row is None:
            s.add(ApplicationSettings(key=KEY_SCHEDULED_SCAN, value=value))
        else:
            row.value = value
        s.commit()
