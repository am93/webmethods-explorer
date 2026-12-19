import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, Controls, MarkerType, ReactFlow, ReactFlowProvider, useNodesInitialized, useReactFlow, type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { ReleaseCheckOut } from "../../api/releaseTypes";
import { useTheme } from "../../theme/themeStore";
import { KIND_LABEL } from "./findings";
import { aggregateEdges, edgeLook, layoutReleaseGraph, NODE_H, nodeWidth, type Point, type Size } from "./graphLayout";
import { ReleaseGraphActions, releaseNodeTypes, type ReleaseFlowNode } from "./ReleaseGraphNode";
import ReleaseLegend from "./ReleaseLegend";

export interface ReleaseGraphProps {
  result: ReleaseCheckOut;
  /** Shared with the result list: the list filters by it, the graph marks the node. */
  selectedPackage: string | null;
  onSelectPackage: (pkg: string | null) => void;
}

const FIT = { padding: 0.15, duration: 200, maxZoom: 1.2 };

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
  const [layout, setLayout] = useState<{ graph: ReleaseCheckOut["graph"]; pos: Record<string, Point> } | null>(null);
  useEffect(() => {
    let alive = true;
    void layoutReleaseGraph(graph.nodes, specs, sizes).then((pos) => { if (alive) setLayout({ graph, pos }); });
    return () => { alive = false; };
  }, [graph, specs, sizes]);
  const pos = layout?.graph === graph ? layout.pos : null;

  const toggle = useCallback((pkg: string) => onSelectPackage(pkg === selectedPackage ? null : pkg), [onSelectPackage, selectedPackage]);

  const nodes: ReleaseFlowNode[] = useMemo(() => (pos ? graph.nodes.map((n) => ({
    id: n.id,
    type: "releasePackage" as const,
    position: pos[n.id] ?? { x: 0, y: 0 },
    ...sizes[n.id],
    draggable: false,
    selectable: false,
    focusable: false,
    connectable: false,
    // Not selectable/draggable nodes get `pointer-events: none` from React Flow: our own button handles the
    // pointer (affected/new) and the title tooltip (all).
    style: { pointerEvents: "all" as const },
    data: { node: n, selected: n.package === selectedPackage },
  })) : []), [graph, pos, sizes, selectedPackage]);

  const selectedId = selectedPackage ? `pkg:${selectedPackage}` : null;
  const edges: Edge[] = useMemo(() => specs.map((s) => {
    const look = edgeLook(s.family, tokens);
    const touched = !!selectedId && (s.source === selectedId || s.target === selectedId);
    return {
      id: s.id, source: s.source, target: s.target, type: "default",
      selectable: false, focusable: false,
      label: String(s.count),
      labelStyle: { fill: tokens.ink, fontSize: 10, fontWeight: 600 },
      labelBgStyle: { fill: tokens.surface },
      labelBgPadding: [4, 2] as [number, number],
      markerEnd: { type: MarkerType.ArrowClosed, color: look.color, width: 18, height: 18 },
      style: { stroke: look.color, strokeDasharray: look.dash, strokeWidth: touched ? 2.6 : 1.6, opacity: selectedId && !touched ? 0.35 : 1 },
      data: { family: s.family, kinds: s.kinds, title: s.kinds.map((k) => KIND_LABEL[k]).join(", ") },
    };
  }), [specs, tokens, selectedId]);

  // Fit once React Flow has measured the laid-out nodes (on load and on every new result).
  const initialized = useNodesInitialized();
  useEffect(() => {
    if (!initialized || !pos) return;
    const id = requestAnimationFrame(() => { rf.fitView(FIT).catch(() => {}); });
    return () => cancelAnimationFrame(id);
  }, [pos, initialized, rf]);

  // Hidden (Graph tab or the whole view) = zero size; fit again when it becomes visible.
  const box = useRef<HTMLDivElement>(null);
  const hasNodes = graph.nodes.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let wasEmpty = el.clientWidth === 0 || el.clientHeight === 0;
    const ro = new ResizeObserver(() => {
      const empty = el.clientWidth === 0 || el.clientHeight === 0;
      if (wasEmpty && !empty) requestAnimationFrame(() => { rf.fitView(FIT).catch(() => {}); });
      wasEmpty = empty;
    });
    ro.observe(el);
    return () => ro.disconnect();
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
        <div ref={box} className="relative min-h-0 flex-1">
          <ReactFlow
            nodes={nodes} edges={edges} nodeTypes={releaseNodeTypes}
            className={theme.scheme} minZoom={0.1} maxZoom={2} fitView fitViewOptions={FIT}
            nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false}
            elementsSelectable={false} deleteKeyCode={null} zoomOnDoubleClick={false}
            proOptions={{ hideAttribution: true }}
            onPaneClick={() => onSelectPackage(null)}
            aria-label={`Release graph of ${result.ticket}`}
          >
            <Background color={tokens.dots} gap={20} />
            <Controls showInteractive={false} />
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
