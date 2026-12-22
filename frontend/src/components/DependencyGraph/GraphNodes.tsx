import { createContext, memo, useContext } from "react";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  AlertTriangle, Bell, Box, Braces, Coffee, FileJson, FileText, GitBranch, HelpCircle, Package,
  Plug, Waypoints, Zap, ChevronDown, ChevronRight, type LucideIcon,
} from "lucide-react";
import type { GraphNode } from "../../api/graphTypes";
import { ASSET_TYPE_LABEL, packageStyle } from "./graphStyle";
import { MIN_W } from "./textFit";
import { useTheme } from "../../theme/themeStore";

export type Emphasis = "none" | "selected" | "upstream" | "downstream" | "dim";
export type GraphNodeData = { node: GraphNode; emphasis: Emphasis; dir: "RIGHT" | "DOWN"; reference?: boolean } & Record<string, unknown>;
export type FlowNode = Node<GraphNodeData>;

export interface GraphActions {
  togglePackage: (node: GraphNode) => void;
}
export const GraphActionsContext = createContext<GraphActions>({ togglePackage: () => {} });

export const ASSET_ICON: Record<string, LucideIcon> = {
  flow: GitBranch, java: Coffee, adapter_service: Plug, adapter_notification: Bell,
  document: FileText, adapter_connection: Plug, adapter_listener: Bell, rest_descriptor: Waypoints, schema: Braces, trigger: Zap, other: Box,
};
export const assetIcon = (t?: string): LucideIcon => ASSET_ICON[t ?? "other"] ?? FileJson;

const RING: Record<Emphasis, string> = {
  none: "border-line", selected: "border-accent ring-1 ring-accent",
  upstream: "border-amber-400/70", downstream: "border-emerald-400/70", dim: "border-line",
};

/**
 * Reference packages (and reference entities, the assets the user added) get a thick accent border. Boxes are border-box, so the measured size (and ELK layout) is
 * unchanged; padding is reduced by the extra border width (left padding accounts for the 4px stripe set inline by packageStyle) so the content does not move. Selection stays a ring
 * with a gap, upstream/downstream keep their hue, dim keeps its fade.
 */
const REF_BOX = "border-[3px] py-1.5 pl-2.5 pr-2";
/** The same for reference entities (asset boxes use py-1.5 instead of py-2, so 2px less on top and bottom). */
const ASSET_REF_BOX = "border-[3px] py-1 pl-2.5 pr-2";

function RefBadge({ title }: { title: string }) {
  return <span title={title} className="shrink-0 rounded bg-accent/10 px-1 text-[9px] font-semibold uppercase tracking-wide text-accent">ref</span>;
}
const REF_RING: Record<Emphasis, string> = {
  none: "border-accent", selected: "border-accent ring-2 ring-accent ring-offset-2 ring-offset-surface",
  upstream: "border-amber-400", downstream: "border-emerald-400", dim: "border-accent",
};

/** Dimmed nodes fade by a per-theme opacity (light themes need more than 0.3 to stay legible). */
const dimmed = (e: Emphasis, dimOpacity: string): { opacity?: number } => (e === "dim" ? { opacity: +dimOpacity } : {});

function Resizer({ selected }: { selected?: boolean }) {
  return <NodeResizer isVisible={!!selected} minWidth={MIN_W} minHeight={36} lineClassName="!border-accent/60" handleClassName="!h-2 !w-2 !rounded-sm !border-accent !bg-surface" />;
}

function Handles({ dir }: { dir: "RIGHT" | "DOWN" }) {
  const [t, s] = dir === "RIGHT" ? [Position.Left, Position.Right] : [Position.Top, Position.Bottom];
  const cls = "!h-1.5 !w-1.5 !border-0 !bg-muted";
  return (
    <>
      <Handle type="target" position={t} className={cls} />
      <Handle type="source" position={s} className={cls} />
    </>
  );
}

export function CoverageBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const color = value >= 0.9 ? "bg-emerald-400" : value >= 0.6 ? "bg-amber-400" : "bg-red-400";
  return (
    <div className="flex items-center gap-1.5" title={`Dependency coverage ${pct}%`}>
      <div className="h-1 w-14 overflow-hidden rounded bg-line">
        <div data-testid="coverage-fill" className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="font-mono text-[10px] text-muted">{pct}%</span>
    </div>
  );
}

