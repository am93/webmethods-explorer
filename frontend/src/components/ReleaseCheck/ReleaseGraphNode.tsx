import { createContext, memo, useContext, type KeyboardEvent } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Package } from "lucide-react";
import type { ReleaseGNode } from "../../api/releaseTypes";
import { useTheme } from "../../theme/themeStore";
import { chipsOf } from "./graphLayout";

export type ReleaseNodeData = { node: ReleaseGNode; selected: boolean } & Record<string, unknown>;
export type ReleaseFlowNode = Node<ReleaseNodeData, "releasePackage">;

/** Toggle the selection of a package (a second activation clears it). */
export const ReleaseGraphActions = createContext<(pkg: string) => void>(() => {});

export const STATE_LABEL: Record<ReleaseGNode["state"], string> = {
  match: "Affected by the new ticket",
  dimmed: "Not affected",
  new: "New ticket package",
};

/** Border/fill per state (theme tokens only); the not affected state is faded by the theme's dim opacity. */
export const STATE_CLASS: Record<ReleaseGNode["state"], string> = {
  match: "border-2 border-accent bg-accent/15 text-ink",
  new: "border-2 border-dashed border-accent bg-panel text-ink",
  dimmed: "border border-line bg-panel text-muted",
};

const HANDLE = "!h-1 !w-1 !min-w-0 !border-0 !bg-transparent";

function nodeLabel(n: ReleaseGNode): string {
  const parts = [`Package ${n.package}`, STATE_LABEL[n.state].toLowerCase()];
  if (n.finding_count) parts.push(`${n.finding_count} ${n.finding_count === 1 ? "finding" : "findings"}`);
  if (n.pool_tickets.length) parts.push(`pool tickets ${n.pool_tickets.join(", ")}`);
  return parts.join(", ");
}

/** A package box: name, pool ticket chips (max 3 + "+n") and the finding count. Only affected/new boxes select. */
export const ReleasePackageNode = memo(function ReleasePackageNode({ data }: NodeProps<ReleaseFlowNode>) {
  const { node, selected } = data;
  const toggle = useContext(ReleaseGraphActions);
  const { tokens } = useTheme();
  const enabled = node.state !== "dimmed";
  const { shown, more } = chipsOf(node.pool_tickets);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!enabled || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    e.stopPropagation();
    toggle(node.package);
  };
  return (
    <div
      data-testid="release-node"
      data-state={node.state}
      data-selected={selected || undefined}
      role="button"
      aria-label={nodeLabel(node)}
      aria-disabled={enabled ? undefined : true}
      aria-pressed={enabled ? selected : undefined}
      tabIndex={enabled ? 0 : undefined}
      onClick={enabled ? (e) => { e.stopPropagation(); toggle(node.package); } : undefined}
      onKeyDown={onKeyDown}
      title={enabled ? `${node.package}: ${selected ? "click to clear the filter" : "click to show its findings"}` : `${node.package}: not affected by the new ticket`}
      style={enabled ? undefined : { opacity: +tokens.dimOpacity }}
      // Selected = accent ring; keyboard focus = a separate dashed outline further out, so both can show at once.
      className={`flex h-full w-full flex-col justify-center gap-1 rounded-md px-2.5 py-1.5 text-xs ${STATE_CLASS[node.state]} ${
        enabled ? "cursor-pointer hover:bg-accent/25 focus-visible:outline-2 focus-visible:outline-dashed focus-visible:outline-offset-4 focus-visible:outline-ink" : "cursor-default"
      } ${selected ? "shadow-lg ring-2 ring-accent ring-offset-2 ring-offset-surface" : ""}`}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} className={HANDLE} />
      <Handle type="source" position={Position.Right} isConnectable={false} className={HANDLE} />
      <div className="flex min-w-0 items-center gap-1.5">
        <Package size={14} aria-hidden className={`shrink-0 ${enabled ? "text-accent" : "text-muted"}`} />
        <span className="truncate font-medium" title={node.package}>{node.package}</span>
        {node.finding_count > 0 && (
          <span data-testid="finding-badge" aria-hidden title={`${node.finding_count} findings`}
            className="ml-auto shrink-0 rounded-full bg-accent/25 px-1.5 text-[10px] font-semibold text-ink">
            {node.finding_count}
          </span>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1" aria-hidden>
        {shown.length ? (
          <>
            {shown.map((t) => <span key={t} className="shrink-0 rounded bg-line px-1 font-mono text-[10px] text-ink">{t}</span>)}
            {more > 0 && <span className="shrink-0 text-[10px] text-muted" title={node.pool_tickets.join(", ")}>+{more}</span>}
          </>
        ) : (
          <span className="truncate text-[10px] text-muted">New ticket only</span>
        )}
      </div>
    </div>
  );
});

export const releaseNodeTypes = { releasePackage: ReleasePackageNode };
