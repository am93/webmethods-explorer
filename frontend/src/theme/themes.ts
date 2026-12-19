/**
 * Single source of truth for every theme. `themes.css` is generated from this table
 * (`npx vitest run src/theme -u`), and tests verify the CSS matches it,
 * that every theme defines every token and that all text pairs meet WCAG AA.
 *
 * Colours are plain hex so the graph (React Flow SVG attributes, MiniMap props) can use
 * them directly; CSS custom properties are used everywhere else.
 */

import { over } from "./contrast";

export type ThemeId = "dark" | "light" | "latte" | "frappe" | "macchiato" | "mocha";
export type ThemePref = ThemeId | "system";
export type Scheme = "light" | "dark";

const SHADES = [
  "red-300", "red-400", "red-500", "red-700", "red-800", "red-950",
  "amber-300", "amber-400", "amber-500", "amber-600", "amber-700",
  "emerald-400", "emerald-500", "emerald-700",
  "sky-400", "sky-700",
  "orange-300", "orange-500",
] as const;
export type Shade = (typeof SHADES)[number];

const CORE = ["surface", "panel", "line", "ink", "muted", "accent", "control"] as const;
const GRAPH = [
  "edgeStructure", "evServerReported", "evStatic", "evInferred", "evUnresolved", "evError",
  "minimapMask", "minimapNode", "dots", "dimOpacity", "pkgL1", "pkgL2", "pkgAlpha",
] as const;

export type TokenKey = (typeof CORE)[number] | Shade | (typeof GRAPH)[number];
export type Tokens = Record<TokenKey, string>;

/** Token -> CSS custom property. Core tokens and palette shades feed Tailwind's `--color-*` namespace. */
const GRAPH_VARS: Record<(typeof GRAPH)[number], string> = {
  edgeStructure: "--wm-edge-structure", evServerReported: "--wm-ev-server-reported", evStatic: "--wm-ev-static",
  evInferred: "--wm-ev-inferred", evUnresolved: "--wm-ev-unresolved", evError: "--wm-ev-error",
  minimapMask: "--wm-minimap-mask", minimapNode: "--wm-minimap-node", dots: "--wm-graph-dots", dimOpacity: "--wm-dim-opacity",
  pkgL1: "--wm-pkg-l1", pkgL2: "--wm-pkg-l2", pkgAlpha: "--wm-pkg-alpha",
};
export const TOKEN_KEYS: readonly TokenKey[] = [...CORE, ...SHADES, ...GRAPH];
export const cssVarOf = (k: TokenKey): string =>
  (GRAPH as readonly string[]).includes(k) ? GRAPH_VARS[k as (typeof GRAPH)[number]] : `--color-${k}`;

export interface Theme {
  id: ThemeId;
  label: string;
  scheme: Scheme;
  tokens: Tokens;
}

/** Status colours: `text` is used for the -300/-400 text shades, `fill` for borders/tints (-500 and darker, used with alpha). */
type Status = { text: string; fill: string };
function statusShades(s: { red: Status; amber: Status; emerald: Status; sky: Status; orange: Status }): Record<Shade, string> {
  return {
    "red-300": s.red.text, "red-400": s.red.text, "red-500": s.red.fill, "red-700": s.red.fill, "red-800": s.red.fill, "red-950": s.red.fill,
    "amber-300": s.amber.text, "amber-400": s.amber.text, "amber-500": s.amber.fill, "amber-600": s.amber.fill, "amber-700": s.amber.fill,
    "emerald-400": s.emerald.text, "emerald-500": s.emerald.fill, "emerald-700": s.emerald.fill,
    "sky-400": s.sky.text, "sky-700": s.sky.fill,
    "orange-300": s.orange.text, "orange-500": s.orange.fill,
  };
}
const both = (c: string): Status => ({ text: c, fill: c });

const dark: Theme = {
  id: "dark", label: "Dark", scheme: "dark",
  tokens: {
    // The original look (index.css before themes): must not change.
    surface: "#0f1217", panel: "#151a21", line: "#232a34", ink: "#e6e9ee", muted: "#8b95a5", accent: "#4aa3ff",
    // Input borders: grandfathered to the divider colour so Dark stays visually unchanged (see theme.test.ts).
    control: "#232a34",
    // Tailwind v4 default palette (oklch converted to sRGB hex) for the shades the UI uses.
    "red-300": "#ffa2a2", "red-400": "#ff6467", "red-500": "#fb2c36", "red-700": "#c10007", "red-800": "#9f0712", "red-950": "#460809",
    "amber-300": "#ffd230", "amber-400": "#ffb900", "amber-500": "#fe9a00", "amber-600": "#e17100", "amber-700": "#bb4d00",
    "emerald-400": "#00d492", "emerald-500": "#00bc7d", "emerald-700": "#007a55",
    "sky-400": "#00bcff", "sky-700": "#0069a8",
    "orange-300": "#ffb86a", "orange-500": "#ff6900",
    edgeStructure: "#8b95a5", evServerReported: "#7c8ba1", evStatic: "#4aa3ff", evInferred: "#a78bfa", evUnresolved: "#f26d6d", evError: "#e5a23c",
    minimapMask: "rgba(15,18,23,0.7)", minimapNode: "#2b3442", dots: "#232a34", dimOpacity: "0.3",
    pkgL1: "52", pkgL2: "64", pkgAlpha: "0.14",
  },
};