export const PackageNode = memo(function PackageNode({ data, selected }: NodeProps<FlowNode>) {
  const { node, emphasis, dir, reference } = data;
  const { togglePackage } = useContext(GraphActionsContext);
  const name = node.package;
  const { tokens } = useTheme();
  const open = !!(node.expanded || node.related_open);
  return (
    <div data-testid="node-package" data-reference={reference ? "true" : undefined} style={{ ...packageStyle(name, tokens), ...dimmed(emphasis, tokens.dimOpacity) }} className={`h-full w-full rounded-md bg-panel text-xs ${reference ? `${REF_BOX} ${REF_RING[emphasis]}` : `border px-2.5 py-2 ${RING[emphasis]}`}`}>
      <Handles dir={dir} />
      <Resizer selected={selected} />
      <div className="flex items-center gap-1.5">
        <Package size={14} className="shrink-0 text-accent" />
        <span className="truncate font-medium" title={name}>{node.label}</span>
        {reference && <RefBadge title="Reference package: the one you added to the graph" />}
        {node.expandable && (
          <button
            aria-label={open ? `Collapse ${name}` : `Expand ${name}`}
            className="nodrag ml-auto rounded p-0.5 text-muted hover:bg-line hover:text-ink"
            onClick={(e) => { e.stopPropagation(); togglePackage(node); }}
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        )}
      </div>
      {node.coverage != null && <div className="mt-1.5"><CoverageBar value={node.coverage} /></div>}
    </div>
  );
});

/** Hover text: which entities of the reference package this entity is related to. */
export function relatedTitle(node: GraphNode): string | undefined {
  const rel = node.related ?? [];
  if (!rel.length) return undefined;
  const lines = rel.map((r) => `${r.direction === "used_by" ? "used by" : "uses"} ${r.package}: ${r.qualified_name} (${r.relationship_type})`);
  return `${node.package}: ${node.label}\n${lines.join("\n")}`;
}

export const AssetNode = memo(function AssetNode({ data, selected }: NodeProps<FlowNode>) {
  const { node, emphasis, dir, reference } = data;
  const Icon = assetIcon(node.asset_type);
  const { tokens } = useTheme();
  const err = node.extraction_status === "error" || node.extraction_status === "partial";
  return (
    <div data-testid="node-asset" data-asset-type={node.asset_type ?? "other"} data-reference={reference ? "true" : undefined}
      title={relatedTitle(node)}
      style={{ ...packageStyle(node.package, tokens), ...dimmed(emphasis, tokens.dimOpacity) }}
      className={`h-full w-full rounded-md bg-surface text-xs ${reference ? `${ASSET_REF_BOX} ${REF_RING[emphasis]}` : `border px-2.5 py-1.5 ${RING[emphasis]}`}`}>
      <Handles dir={dir} />
      <Resizer selected={selected} />
      <div className="flex items-center gap-1.5">
        <Icon size={13} className="shrink-0 text-muted" aria-hidden />
        <span className="truncate" title={`${node.package}.${node.label}`}>{node.label}</span>
        {reference && <RefBadge title="Reference entity: added to the graph by you" />}
        {err && (
          <span title={`Extraction ${node.extraction_status}`} className="ml-auto">
            <AlertTriangle size={12} className={node.extraction_status === "error" ? "text-red-400" : "text-amber-400"} />
          </span>
        )}
      </div>
      <div className="truncate pl-[19px] text-[10px] text-muted" title={`Package ${node.package}`}>
        {ASSET_TYPE_LABEL[node.asset_type ?? "other"] ?? node.asset_type} · {node.package}
      </div>
    </div>
  );
});

export const UnresolvedNode = memo(function UnresolvedNode({ data, selected }: NodeProps<FlowNode>) {
  const { node, emphasis, dir } = data;
  const { tokens } = useTheme();
  return (
    <div data-testid="node-unresolved" style={dimmed(emphasis, tokens.dimOpacity)}
      className={`h-full w-full rounded-md border border-dashed bg-surface px-2.5 py-1.5 text-xs ${emphasis === "none" ? "border-red-400/70" : RING[emphasis]}`}>
      <Handles dir={dir} />
      <Resizer selected={selected} />
      <div className="flex items-center gap-1.5 text-red-300">
        <HelpCircle size={13} className="shrink-0" aria-hidden />
        <span className="truncate" title={node.label}>{node.label}</span>
      </div>
      <div className="pl-[19px] text-[10px] text-muted">Unresolved reference</div>
    </div>
  );
});

export const nodeTypes = { package: PackageNode, asset: AssetNode, unresolved: UnresolvedNode };
