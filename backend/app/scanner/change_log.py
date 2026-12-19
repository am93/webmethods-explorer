"""Change lines inside a node comment.

The team writes ``YYYY-MM-DD: username: TICKET-123: description`` lines into ``node_comment``. This is the
team's own convention, not a webMethods format. Every quantifier is bounded, so hostile input stays linear.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date

_LINE = re.compile(
    r"(?<!\d)(\d{4})-(\d{2})-(\d{2})[ \t]*:"  # date, not preceded by a digit
    r"([^:\r\n]{1,64}):"  # username
    r"[ \t]*([A-Za-z][A-Za-z0-9]{0,31}-\d{1,12})[ \t]*:",  # ticket
    re.ASCII,  # \d means 0-9 only, never other Unicode digits
)


@dataclass(frozen=True)
class ChangeInfo:
    last_date: date | None = None
    tickets: list[str] = field(default_factory=list)


def parse_change_log(text: str | None) -> ChangeInfo:
    if not text:
        return ChangeInfo()
    last: date | None = None
    tickets: list[str] = []
    for m in _LINE.finditer(text):
        if not m.group(4).strip():
            continue
        try:
            d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            continue
        if last is None or d > last:
            last = d
        t = m.group(5).upper()
        if t not in tickets:
            tickets.append(t)
    return ChangeInfo(last, tickets)
