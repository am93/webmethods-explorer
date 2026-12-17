"""Generate packaging/icon.svg, icon.png and icon.ico with the stdlib only.

Placeholder artwork: a dependency graph (three linked nodes). Run:
    python packaging/make_icon.py
"""
from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
BG = (30, 41, 59, 255)
FG = (56, 189, 248, 255)
EDGE = (148, 163, 184, 255)

SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <rect width="256" height="256" rx="48" fill="#1e293b"/>
  <g stroke="#94a3b8" stroke-width="10" stroke-linecap="round">
    <line x1="72" y1="84" x2="184" y2="84"/><line x1="72" y1="84" x2="128" y2="190"/>
    <line x1="184" y1="84" x2="128" y2="190"/>
  </g>
  <g fill="#38bdf8"><circle cx="72" cy="84" r="28"/><circle cx="184" cy="84" r="28"/>
  <circle cx="128" cy="190" r="28"/></g>
</svg>
"""


def render(size: int) -> bytes:
    """RGBA raster (supersampled 3x3) of the SVG geometry."""
    s = size / 256.0
    nodes = [(72, 84), (184, 84), (128, 190)]
    edges = [(0, 1), (0, 2), (1, 2)]

    def dist_seg(px, py, a, b):
        ax, ay = a
        bx, by = b
        dx, dy = bx - ax, by - ay
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

    def inside_round_rect(x, y):
        r = 48
        cx = min(max(x, r), 256 - r)
        cy = min(max(y, r), 256 - r)
        return math.hypot(x - cx, y - cy) <= r

    def sample(x, y):
        if not inside_round_rect(x, y):
            return (0, 0, 0, 0)
        for nx, ny in nodes:
            if math.hypot(x - nx, y - ny) <= 28:
                return FG
        for i, j in edges:
            if dist_seg(x, y, nodes[i], nodes[j]) <= 5:
                return EDGE
        return BG

    rows = []
    n = 3
    for py in range(size):
        row = bytearray()
        for px in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(n):
                for sx in range(n):
                    c = sample((px + (sx + 0.5) / n) / s, (py + (sy + 0.5) / n) / s)
                    a = c[3]
                    acc[0] += c[0] * a
                    acc[1] += c[1] * a
                    acc[2] += c[2] * a
                    acc[3] += a
            a = acc[3]
            if a:
                row += bytes((round(acc[0] / a), round(acc[1] / a), round(acc[2] / a), round(a / (n * n))))
            else:
                row += b"\0\0\0\0"
        rows.append(bytes(row))
    return b"".join(rows), rows


def png(size: int) -> bytes:
    _, rows = render(size)
    raw = b"".join(b"\0" + r for r in rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def ico(sizes=(16, 32, 48, 256)) -> bytes:
    images = [png(s) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = b""
    for s, img in zip(sizes, images, strict=True):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(img), offset)
        offset += len(img)
    return header + entries + b"".join(images)


def main() -> None:
    (HERE / "icon.svg").write_text(SVG, encoding="utf-8")
    (HERE / "icon.png").write_bytes(png(256))
    (HERE / "icon.ico").write_bytes(ico())
    print("wrote icon.svg, icon.png, icon.ico in", HERE)


if __name__ == "__main__":
    main()
