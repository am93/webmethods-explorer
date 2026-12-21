"""Change lines inside a node comment, plus free-form ticket numbers.

The team writes ``YYYY-MM-DD: username: TICKET-123: description`` lines into ``node_comment``. This is the
team's own convention, not a webMethods format. Not everybody follows it, so the whole comment is also
searched for free-form tickets: exactly three upper-case ASCII letters, a dash and 1 to 6 digits
(``TSK-1234``), as a token of its own (see ``_FREE``). Every quantifier is bounded, so hostile input
stays linear.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date

_LINE = re.compile(
    r"(?<!\d)(\d{4})-(\d{2})-(\d{2})[ \t]*:"  # date, not preceded by a digit
    r"([^:\r\n]{1,64}):"  # username
    r"[ \t]*([A-Za-z][A-Za-z0-9]{0,31}-\d{1,12})[ \t]*:",  # ticket
    re.ASCII,  # \d means 0-9 only, never other Unicode digits
)

# Combining marks belong to the character before them, so ``TSK-12`` + U+0301 is no ticket.
_MARKS = "\\u0300-\\u036f\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe20-\\ufe2f"

# Free-form ticket. Not re.ASCII on purpose: the look-behind rejects any Unicode letter, digit, underscore or
# combining mark before it (``ABCTSK-1``, ``xTSK-1``, ``ÉTSK-1``), the look-ahead any Unicode letter, digit or
# combining mark after it (``TSK-1234567``, ``TSK-12AB``). The ticket itself is ASCII only. Lower case
# (``tsk-1``) is not a ticket here. A ticket inside a URL (``https://jira.example/browse/TSK-1``) counts:
# users paste Jira links.
_FREE = re.compile(r"(?<![\w" + _MARKS + r"])[A-Z]{3}-[0-9]{1,6}(?![^\W_]|[" + _MARKS + r"])")
_ISO_DATE = re.compile(r"(?<![0-9])([0-9]{4})-([0-9]{2})-([0-9]{2})(?![0-9])")

# Look-alikes pasted from Word/Jira. Only for the free-form search; line breaks are never touched.
_NORMALIZE = str.maketrans(
    {c: "-" for c in "\u2010\u2011\u2012\u2013\u2014\u2212"}  # hyphen, nb hyphen, figure/en/em dash, minus
    | {c: " " for c in "\u00a0\u2007\u202f"}  # non-breaking spaces are spaces
    | {c: None for c in "\u200b\u200c\u200d\u2060\ufeff"}  # zero-width characters are dropped
)

# Prefixes of standards, encodings and technical terms that look like tickets (``UTF-8``, ``SHA-256``,
# ``ISO-9001``). Compared case-exactly with free-form matches only: a change line still records ``UTF-8``.
FREE_FORM_STOPLIST: frozenset[str] = frozenset(
    "UTF UCS ISO IEC DIN RFC CVE CWE SHA RSA AES TLS SSL JDK JRE JVM JSR JEP PEP EJB JMS ASN TCP UDP GMT UTC "
    "LPT DDR".split()
)

MAX_FREE_TICKETS = 200  # at most this many free-form tickets per asset (change-line tickets do not count)


@dataclass(frozen=True)
class ChangeInfo:
    last_date: date | None = None
    tickets: list[str] = field(default_factory=list)


def _parse_strict(text: str | None) -> ChangeInfo:
    """Only the ``date: user: TICKET:`` lines (the behaviour before the free-form search)."""
    if not isinstance(text, str) or not text:
        return ChangeInfo()
    last: date | None = None
    tickets: dict[str, None] = {}
    for m in _LINE.finditer(text):
        if not m.group(4).strip():
            continue
        try:
            d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            continue
        if last is None or d > last:
            last = d
        tickets.setdefault(m.group(5).upper())
    return ChangeInfo(last, list(tickets))


def _latest_iso_date(line: str) -> date | None:
    best: date | None = None
    for m in _ISO_DATE.finditer(line):
        try:
            d = date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            continue
        if best is None or d > best:
            best = d
    return best


def parse_change_log(text: str | None) -> ChangeInfo:
    """Tickets: those of the well-formed change lines (in order of appearance), then the free-form ones not
    already listed (in order of appearance, at most ``MAX_FREE_TICKETS`` of them; prefixes in
    ``FREE_FORM_STOPLIST`` are skipped).

    ``last_date``: the latest date of the well-formed lines. Only when there is none, the latest valid ISO
    date (``YYYY-MM-DD``) written on a line that carries a (not stop-listed) free-form ticket.
    """
    strict = _parse_strict(text)
    if not isinstance(text, str) or not text:
        return strict
    tickets = dict.fromkeys(strict.tickets)
    free = 0
    last = strict.last_date
    want_date = last is None
    for line in unicodedata.normalize("NFC", text.translate(_NORMALIZE)).splitlines():
        if free >= MAX_FREE_TICKETS and not want_date:
            break
        found = False
        for m in _FREE.finditer(line):
            t = m.group(0)
            if t[:3] in FREE_FORM_STOPLIST:
                continue
            found = True
            if free >= MAX_FREE_TICKETS:
                break
            if t not in tickets:
                tickets[t] = None
                free += 1
        if found and want_date:
            d = _latest_iso_date(line)
            if d is not None and (last is None or d > last):
                last = d
    return ChangeInfo(last, list(tickets))
