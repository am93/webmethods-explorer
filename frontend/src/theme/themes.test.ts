import { describe, expect, it } from "vitest";
import indexHtml from "../../index.html?raw";
import { DEFAULT_PREF, STORAGE_KEY, THEMES, THEME_IDS, TOKEN_KEYS, cssVarOf, getTheme, isThemePref, renderThemeCss } from "./themes";

function parseBlocks(css: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const m of css.matchAll(/:root\[data-theme="([a-z]+)"\]\s*\{([^}]*)\}/g)) {
    const vars: Record<string, string> = {};
    for (const d of m[2].matchAll(/(-{0,2}[a-z][a-z0-9-]*)\s*:\s*([^;]+);/g)) vars[d[1]] = d[2].trim();
    out[m[1]] = vars;
  }
  return out;
}

describe("theme table", () => {
  it("has the six themes plus system as the default", () => {
    expect(THEME_IDS).toEqual(["dark", "light", "latte", "frappe", "macchiato", "mocha"]);
    expect(DEFAULT_PREF).toBe("system");
    expect(isThemePref("system")).toBe(true);
    expect(isThemePref("solarized")).toBe(false);
    expect(getTheme("latte").scheme).toBe("light");
    expect(["frappe", "macchiato", "mocha", "dark"].every((i) => getTheme(i as never).scheme === "dark")).toBe(true);
  });

  it.each(THEMES)("$id defines every token with a non-empty value", (t) => {
    for (const k of TOKEN_KEYS) expect(t.tokens[k], `${t.id}.${k}`).toBeTruthy();
    expect(Object.keys(t.tokens).sort()).toEqual([...TOKEN_KEYS].sort());
  });

  it("uses unique CSS variables per token", () => {
    expect(new Set(TOKEN_KEYS.map(cssVarOf)).size).toBe(TOKEN_KEYS.length);
  });
});

describe("themes.css", () => {
  // Vitest stubs *.css imports, so the committed file is compared through a file snapshot instead: the snapshot
  // equals renderThemeCss(), which is then parsed below.
  it("is generated from the table (regenerate with: npx vitest run src/theme -u)", async () => {
    await expect(renderThemeCss()).toMatchFileSnapshot("./themes.css");
  });

  it.each(THEMES)("defines every token and the colour scheme for $id", (t) => {
    const block = parseBlocks(renderThemeCss())[t.id];
    expect(block, `block for ${t.id}`).toBeDefined();
    for (const k of TOKEN_KEYS) expect(block[cssVarOf(k)], `${t.id} ${cssVarOf(k)}`).toBe(t.tokens[k]);
    expect(block["color-scheme"]).toBe(t.scheme);
  });
});

/** Runs the inline pre-paint script from index.html against fake browser globals. */
function runBootScript(opts: { stored?: string | null; throwStorage?: boolean; dark?: boolean; noMatchMedia?: boolean }): string {
  const m = /<script>([\s\S]*?)<\/script>/.exec(indexHtml);
  expect(m, "inline theme script in index.html").not.toBeNull();
  const attrs: Record<string, string> = {};
  const win = {
    localStorage: {
      getItem: (k: string) => {
        if (opts.throwStorage) throw new Error("blocked");
        return k === STORAGE_KEY ? (opts.stored ?? null) : null;
      },
    },
    matchMedia: opts.noMatchMedia ? undefined : () => ({ matches: !!opts.dark }),
  };
  const doc = { documentElement: { setAttribute: (k: string, v: string) => { attrs[k] = v; } } };
  new Function("window", "document", m![1])(win, doc);
  return attrs["data-theme"];
}

describe("index.html pre-paint script", () => {
  it("lists exactly the theme ids of the table", () => {
    const m = /var ids = (\[[^\]]*\])/.exec(indexHtml);
    expect(JSON.parse(m![1])).toEqual([...THEME_IDS]);
    expect(indexHtml).toContain(`"${STORAGE_KEY}"`);
  });
  it("applies a stored theme", () => { expect(runBootScript({ stored: "mocha", dark: false })).toBe("mocha"); });
  it("resolves system / missing choice from the OS scheme", () => {
    expect(runBootScript({ stored: "system", dark: true })).toBe("dark");
    expect(runBootScript({ stored: null, dark: false })).toBe("light");
  });
  it("falls back safely on junk, blocked storage or missing matchMedia", () => {
    expect(runBootScript({ stored: "<script>", dark: false })).toBe("light");
    expect(runBootScript({ throwStorage: true, dark: true })).toBe("dark");
    expect(runBootScript({ throwStorage: true, dark: false })).toBe("light"); // blocked storage still follows an OS-light preference
    expect(runBootScript({ stored: null, noMatchMedia: true })).toBe("dark");
  });
  it("makes no external requests", () => {
    expect(indexHtml).not.toMatch(/https?:\/\//);
  });
});
