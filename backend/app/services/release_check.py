"""Release check: the per-instance pool of reference tickets.

The pool is the set of tickets that are currently in a release. It is stored server-side (table
``ticket_pool``), one pool per instance, at most ``MAX_POOL`` tickets. Tickets are normalised to upper
case and must look like ``XYZ-1234``.
"""
from __future__ import annotations

import re
from collections.abc import Iterable

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.database import repository as repo
from app.database.models import Asset, AssetTicket, TicketPoolEntry, utcnow

MAX_POOL = 200
CHUNK = 500  # ids per IN (...)
TICKET_RE = re.compile(r"[A-Za-z][A-Za-z0-9]*-[0-9]{1,12}", re.ASCII)


class PoolError(ValueError):
    """Invalid pool input; the message is shown to the user (HTTP 422)."""


def normalize_valid(raw: str) -> str | None:
    """Canonical ticket, or None when the text is not a valid ticket."""
    t = repo.normalize_ticket(raw)
    return t if TICKET_RE.fullmatch(t) and len(t) <= 64 else None


def validate_tickets(raw: Iterable[str]) -> list[str]:
    """Normalised, de-duplicated tickets (input order). Names the first invalid entry."""
    seen: dict[str, None] = {}
    for item in raw:
        t = normalize_valid(item)
        if t is None:
            shown = item.strip()[:40] or "(empty)"
            raise PoolError(
                f"Invalid ticket {shown!r}: expected letters, a dash and digits, e.g. XYZ-1234"
            )
        seen.setdefault(t)
    return list(seen)


def get_pool(s: Session, instance_id: str) -> list[str]:
    """The pool's tickets, sorted."""
    return list(s.scalars(
        select(TicketPoolEntry.ticket).where(TicketPoolEntry.instance_id == instance_id)
        .order_by(TicketPoolEntry.ticket)
    ))


def pool_tickets_with_counts(s: Session, instance_id: str) -> list[dict]:
    """``[{ticket, asset_count, package_count}]`` sorted by ticket; counts cover non-removed assets only."""
    tickets = get_pool(s, instance_id)
    counts: dict[str, tuple[int, int]] = {}
    for i in range(0, len(tickets), CHUNK):
        rows = s.execute(
            select(AssetTicket.ticket, func.count(Asset.id), func.count(func.distinct(Asset.package_name)))
            .join(Asset, Asset.id == AssetTicket.asset_id)
            .where(AssetTicket.instance_id == instance_id, Asset.removed_at.is_(None),
                   AssetTicket.ticket.in_(tickets[i:i + CHUNK]))
            .group_by(AssetTicket.ticket)
        )
        counts.update({t: (a, p) for t, a, p in rows})
    return [{"ticket": t, "asset_count": counts.get(t, (0, 0))[0], "package_count": counts.get(t, (0, 0))[1]}
            for t in tickets]


def _check_cap(n: int) -> None:
    if n > MAX_POOL:
        raise PoolError(f"The pool holds at most {MAX_POOL} tickets (got {n})")


def replace_pool(s: Session, instance_id: str, raw: Iterable[str]) -> list[str]:
    tickets = validate_tickets(raw)
    _check_cap(len(tickets))
    s.execute(delete(TicketPoolEntry).where(TicketPoolEntry.instance_id == instance_id))
    now = utcnow()
    s.add_all(TicketPoolEntry(instance_id=instance_id, ticket=t, added_at=now) for t in tickets)
    s.commit()
    return sorted(tickets)


def add_to_pool(s: Session, instance_id: str, raw: Iterable[str]) -> list[str]:
    new = validate_tickets(raw)
    have = set(get_pool(s, instance_id))
    added = [t for t in new if t not in have]
    _check_cap(len(have) + len(added))
    now = utcnow()
    s.add_all(TicketPoolEntry(instance_id=instance_id, ticket=t, added_at=now) for t in added)
    s.commit()
    return get_pool(s, instance_id)


def remove_from_pool(s: Session, instance_id: str, raw: str) -> None:
    """Idempotent: an absent or malformed ticket is simply not there."""
    t = repo.normalize_ticket(raw)
    s.execute(delete(TicketPoolEntry).where(
        TicketPoolEntry.instance_id == instance_id, TicketPoolEntry.ticket == t))
    s.commit()
