"""scan_config helpers shared by the API validation and the scan engine."""
from __future__ import annotations

from typing import Any

DEFAULT_CONCURRENCY = 4
MIN_CONCURRENCY = 1
MAX_CONCURRENCY = 16


def is_valid_concurrency(v: Any) -> bool:
    """A real integer in range (``bool`` is an ``int`` subclass but is not a number of packages)."""
    return isinstance(v, int) and not isinstance(v, bool) and MIN_CONCURRENCY <= v <= MAX_CONCURRENCY


def parse_concurrency(v: Any) -> int:
    """Runtime reading of ``scan_config.concurrency``: never raises.

    Old stored configs may hold anything. A missing/invalid value falls back to the default; an
    integer (or integral float / numeric string) outside 1..16 is clamped.
    """
    if v is None or isinstance(v, bool):
        return DEFAULT_CONCURRENCY
    try:
        if isinstance(v, float):
            if v != v or v in (float("inf"), float("-inf")) or v != int(v):
                return DEFAULT_CONCURRENCY
            n = int(v)
        elif isinstance(v, int):
            n = v
        elif isinstance(v, str):
            n = int(v.strip())
        else:
            return DEFAULT_CONCURRENCY
    except (ValueError, OverflowError):
        return DEFAULT_CONCURRENCY
    return max(MIN_CONCURRENCY, min(MAX_CONCURRENCY, n))
