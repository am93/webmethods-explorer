"""Tiny in-process TTL cache for cheap, read-mostly source lookups (e.g. asset-type lists).

Scan results themselves are never cached here - the database is the cache. Entries are
dropped with :meth:`invalidate_instance` when a scan of that instance finishes.
"""
from __future__ import annotations

import threading
import time
from collections.abc import Awaitable, Callable
from typing import Any


class TTLCache:
    def __init__(self, ttl_s: float = 300.0, clock: Callable[[], float] = time.monotonic):
        self.ttl_s = ttl_s
        self._clock = clock
        self._data: dict[tuple[str, str], tuple[float, Any]] = {}
        self._lock = threading.Lock()

    def get(self, instance_id: str, key: str) -> Any | None:
        with self._lock:
            hit = self._data.get((instance_id, key))
            if hit is None:
                return None
            if self._clock() - hit[0] > self.ttl_s:
                del self._data[(instance_id, key)]
                return None
            return hit[1]

    def set(self, instance_id: str, key: str, value: Any) -> None:
        with self._lock:
            self._data[(instance_id, key)] = (self._clock(), value)

    async def get_or_load(
        self, instance_id: str, key: str, loader: Callable[[], Awaitable[Any]]
    ) -> Any:
        hit = self.get(instance_id, key)
        if hit is not None:
            return hit
        value = await loader()
        self.set(instance_id, key, value)
        return value

    def invalidate_instance(self, instance_id: str) -> None:
        with self._lock:
            for k in [k for k in self._data if k[0] == instance_id]:
                del self._data[k]
