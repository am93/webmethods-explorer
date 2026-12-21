import { createContext, memo, useContext, type KeyboardEvent, type MouseEvent } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { ChevronDown, ChevronRight, ExternalLink, Package } from "lucide-react";
import type { EntityState, PackageState } from "../../../api/gitTypes";
import { AssetTypeIcon } from "../../PackageTree/assetIcon";
import { canExpand, entityLabel, ENTITY_STATE_LABEL, ghostReason, packageLabel, packageSummary, PACKAGE_STATE_LABEL, type ChangeNodeSpec } from "./model";

export type ChangeNodeData = { spec: ChangeNodeSpec; selected: boolean; mode: "package" | "entity" } & Record<string, unknown>;
export type ChangeFlowNode = Node<ChangeNodeData, "changePackage" | "changeEntity">;

export interface ChangeGraphActions {
  /** Select a node (a second activation clears it). */
  select: (id: string) => void;
  /** Open or close a package (package view only). */
  toggle: (pkg: string) => void;
  /** Open an entity (asset id of the last scan) in the explorer. */
  open: (assetId: string) => void;
}
export const ChangeGraphActionsContext = createContext<ChangeGraphActions>({ select: () => {}, toggle: () => {}, open: () => {} });

/**
 * Border per package state: modified = the accent, added = green, deleted = red and dashed. The theme's status
 * shades are used (their contrast on the canvas is checked in theme/contrastPairs.ts); the hashed package colour of
 * the explorer is not used here, so the border is the only colour of a package box.
 */
export const PACKAGE_STATE_CLASS: Record<PackageState, string> = {
  modified: "border-accent",
  added: "border-emerald-400",
  deleted: "border-dashed border-red-400",
};

/** State badge colours of entities (and the legend): text and wash pairs checked in theme/contrastPairs.ts. */
export const ENTITY_BADGE_CLASS: Record<EntityState, string> = {
  modified: "bg-accent/10 text-accent",
  added: "bg-emerald-500/10 text-emerald-400",
  deleted: "bg-red-500/10 text-red-400",
  renamed: "bg-orange-500/10 text-orange-300",
};

export function StateBadge({ state }: { state: EntityState }) {
  return (
    // Opaque (the wash over its own surface): same contrast on hovered and selected rows (theme/contrastPairs.ts).
    <span aria-hidden className="shrink-0 rounded bg-surface">
      <span className={`block rounded px-1 text-[9px] font-semibold uppercase tracking-wide ${ENTITY_BADGE_CLASS[state]}`}>
        {ENTITY_STATE_LABEL[state]}
      </span>
    </span>
  );
}

const HANDLE = "!h-1 !w-1 !min-w-0 !border-0 !bg-transparent";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-dashed focus-visible:outline-offset-4 focus-visible:outline-ink";
const SELECTED = "shadow-lg ring-2 ring-accent ring-offset-2 ring-offset-surface";

function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} className={HANDLE} />
      <Handle type="source" position={Position.Right} isConnectable={false} className={HANDLE} />
    </>
  );
}

const activate = (fn: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  e.stopPropagation();
  fn();
};

/**
 * A changed package: name, change count and state. Closed: a box; open (its entities inside): the title row of a
 * larger box. Click selects it; Enter / Space or double-click opens or closes it; the chevron does too.
 */
