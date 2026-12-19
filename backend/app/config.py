"""Runtime settings (env-overridable, prefix WM_EXPLORER_)."""
from __future__ import annotations

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="WM_EXPLORER_", extra="ignore")

    host: str = "127.0.0.1"
    port: int = 8000
    open_browser: bool = True
    log_level: str = "INFO"
    # Exposing the (login-less) API beyond this computer must be asked for explicitly; extra Host names
    # (comma separated) are then accepted by the Host check.
    allow_remote: bool = False
    allowed_hosts: str = ""


def get_settings() -> Settings:
    return Settings()