const light: Theme = {
  id: "light", label: "Light", scheme: "light",
  tokens: {
    surface: "#f6f8fa", panel: "#ffffff", line: "#d0d7de", ink: "#1f2328", muted: "#545d68", accent: "#0550ae",
    control: "#818b98",
    ...statusShades({
      red: both("#b3202b"), amber: both("#845200"), emerald: both("#116329"), sky: both("#0a5c8f"), orange: both("#9e3f00"),
    }),
    "red-950": "#ffb8bd", // error panel wash (bg-red-950/30): pale so red text stays legible on it
    edgeStructure: "#6e7781", evServerReported: "#57606a", evStatic: "#0969da", evInferred: "#8250df", evUnresolved: "#cf222e", evError: "#9a6700",
    minimapMask: "rgba(246,248,250,0.7)", minimapNode: "#d0d7de", dots: "#d0d7de", dimOpacity: "0.6",
    pkgL1: "32", pkgL2: "42", pkgAlpha: "0.08",
  },
};

/** Official Catppuccin colours (https://github.com/catppuccin/palette, palette.json). */
interface Flavor {
  base: string; mantle: string; crust: string; surface0: string; surface1: string; surface2: string;
  overlay0: string; overlay1: string; overlay2: string; subtext0: string; subtext1: string; text: string;
  blue: string; mauve: string; green: string; yellow: string; red: string; peach: string; sky: string;
}

