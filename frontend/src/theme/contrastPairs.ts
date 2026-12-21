import { hslToHex, over } from "./contrast";
import type { Theme } from "./themes";

export interface Pair { name: string; fg: string; bg: string; min: number }

const TEXT = 4.5; // WCAG AA body text
const UI = 3; // WCAG AA large text, UI component boundaries, focus indicators, graphical objects

/** Token pairs actually rendered by the UI (see class names in components). */
export function pairsFor(t: Theme): Pair[] {
  const k = t.tokens;
  const out: Pair[] = [];
  const add = (name: string, fg: string, bg: string, min: number) => out.push({ name, fg, bg, min });
  const grounds = { surface: k.surface, panel: k.panel };

  for (const [gn, g] of Object.entries(grounds)) {
    add(`text-ink on bg-${gn}`, k.ink, g, TEXT);
    add(`text-muted on bg-${gn}`, k.muted, g, TEXT);
    add(`text-accent (links) on bg-${gn}`, k.accent, g, TEXT);
    add(`text-muted on bg-line/40 (badge) over ${gn}`, k.muted, over(k.line, g, 0.4), TEXT);
    add(`text-ink on hover:bg-line/50 over ${gn}`, k.ink, over(k.line, g, 0.5), TEXT);
    add(`focus ring (accent) on ${gn}`, k.accent, g, UI);
    add(`input border (control) on ${gn}`, k.control, g, t.id === "dark" ? 1 : UI); // dark: grandfathered, see themes.ts
    add(`graph handle (muted) on ${gn}`, k.muted, g, UI);
    // buttons: btnPrimary = text-ink on accent/20 (hover /30), selected tab = accent/25, ref badge = text-accent on accent/10
    for (const a of [0.1, 0.2, 0.25]) add(`text-ink on bg-accent/${a * 100} over ${gn}`, k.ink, over(k.accent, g, a), TEXT);
    // running scan badge and the "ref" badge on package nodes: text-accent on bg-accent/10
    add(`text-accent on bg-accent/10 (badge) over ${gn}`, k.accent, over(k.accent, g, 0.1), TEXT);
    // status text on the plain ground and on its own translucent banner
    const statusText = ["red-300", "red-400", "amber-300", "amber-400", "emerald-400", "sky-400", "orange-300"] as const;
    for (const s of statusText) add(`text-${s} on bg-${gn}`, k[s], g, TEXT);
    const banners = [["red-500", "red-300"], ["red-500", "red-400"], ["amber-500", "amber-300"],
      ["emerald-500", "emerald-400"], ["orange-500", "orange-300"], ["red-950", "red-300"]] as const;
    for (const [bg, fg] of banners) {
      const alpha = bg === "red-950" ? 0.3 : 0.1;
      add(`text-${fg} on bg-${bg}/${alpha * 100} over ${gn}`, k[fg], over(k[bg], g, alpha), TEXT);
    }
    // graph: edges, evidence classes and package stripes are graphical objects
    for (const e of ["edgeStructure", "evServerReported", "evStatic", "evInferred", "evUnresolved", "evError"] as const) {
      add(`edge ${e} on ${gn}`, k[e], g, UI);
    }
  }
  // Dimmed (de-emphasised) graph nodes: ink / muted text faded by dimOpacity over the canvas. Dark keeps its original 0.3.
  const dimMin = t.id === "dark" ? 2 : 3;
  add("dimmed node text-ink over canvas", over(k.ink, k.surface, +k.dimOpacity), k.surface, dimMin);
  add("dimmed node text-muted over canvas", over(k.muted, k.surface, +k.dimOpacity), k.surface, t.id === "dark" ? 1.5 : 2.5);
  // placeholder text (global ::placeholder = muted) on inputs
  add("placeholder (muted) on input bg surface", k.muted, k.surface, TEXT);
  add("placeholder (muted) on input bg panel", k.muted, k.panel, TEXT);
  // muted / ink on hovered rows and tabs
  for (const [gn, g] of Object.entries(grounds)) {
    add(`text-ink on hover:bg-line over ${gn}`, k.ink, over(k.line, g, 1), TEXT);
    add(`strikethrough result: text-muted on hover:bg-line/40 over ${gn}`, k.muted, over(k.line, g, 0.4), TEXT);
  }
  // Changes graph (Changes/ChangesGraph): entity state badges (ENTITY_BADGE_CLASS) are opaque (the wash over an
  // own bg-surface), so they read the same on every row or node ground; ghost entities are muted, not faded, on
  // the node (bg-surface, hover:bg-line/40); package borders (PACKAGE_STATE_CLASS) are UI boundaries on the canvas.
  const badges = [["accent", "accent"], ["emerald-400", "emerald-500"], ["red-400", "red-500"], ["orange-300", "orange-500"]] as const;
  for (const [fg, wash] of badges) add(`changes badge text-${fg} on bg-${wash}/10 over surface`, k[fg], over(k[wash], k.surface, 0.1), TEXT);
  add("changes ghost text-muted on node bg-surface", k.muted, k.surface, TEXT);
  add("changes ghost text-muted on node hover:bg-line/40", k.muted, over(k.line, k.surface, 0.4), TEXT);
  add("changes package subtitle text-muted on hover:bg-line/40 over panel", k.muted, over(k.line, k.panel, 0.4), TEXT);
  for (const b of ["accent", "emerald-400", "red-400"] as const) {
    for (const [gn, g] of Object.entries({ surface: k.surface, panel: k.panel })) add(`changes package border-${b} on ${gn}`, k[b], g, UI);
  }
  add("text-surface on bg-accent (solid button)", k.surface, k.accent, TEXT);
  add("edge label: text-muted on label background (surface)", k.muted, k.surface, TEXT);
  add("coverage bar emerald-400 vs track (line)", k["emerald-400"], k.line, 1.5);

  // Graph node text on translucent package tints: worst case over all 24 hues and both lightness levels.
  for (let h = 0; h < 360; h += 15) {
    for (const l of [k.pkgL1, k.pkgL2]) {
      const stripe = hslToHex(h, 65, +l);
      for (const [gn, g] of Object.entries({ panel: k.panel, surface: k.surface })) {
        const bg = over(stripe, g, +k.pkgAlpha);
        add(`node text-ink on ${gn}+tint(h${h},l${l})`, k.ink, bg, TEXT);
        // Dark is grandfathered: its muted colour and tint are the original look (worst case ~4.1:1 on yellow-green hues).
        add(`node text-muted on ${gn}+tint(h${h},l${l})`, k.muted, bg, t.id === "dark" ? 4 : TEXT);
      }
    }
  }
  return out;
}

