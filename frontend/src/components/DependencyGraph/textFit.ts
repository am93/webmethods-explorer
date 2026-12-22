import type { GraphNode } from "../../api/graphTypes";

export const MIN_W = 120;
export const MAX_W = 640;
const FONT = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";

let ctx: CanvasRenderingContext2D | null | undefined;

/** Width of ``text`` in px at the given font; falls back to an estimate where there is no canvas (tests). */
export function textWidth(text: string, px: number, weight = 400): number {
  if (ctx === undefined) {
    try {
      ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    } catch {
      ctx = null;
    }
  }
  if (!ctx) return text.length * px * 0.58;
  ctx.font = `${weight} ${px}px ${FONT}`;
  return ctx.measureText(text).width;
}

/**
 * Width at which the whole title is visible: padding + border stripe + icon + gaps + the title, plus whatever
 * shares the title row (the REF badge of a reference package or entity, the expand chevron, the extraction warning).
 */
export function fitWidth(node: GraphNode, opts: { reference?: boolean } = {}): number {
  const pad = 20 + 4 + 8; // px-2.5 both sides + 4px stripe + safety
  let w: number;
  if (node.kind === "package") {
    w = pad + 14 + 6 + textWidth(node.label, 12, 500);
    if (opts.reference) w += 6 + 34;
    if (node.expandable) w += 6 + 22;
  } else {
    const title = pad + 13 + 6 + textWidth(node.label, 12) + (node.kind === "asset" && node.extraction_status !== "ok" ? 22 : 0)
      + (node.kind === "asset" && opts.reference ? 6 + 34 : 0);
    const sub = node.kind === "asset" ? pad + 19 + textWidth(`${node.asset_type ?? "other"} · ${node.package}`, 10) + 40 : 0;
    w = Math.max(title, sub);
  }
  return Math.min(MAX_W, Math.max(MIN_W, Math.ceil(w)));
}