function catppuccin(id: ThemeId, label: string, scheme: Scheme, f: Flavor, o: {
  muted: string; control: string; accent: string; status: Parameters<typeof statusShades>[0]; structure: string; server: string; error: string;
  pkg: [string, string, string]; minimapNode: string; deepRed?: string;
}): Theme {
  return {
    id, label, scheme,
    tokens: {
      // Canvas = mantle, raised panes = base (mirrors the original darker-canvas / lighter-panel hierarchy).
      surface: f.mantle, panel: f.base, line: f.surface0, ink: f.text, muted: o.muted, accent: o.accent, control: o.control,
      ...statusShades(o.status),
      ...(o.deepRed ? { "red-950": o.deepRed } : {}),
      edgeStructure: o.structure, evServerReported: o.server, evStatic: f.blue, evInferred: f.mauve, evUnresolved: f.red, evError: o.error,
      minimapMask: scheme === "dark" ? `rgba(${hexRgb(f.crust)},0.7)` : `rgba(${hexRgb(f.mantle)},0.7)`,
      minimapNode: o.minimapNode, dots: f.surface0, dimOpacity: scheme === "dark" ? "0.5" : "0.7",
      pkgL1: o.pkg[0], pkgL2: o.pkg[1], pkgAlpha: o.pkg[2],
    },
  };
}
function hexRgb(h: string): string {
  const n = parseInt(h.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
}

const L: Flavor = { base: "#eff1f5", mantle: "#e6e9ef", crust: "#dce0e8", surface0: "#ccd0da", surface1: "#bcc0cc", surface2: "#acb0be", overlay0: "#9ca0b0", overlay1: "#8c8fa1", overlay2: "#7c7f93", subtext0: "#6c6f85", subtext1: "#5c5f77", text: "#4c4f69", blue: "#1e66f5", mauve: "#8839ef", green: "#40a02b", yellow: "#df8e1d", red: "#d20f39", peach: "#fe640b", sky: "#04a5e5" };
const F: Flavor = { base: "#303446", mantle: "#292c3c", crust: "#232634", surface0: "#414559", surface1: "#51576d", surface2: "#626880", overlay0: "#737994", overlay1: "#838ba7", overlay2: "#949cbb", subtext0: "#a5adce", subtext1: "#b5bfe2", text: "#c6d0f5", blue: "#8caaee", mauve: "#ca9ee6", green: "#a6d189", yellow: "#e5c890", red: "#e78284", peach: "#ef9f76", sky: "#99d1db" };
const M: Flavor = { base: "#24273a", mantle: "#1e2030", crust: "#181926", surface0: "#363a4f", surface1: "#494d64", surface2: "#5b6078", overlay0: "#6e738d", overlay1: "#8087a2", overlay2: "#939ab7", subtext0: "#a5adcb", subtext1: "#b8c0e0", text: "#cad3f5", blue: "#8aadf4", mauve: "#c6a0f6", green: "#a6da95", yellow: "#eed49f", red: "#ed8796", peach: "#f5a97f", sky: "#91d7e3" };
const O: Flavor = { base: "#1e1e2e", mantle: "#181825", crust: "#11111b", surface0: "#313244", surface1: "#45475a", surface2: "#585b70", overlay0: "#6c7086", overlay1: "#7f849c", overlay2: "#9399b2", subtext0: "#a6adc8", subtext1: "#bac2de", text: "#cdd6f4", blue: "#89b4fa", mauve: "#cba6f7", green: "#a6e3a1", yellow: "#f9e2af", red: "#f38ba8", peach: "#fab387", sky: "#89dceb" };

const darkFlavor = (id: ThemeId, label: string, f: Flavor, redText = f.red, accent = f.blue): Theme =>
  catppuccin(id, label, "dark", f, {
    muted: f.subtext0, control: f.overlay1, accent,
    status: { red: { text: redText, fill: f.red }, amber: both(f.yellow), emerald: both(f.green), sky: both(f.sky), orange: both(f.peach) },
    // `bg-red-950/30` is the error panel; the official red would make a pink, low-contrast panel, so it is
    // the official red mixed 12% into the base colour (a dark red wash, like Tailwind's red-950).
    deepRed: over(f.red, f.base, 0.12),
    structure: f.overlay2, server: f.overlay2, error: f.yellow, pkg: ["60", "72", "0.08"], minimapNode: f.surface1,
  });

const latte = catppuccin("latte", "Catppuccin Latte", "light", L, {
  // Latte's official red/yellow/green/sky/peach/blue do not reach 4.5:1 as small text on its light canvas and
  // there is no darker official shade, so the *text* variants are the official colour darkened towards black by
  // the smallest amount that passes (blue 17%, red 15%, yellow 37%, green 30%, sky 35%, peach 35%). The official
  // colour is kept for fills, borders and tints.
  muted: L.subtext1, control: L.overlay2, accent: "#1a55cc",
  status: {
    red: { text: "#b50d31", fill: L.red }, amber: { text: "#8c5912", fill: L.yellow }, emerald: { text: "#2b6c1d", fill: L.green },
    sky: { text: "#036b95", fill: L.sky }, orange: { text: "#a54007", fill: L.peach },
  },
  deepRed: over(L.red, L.base, 0.3),
  structure: L.overlay2, server: L.subtext0, error: "#b27217", pkg: ["32", "42", "0.07"], minimapNode: L.surface1,
});

export const THEMES: readonly Theme[] = [
  dark, light, latte,
  // Frappe: official red is 4.0:1 as text on its own 10% tint and official blue 4.45:1 on its 10% tint, so those two
  // are lightened towards white by 15% (red) and 10% (blue); fills and borders keep the official values.
  darkFlavor("frappe", "Catppuccin Frappé", F, "#eb9596", "#97b2f0"),
  darkFlavor("macchiato", "Catppuccin Macchiato", M),
  darkFlavor("mocha", "Catppuccin Mocha", O),
];

export const THEME_IDS: readonly ThemeId[] = THEMES.map((t) => t.id);
export const DEFAULT_PREF: ThemePref = "system";
export const STORAGE_KEY = "wm-explorer-theme";

export const isThemeId = (v: unknown): v is ThemeId => typeof v === "string" && (THEME_IDS as readonly string[]).includes(v);
export const isThemePref = (v: unknown): v is ThemePref => v === "system" || isThemeId(v);
export const getTheme = (id: ThemeId): Theme => THEMES.find((t) => t.id === id) ?? THEMES[0];

/** CSS text for all themes (the content of themes.css). */
export function renderThemeCss(): string {
  const head = "/* GENERATED from src/theme/themes.ts - do not edit by hand.\n   Regenerate: npx vitest run src/theme -u */\n";
  const blocks = THEMES.map((t) => {
    const lines = TOKEN_KEYS.map((k) => `  ${cssVarOf(k)}: ${t.tokens[k]};`);
    return `:root[data-theme="${t.id}"] {\n  color-scheme: ${t.scheme};\n${lines.join("\n")}\n}\n`;
  });
  return head + blocks.join("\n");
}
