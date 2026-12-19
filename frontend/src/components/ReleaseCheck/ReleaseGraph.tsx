import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, Controls, MarkerType, ReactFlow, ReactFlowProvider, useNodesInitialized, useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { ReleaseCheckOut } from "../../api/releaseTypes";
import { useTheme } from "../../theme/themeStore";
import {
  aggregateEdges, edgeLook, edgeTitle, layoutReleaseGraph, NODE_H, nodeWidth, simpleReleaseLayout, type ReleaseLayout, type Size,
} from "./graphLayout";
import { releaseEdgeTypes, type ReleaseFlowEdge } from "./ReleaseGraphEdge";
import { ReleaseGraphActions, releaseNodeTypes, type ReleaseFlowNode } from "./ReleaseGraphNode";
import ReleaseLegend from "./ReleaseLegend";

export interface ReleaseGraphProps {
  result: ReleaseCheckOut;
  /** Shared with the result list: the list filters by it, the graph marks the node. */
  selectedPackage: string | null;
  onSelectPackage: (pkg: string | null) => void;
}

const FIT = { padding: 0.15, duration: 200, maxZoom: 1.2 };

/** Screen-reader texts of React Flow, worded for this graph (its defaults talk about moving and deleting). */
const ARIA = {
  "node.a11yDescription.default": "Affected and new-ticket packages: press Enter or Space to show their findings in the list, again to clear.",
  "node.a11yDescription.keyboardDisabled": "Affected and new-ticket packages: press Enter or Space to show their findings in the list, again to clear.",
  "edge.a11yDescription.default": "Arrow from the using package to the used package; its number is the count of findings.",
};

function Inner({ result, selectedPackage, onSelectPackage }: ReleaseGraphProps) {
  const theme = useTheme();
  const { tokens } = theme;
  const rf = useReactFlow();
  const { graph } = result;
  const specs = useMemo(() => aggregateEdges(graph.nodes, graph.edges), [graph]);
  const sizes = useMemo(
    () => Object.fromEntries(graph.nodes.map((n) => [n.id, { width: nodeWidth(n), height: NODE_H }])) as Record<string, Size>,
    [graph],
  );
  // Positions belong to one graph; a newer result keeps showing nothing stale (its own layout replaces them).
  const [layout, setLayout] = useState<{ graph: ReleaseCheckOut["graph"]; lay: ReleaseLayout; failed: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    layoutReleaseGraph(graph.nodes, specs, sizes).then(
      (lay) => { if (alive) setLayout({ graph, lay, failed: false }); },
      // Never a blank canvas: a failed ELK layout falls back to a plain grid (edges then drawn straight).
      () => { if (alive) setLayout({ graph, lay: simpleReleaseLayout(graph.nodes, sizes), failed: true }); },
    );
    return () => { alive = false; };
  }, [graph, specs, sizes]);
  const lay = layout?.graph === graph ? layout.lay : null;
  const layoutFailed = layout?.graph === graph && layout.failed;

  const toggle = useCallback((pkg: string) => onSelectPackage(pkg === selectedPackage ? null : pkg), [onSelectPackage, selectedPackage]);

  // Nodes in visual order (layered block, then the grid), so the tab order follows what the user sees.
  const nodes: ReleaseFlowNode[] = useMemo(() => {
    if (!lay) return [];
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    return lay.order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])).map((n) => ({
    id: n.id,
    type: "releasePackage" as const,
    position: lay.pos[n.id] ?? { x: 0, y: 0 },
    ...sizes[n.id],
    draggable: false,
    selectable: false,
    focusable: false,
    connectable: false,
    // Not selectable/draggable nodes get `pointer-events: none` from React Flow: our own button handles the
    // pointer (affected/new) and the title tooltip (all).
    style: { pointerEvents: "all" as const },
    data: { node: n, selected: n.package === selectedPackage },
    }));
  }, [graph, lay, sizes, selectedPackage]);

  const selectedId = selectedPackage ? `pkg:${selectedPackage}` : null;
  const edges: ReleaseFlowEdge[] = useMemo(() => specs.map((s) => {
    const look = edgeLook(s.family, tokens);
    const touched = !!selectedId && (s.source === selectedId || s.target === selectedId);
    const title = edgeTitle(s);
    return {
      id: s.id, source: s.source, target: s.target, type: "releaseEdge" as const,
      selectable: false, focusable: false, ariaLabel: title,
      markerEnd: { type: MarkerType.ArrowClosed, color: look.color, width: 18, height: 18 },
      style: { stroke: look.color, strokeDasharray: look.dash, strokeWidth: touched ? 2.6 : 1.6, opacity: selectedId && !touched ? 0.35 : 1 },
      data: { route: lay?.routes[s.id] ?? null, title, count: s.count, labelFill: tokens.ink, labelBg: tokens.surface },
    };
  }), [specs, tokens, selectedId, lay]);

  // Fit once React Flow has measured the laid-out nodes (on load and on every new result).
  const initialized = useNodesInitialized();
  useEffect(() => {
    if (!initialized || !lay) return;
    const id = requestAnimationFrame(() => { rf.fitView(FIT).catch(() => {}); });
    return () => cancelAnimationFrame(id);
  }, [lay, initialized, rf]);

  // Hidden (Graph tab or the whole view) = zero size; fit again when it becomes visible.
  const box = useRef<HTMLDivElement>(null);
  const hasNodes = graph.nodes.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let wasEmpty = el.clientWidth === 0 || el.clientHeight === 0;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      const empty = el.clientWidth === 0 || el.clientHeight === 0;
      if (wasEmpty && !empty) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => { rf.fitView(FIT).catch(() => {}); });
      }
      wasEmpty = empty;
    });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); };
  }, [rf, hasNodes]);

  if (!hasNodes) {
    return (
      <p role="status" className="p-3 text-xs text-muted">
        No pool packages to show: none of the pool tickets has entities in this instance.
      </p>
    );
  }

  return (
    <ReleaseGraphActions.Provider value={toggle}>
      <div className="flex h-full min-h-0 flex-col" data-testid="release-graph">
        {layoutFailed && (
          <p role="status" className="border-b border-line px-3 py-1 text-[11px] text-amber-300">
            Graph layout failed - showing a simple layout
          </p>
        )}
        <div ref={box} className="relative min-h-0 flex-1">
          <ReactFlow
            // Own id: React Flow derives its description element ids from it; the explorer graph uses the default.
            id="release-flow"
            nodes={nodes} edges={edges} nodeTypes={releaseNodeTypes} edgeTypes={releaseEdgeTypes} ariaLabelConfig={ARIA}
            className={theme.scheme} minZoom={0.1} maxZoom={2} fitView fitViewOptions={FIT}
            nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false}
            elementsSelectable={false} deleteKeyCode={null} zoomOnDoubleClick={false}
            proOptions={{ hideAttribution: true }}
            onPaneClick={() => onSelectPackage(null)}
            aria-label={`Release graph of ${result.ticket}`}
          >
            <Background color={tokens.dots} gap={20} />
            <Controls position="top-right" showInteractive={false} />
          </ReactFlow>
        </div>
        <ReleaseLegend />
      </div>
    </ReleaseGraphActions.Provider>
  );
}

/** Package graph of a release check: every pool package (affected ones highlighted), new-ticket packages, edges. */
export default function ReleaseGraph(props: ReleaseGraphProps) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}
