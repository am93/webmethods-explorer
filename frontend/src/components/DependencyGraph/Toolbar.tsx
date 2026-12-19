import { useState } from "react";
import { ArrowDownUp, ArrowRightLeft, Expand, Filter, Maximize, MoveHorizontal, RotateCcw } from "lucide-react";
import type { GraphDirection, GraphFilters } from "../../api/graphTypes";
import { EXPAND_ALL_LIMIT } from "../../stores/graphStore";
import { ASSET_TYPES, ASSET_TYPE_LABEL, CONFIDENCES, RELATIONSHIP_TYPES, RESOLUTIONS } from "./graphStyle";
import type { LayoutDirection } from "./layout";

const btn = "flex h-7 items-center gap-1 rounded border border-line bg-panel px-2 text-xs text-ink hover:border-accent disabled:opacity-40";

function toggle<T extends string>(list: T[] | undefined, v: T): T[] {
  const cur = list ?? [];
  return cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
}

function Group<T extends string>({ title, options, selected, label, onChange }: {
  title: string; options: readonly T[]; selected: T[] | undefined; label?: (v: T) => string; onChange: (v: T[]) => void;
}) {
  return (
    <fieldset className="min-w-32">
      <legend className="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted">{title}</legend>
      {options.map((o) => (
        <label key={o} className="flex items-center gap-1.5 py-0.5 text-xs">
          <input type="checkbox" checked={selected?.includes(o) ?? false} onChange={() => onChange(toggle(selected, o))} />
          {label ? label(o) : o}
        </label>
      ))}
    </fieldset>
  );
}

export function activeFilterCount(f: GraphFilters): number {
  return Object.values(f).reduce((n, v) => n + (Array.isArray(v) ? v.length : 0), 0);
}

export interface ToolbarProps {
  direction: GraphDirection;
  layoutDir: LayoutDirection;
  depth: number;
  filters: GraphFilters;
  packages: string[];
  onFit: () => void;
  onRelayout: () => void;
  onFitText: () => void;
  onReset: () => void;
  onLayoutDir: (d: LayoutDirection) => void;
  onDirection: (d: GraphDirection) => void;
  onDepth: (n: number) => void;
  onExpandAll: () => void;
  onFilters: (f: GraphFilters) => void;
}

export default function Toolbar(p: ToolbarProps) {
  const [open, setOpen] = useState(false);
  const count = activeFilterCount(p.filters);
  const set = <K extends keyof GraphFilters>(k: K, v: GraphFilters[K]) => p.onFilters({ ...p.filters, [k]: v });
  return (
    <div role="toolbar" aria-label="Graph toolbar" className="relative flex flex-wrap items-center gap-1.5 border-b border-line bg-surface px-2 py-1.5">
      <button className={btn} onClick={p.onFit} title="Fit view"><Maximize size={13} />Fit</button>
      <button className={btn} onClick={p.onRelayout} title="Recompute layout"><ArrowDownUp size={13} />Layout</button>
      <button className={btn} onClick={p.onFitText} title="Resize every node so its title is fully visible, then lay the graph out again. Select a node to resize it by hand."><MoveHorizontal size={13} />Resize to text</button>
      <button className={btn} onClick={p.onLayoutDir.bind(null, p.layoutDir === "RIGHT" ? "DOWN" : "RIGHT")} title="Toggle layout direction">
        <ArrowRightLeft size={13} />{p.layoutDir === "RIGHT" ? "Left-right" : "Top-down"}
      </button>
      <select aria-label="Traversal direction" className={btn} value={p.direction} onChange={(e) => p.onDirection(e.target.value as GraphDirection)}>
        <option value="both">Both ways</option>
        <option value="outgoing">Dependencies</option>
        <option value="incoming">Dependents</option>
      </select>
      <label className="flex items-center gap-1 text-xs text-muted">
        Depth
        <input aria-label="Depth" type="number" min={1} max={10} value={p.depth}
          onChange={(e) => p.onDepth(Number(e.target.value) || 1)}
          className="h-7 w-12 rounded border border-control bg-panel px-1 text-ink" />
      </label>
      <button className={btn} onClick={p.onExpandAll} title={`Expand up to ${EXPAND_ALL_LIMIT} packages`}><Expand size={13} />Expand all</button>
      <button className={btn} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Filter size={13} />Filters{count > 0 && <span className="rounded bg-accent px-1 text-[10px] text-surface">{count}</span>}
      </button>
      <label className="flex items-center gap-1 text-xs text-muted" title="Show calls and references between assets of the same package">
        <input type="checkbox" checked={!!p.filters.show_intra_package} onChange={(e) => set("show_intra_package", e.target.checked)} />
        Show dependencies inside package
      </label>
      <button className={`${btn} ml-auto`} onClick={p.onReset}><RotateCcw size={13} />Reset</button>
      {open && (
        <div role="group" aria-label="Filters" className="absolute left-2 top-full z-20 mt-1 flex max-h-80 flex-wrap gap-4 overflow-auto rounded-md border border-line bg-panel p-3 shadow-xl">
          <Group title="Asset type" options={ASSET_TYPES} selected={p.filters.asset_types} label={(v) => ASSET_TYPE_LABEL[v]} onChange={(v) => set("asset_types", v)} />
          <Group title="Package" options={p.packages} selected={p.filters.packages} onChange={(v) => set("packages", v)} />
          <Group title="Relationship" options={RELATIONSHIP_TYPES} selected={p.filters.relationship_types} onChange={(v) => set("relationship_types", v)} />
          <Group title="Evidence" options={["server_reported", "static", "inferred"]} selected={p.filters.discovery_methods} onChange={(v) => set("discovery_methods", v)} />
          <Group title="Confidence" options={CONFIDENCES} selected={p.filters.confidences} onChange={(v) => set("confidences", v)} />
          <Group title="Resolution" options={RESOLUTIONS} selected={p.filters.resolution_statuses} onChange={(v) => set("resolution_statuses", v)} />
          <button className="self-end text-xs text-accent hover:underline" onClick={() => p.onFilters({ show_intra_package: p.filters.show_intra_package })}>Clear filters</button>
        </div>
      )}
    </div>
  );
}
