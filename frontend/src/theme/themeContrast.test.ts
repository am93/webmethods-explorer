import { describe, expect, it } from "vitest";
import { contrast, hslToHex } from "./contrast";
import { pairsFor } from "./contrastPairs";
import { THEMES } from "./themes";

describe("WCAG AA contrast of every theme", () => {
  it.each(THEMES)("$id meets AA for all token pairs", (t) => {
    const failures = pairsFor(t)
      .map((p) => ({ ...p, ratio: contrast(p.fg, p.bg) }))
      .filter((p) => p.ratio < p.min)
      .map((p) => `${p.name}: ${p.ratio.toFixed(2)} < ${p.min} (${p.fg} on ${p.bg})`);
    expect(failures).toEqual([]);
  });

  it("package stripes are visible against the canvas in every theme", () => {
    for (const t of THEMES) {
      for (let h = 0; h < 360; h += 15) {
        for (const l of [t.tokens.pkgL1, t.tokens.pkgL2]) {
          const r = contrast(hslToHex(h, 65, +l), t.tokens.panel);
          expect(r, `${t.id} h${h} l${l}`).toBeGreaterThanOrEqual(1.8);
        }
      }
    }
  });
});