export const ChangePackageNode = memo(function ChangePackageNode({ data }: NodeProps<ChangeFlowNode>) {
  const { spec, selected, mode } = data;
  const p = spec.pkg;
  const { select, toggle } = useContext(ChangeGraphActionsContext);
  const toggleable = mode === "package" && canExpand(p);
  const open = spec.expanded;
  const onToggle = (e: MouseEvent) => { e.stopPropagation(); toggle(p.name); };
  return (
    <div
      data-testid="change-package"
      data-state={p.state}
      data-open={open || undefined}
      data-selected={selected || undefined}
      role="button"
      tabIndex={0}
      aria-label={packageLabel(p, canExpand(p) ? open : undefined)}
      aria-expanded={toggleable ? open : undefined}
      aria-pressed={selected}
      title={`${p.name}: ${PACKAGE_STATE_LABEL[p.state].toLowerCase()}, ${p.change_count} changes${toggleable ? " (double-click to open or close)" : ""}`}
      onClick={(e) => { e.stopPropagation(); select(p.id); }}
      onDoubleClick={toggleable ? onToggle : undefined}
      onKeyDown={activate(() => (toggleable ? toggle(p.name) : select(p.id)))}
      className={`h-full w-full cursor-pointer rounded-md border-2 bg-panel text-xs text-ink ${PACKAGE_STATE_CLASS[p.state]} ${
        open ? "" : "hover:bg-line/40"} ${FOCUS} ${selected ? SELECTED : ""}`}
    >
      <Handles />
      <div className="flex flex-col gap-0.5 px-2 py-1.5" style={open ? { height: 38 } : undefined}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Package size={14} aria-hidden className="shrink-0 text-accent" />
          <span className="truncate font-medium" title={p.name}>{p.name}</span>
          <span data-testid="change-count" aria-hidden title={`${p.change_count} changes`}
            className="shrink-0 rounded-full bg-accent/25 px-1.5 text-[10px] font-semibold">
            {p.change_count}
          </span>
          {toggleable && (
            <button
              tabIndex={-1}
              aria-hidden
              title={open ? `Hide the entities of ${p.name}` : `Show the changed entities of ${p.name}`}
              onClick={onToggle}
              onDoubleClick={(e) => e.stopPropagation()}
              className="nodrag ml-auto rounded p-0.5 text-muted hover:bg-line hover:text-ink"
            >
              {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>
          )}
        </div>
        {!open && (
          <div aria-hidden className="truncate pl-[20px] text-[10px] text-muted">
            {packageSummary(p)}
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * A changed entity inside its package. Ghosts (deleted, or not in the last scan) have a dashed border and muted,
 * italic text (no fading, so their text keeps its contrast). Double-click, or the button shown while it is
 * selected, opens a scanned entity in the explorer.
 */
export const ChangeEntityNode = memo(function ChangeEntityNode({ data }: NodeProps<ChangeFlowNode>) {
  const { spec, selected } = data;
  const e = spec.entity!;
  const { select, open } = useContext(ChangeGraphActionsContext);
  const ghost = ghostReason(e);
  const sub = e.renamed_from
    ? `from ${e.renamed_from.package === e.package ? "" : `${e.renamed_from.package} `}${e.renamed_from.qualified_name}`
    : `${e.type ?? (ghost ? "not scanned" : "unknown type")} · ${e.qualified_name}`;
  const assetId = e.asset_id;
  return (
    <div className="relative h-full w-full">
      <div
        data-testid="change-entity"
        data-state={e.state}
        data-ghost={e.ghost || undefined}
        data-selected={selected || undefined}
        role="button"
        tabIndex={0}
        aria-label={entityLabel(e)}
        aria-pressed={selected}
        title={`${e.package}: ${e.qualified_name}\n${ENTITY_STATE_LABEL[e.state]}${ghost ? ` (${ghost})` : ""}${
          assetId ? "\nDouble-click to open it in the explorer" : ""}${e.paths.length ? `\n${e.paths.join("\n")}` : ""}`}
        onClick={(ev) => { ev.stopPropagation(); select(e.id); }}
        onDoubleClick={(ev) => { ev.stopPropagation(); if (assetId) open(assetId); }}
        onKeyDown={activate(() => select(e.id))}
        className={`flex h-full w-full cursor-pointer flex-col justify-center gap-0.5 rounded-md bg-surface px-2 py-1 text-xs hover:bg-line/40 ${
          e.ghost ? "border border-dashed border-muted text-muted" : "border border-line text-ink"} ${FOCUS} ${selected ? SELECTED : ""}`}
      >
        <Handles />
        <div className="flex min-w-0 items-center gap-1.5">
          <AssetTypeIcon type={e.type} size={13} />
          <span className={`truncate ${e.ghost ? "italic" : ""} ${e.state === "deleted" ? "line-through" : ""}`} title={e.qualified_name}>{e.name}</span>
          <span className="ml-auto" />
          <StateBadge state={e.state} />
        </div>
        <div aria-hidden className="truncate pl-[19px] text-[10px] text-muted">{sub}</div>
      </div>
      {selected && assetId && (
        <button
          onClick={(ev) => { ev.stopPropagation(); open(assetId); }}
          onDoubleClick={(ev) => ev.stopPropagation()}
          aria-label={`Open ${e.qualified_name} in explorer`}
          title="Open in the explorer"
          className="nodrag absolute -right-2 -top-2.5 flex items-center gap-1 rounded border border-line bg-panel px-1 py-px text-[10px] text-ink shadow hover:bg-line"
        >
          <ExternalLink size={10} aria-hidden /> Open
        </button>
      )}
    </div>
  );
});

export const changeNodeTypes = { changePackage: ChangePackageNode, changeEntity: ChangeEntityNode };
