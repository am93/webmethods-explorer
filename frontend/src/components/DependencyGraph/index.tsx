import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Background, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider, useNodesInitialized, useNodesState, useReactFlow,
  type Edge, type OnNodesChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useGraph } from "../../hooks/useGraph";
import { highlightSets, pkgName } from "../../stores/graphStore";
import type { GraphNode } from "../../api/graphTypes";
import { GraphActionsContext, nodeTypes, type Emphasis, type FlowNode } from "./GraphNodes";
import { EVIDENCE_META, edgeStyle, evidenceColor, evidenceOf } from "./graphStyle";
import { useTheme } from "../../theme/themeStore";
import Legend from "./Legend";
import { defaultSize } from "./layout";
import { fitWidth } from "./textFit";
import Toolbar from "./Toolbar";

export interface DependencyGraphProps {
  selection: string[];
  onSelectNode: (node: GraphNode) => void;
  /** Instance to query; optional only in mock mode. */
  instanceId?: string;
  mock?: boolean;
  /** Packages that count as reference packages besides the `pkg:` seeds (e.g. the packages of a ticket seed). */
  extraReferences?: string[];
}

/** `opener` is the node element focus returns to when the menu closes. */
interface Menu { node: GraphNode; x: number; y: number; opener: HTMLElement | null }

function Inner({ selection, onSelectNode, instanceId, mock, extraReferences }: DependencyGraphProps) {
  const g = useGraph({ instanceId, selection, mock, extraReferences });
  const theme = useTheme();
  const tokens = theme.tokens;
  const rf = useReactFlow();
  const [flowNodes, setFlowNodes, applyChanges] = useNodesState<FlowNode>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector("button")?.focus();
    // On window: Escape also works after focus left the menu (canvas drag, toolbar).
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      menu.opener?.focus();
      setMenu(null);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [menu]);
  const closeMenu = () => { menu?.opener?.focus(); setMenu(null); };
  const openMenu = (node: GraphNode, x: number, y: number, target: EventTarget) =>
    setMenu({ node, x, y, opener: (target as Element).closest<HTMLElement>(".react-flow__node") });
  /** Keyboard way in: the menu key, or Shift+F10 (Mac keyboards have no menu key). */
  const onGraphKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
    const el = (e.target as Element).closest<HTMLElement>(".react-flow__node");
    const node = g.nodes.find((n) => n.id === el?.dataset.id);
    if (!el || !node) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    openMenu(node, r.left + 8, r.top + 8, el);
  };
  const onMenuKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Tab") {
      e.preventDefault();
      return closeMenu();
    }
    const items = [...menuRef.current!.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: -1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    items.at(next % items.length)?.focus();
  };
  const manual = useRef<Record<string, { x: number; y: number }>>({});
  const [legend, setLegend] = useState(true);

  const hl = useMemo(() => highlightSets(g.edges, selectedIds), [g.edges, selectedIds]);
  const emphasisOf = useCallback((id: string): Emphasis => {
    if (selectedIds.length === 0) return "none";
    if (selectedIds.includes(id)) return "selected";
    if (hl.upstream.has(id)) return "upstream";
    if (hl.downstream.has(id)) return "downstream";
    return "dim";
  }, [selectedIds, hl]);

  /** Reference packages (package seeds and ticket packages) and reference entities (the asset ids the user added). */
  const isReference = useCallback((n: GraphNode) =>
    n.kind === "package" ? g.references.includes(pkgName(n)) : n.kind === "asset" && !!n.asset_id && g.referenceAssets.has(n.asset_id),
  [g.references, g.referenceAssets]);

  const sizeOf = useCallback((n: GraphNode, prev?: FlowNode) => {
    const s = g.sizesRef.current[n.id] ?? (prev?.width && prev?.height ? { width: prev.width, height: prev.height } : defaultSize(n));
    return { width: s.width, height: s.height };
  }, [g.sizesRef]);

  // Sync server graph + layout into React Flow nodes, preserving measurement and manual drags.
  useEffect(() => {
    const dir = g.layoutDir;
    setFlowNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return g.nodes.map((n) => ({
        ...old.get(n.id),
        id: n.id,
        type: n.kind,
        position: manual.current[n.id] ?? g.positions[n.id] ?? old.get(n.id)?.position ?? { x: 0, y: 0 },
        ...sizeOf(n, old.get(n.id)),
        selected: selectedIds.includes(n.id),
        data: { node: n, emphasis: emphasisOf(n.id), dir, reference: isReference(n) },
      }));
    });
  }, [g.nodes, g.positions, g.layoutDir, isReference, selectedIds, emphasisOf, setFlowNodes, sizeOf]);

  // Fresh layout (reset / direction change) discards manual positions.
  useEffect(() => { manual.current = {}; }, [g.layoutDir, g.state.filters, g.state.direction]);
  // Fit AFTER React Flow has measured the nodes (fitting earlier frames stale/unsized nodes).
  const initialized = useNodesInitialized();
  useEffect(() => {
    if (!initialized || g.keepViewRef.current) return;
    const id = requestAnimationFrame(() => { rf.fitView({ duration: 200, padding: 0.15 }).catch(() => {}); });
    return () => cancelAnimationFrame(id);
  }, [g.positions, initialized, rf, g.keepViewRef]);

  const onNodesChange: OnNodesChange<FlowNode> = useCallback((changes) => {
    for (const c of changes) {
      if (c.type === "position" && c.position) manual.current[c.id] = c.position;
      if (c.type === "dimensions" && c.setAttributes && c.dimensions) g.sizesRef.current[c.id] = { width: c.dimensions.width, height: c.dimensions.height };
    }
    applyChanges(changes);
  }, [applyChanges, g.sizesRef]);

  const edges: Edge[] = useMemo(() => g.edges.map((e) => {
    const touched = selectedIds.length > 0 && (
      (selectedIds.includes(e.source) || hl.upstream.has(e.source)) && (selectedIds.includes(e.target) || hl.upstream.has(e.target)) ||
      (selectedIds.includes(e.source) || hl.downstream.has(e.source)) && (selectedIds.includes(e.target) || hl.downstream.has(e.target)));
    if (e.synthetic) {
      const member = e.synthetic === "member";
      return {
        id: e.id, source: e.source, target: e.target, type: member ? "smoothstep" : "default",
        selectable: false, focusable: false,
        markerEnd: member ? undefined : { type: MarkerType.ArrowClosed, color: tokens.edgeStructure, width: 12, height: 12 },
        style: { stroke: tokens.edgeStructure, strokeWidth: member ? 1.1 : 1.6, strokeDasharray: member ? "2 4" : undefined,
                 opacity: selectedIds.length > 0 && !touched ? 0.2 : member ? 0.8 : 1 },
        data: { evidence: "structure" },
      };
    }
    const color = evidenceColor(evidenceOf(e), tokens);
    return {
      id: e.id, source: e.source, target: e.target, type: "default",
      selected: e.id === selectedEdge,
      label: e.count > 1 ? `${e.count}` : undefined,
      labelStyle: { fill: tokens.muted, fontSize: 10 },
      labelBgStyle: { fill: tokens.surface },
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
      style: edgeStyle(e, { dim: selectedIds.length > 0 && !touched, hot: touched, selected: e.id === selectedEdge, tokens }),
      data: { evidence: evidenceOf(e) },
    };
  }), [g.edges, selectedIds, hl, selectedEdge, tokens]);

  const actions = useMemo(() => ({
    togglePackage: g.toggleRelated,
  }), [g.toggleRelated]);

  const knownPackages = useMemo(
    () => [...new Set(g.nodes.filter((n) => n.package).map((n) => n.package))].sort(),
    [g.nodes],
  );
  const edgeInfo = g.edges.find((e) => e.id === selectedEdge);
  const anchored = (node: GraphNode, dir: "outgoing" | "incoming") =>
    g.state.related.some((r) => r.anchor === pkgName(node) && r.direction === dir);
  const menuItems = (node: GraphNode): [string, () => void][] =>
    node.kind === "package"
      ? [
          ["Expand outgoing", () => void g.expandRelated(node, "outgoing")],
          ...(anchored(node, "outgoing") ? [["Collapse outgoing", () => g.collapseRelated(pkgName(node), "outgoing")] as [string, () => void]] : []),
          ["Expand incoming", () => void g.expandRelated(node, "incoming")],
          ...(anchored(node, "incoming") ? [["Collapse incoming", () => g.collapseRelated(pkgName(node), "incoming")] as [string, () => void]] : []),
          [node.expanded ? "Hide all assets" : "Show all assets", () => (node.expanded ? g.collapsePackage : g.expandPackage)(pkgName(node))],
        ]
      : [
          ["Expand outgoing", () => void g.expandNeighbors(node, "outgoing")],
          ["Expand incoming", () => void g.expandNeighbors(node, "incoming")],
        ];

  if (!g.ready) {
    return <div className="grid h-full place-items-center p-6 text-sm text-muted">Select a package or asset to view its dependency graph.</div>;
  }

  return (
    <GraphActionsContext.Provider value={actions}>
      <div className="flex h-full min-h-0 flex-col" data-testid="dependency-graph">
        <Toolbar
          direction={g.state.direction} layoutDir={g.layoutDir} depth={g.state.depth} filters={g.state.filters}
          packages={knownPackages}
          onFit={() => rf.fitView({ duration: 200, padding: 0.15 })}
          onRelayout={() => { manual.current = {}; g.relayout(); }}
          onFitText={() => {
            for (const n of g.nodes) {
              const prev = g.sizesRef.current[n.id] ?? defaultSize(n);
              g.sizesRef.current[n.id] = { width: fitWidth(n, { reference: isReference(n) }), height: prev.height };
            }
            manual.current = {};
            setFlowNodes((prev) => prev.map((fn) => ({ ...fn, ...sizeOf(fn.data.node, fn) })));
            g.relayout();
          }}
          onReset={() => { manual.current = {}; setSelectedIds([]); setSelectedEdge(null); g.reset(); }}
          onLayoutDir={g.setLayoutDir} onDirection={g.setDirection} onDepth={g.setDepth}
          onExpandAll={g.expandAll} onFilters={g.setFilters}
        />
        <div className="relative min-h-0 flex-1" onKeyDown={onGraphKeyDown}>
          <ReactFlow
            nodes={flowNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
            className={theme.scheme} minZoom={0.1} maxZoom={2} fitView proOptions={{ hideAttribution: true }}
            multiSelectionKeyCode={["Meta", "Control", "Shift"]}
            onSelectionChange={({ nodes }) => setSelectedIds((prev) => {
              const next = nodes.map((n) => n.id);
              return prev.length === next.length && prev.every((x, i) => x === next[i]) ? prev : next;
            })}
            onNodeClick={(_, n) => { setSelectedEdge(null); setMenu(null); onSelectNode((n as FlowNode).data.node); }}
            onNodeDoubleClick={(_, n) => {
              const node = (n as FlowNode).data.node;
              if (node.kind === "package" && node.expandable) g.toggleRelated(node);
            }}
            onNodeContextMenu={(ev, n) => { ev.preventDefault(); openMenu((n as FlowNode).data.node, ev.clientX, ev.clientY, ev.target); }}
            onEdgeClick={(_, e) => setSelectedEdge(e.id)}
            onPaneClick={() => { setMenu(null); setSelectedEdge(null); }}
          >
            <Background color={tokens.dots} gap={20} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable className="!bg-panel" maskColor={tokens.minimapMask} nodeColor={tokens.minimapNode} />
          </ReactFlow>
          <div className="pointer-events-none absolute right-2 top-2 z-10 flex flex-col items-end gap-1 [&>*]:pointer-events-auto">
            <button className="rounded border border-line bg-panel px-2 py-0.5 text-[11px] text-muted hover:text-ink" onClick={() => setLegend((v) => !v)}>
              {legend ? "Hide legend" : "Legend"}
            </button>
            {legend && <Legend
              packages={g.nodes.filter((n) => n.kind !== "unresolved").map((n) => (n.kind === "package" ? pkgName(n) : n.package))}
              referenceEntities={g.nodes.some((n) => n.kind === "asset" && isReference(n))}
            />}
          </div>
          <div className="pointer-events-none absolute bottom-2 left-12 z-10 flex gap-2 text-[11px]">
            {g.loading && <span className="rounded bg-panel px-2 py-0.5 text-muted">Loading...</span>}
            {g.error && <span role="alert" className="rounded bg-panel px-2 py-0.5 text-red-300">{g.error}</span>}
            {g.fallback && (
              <span role="status" className="rounded bg-panel px-2 py-0.5 text-amber-300">
                {g.fallback === "failed"
                  ? "Graph layout failed - showing a simple layout"
                  : "Large graph: shown in a simple grid (the full layout would be too slow). Narrow filters or depth to get it."}
              </span>
            )}
            {g.truncated && <span className="rounded bg-panel px-2 py-0.5 text-amber-300">Truncated at node limit; narrow filters or depth.</span>}
            {!g.loading && !g.error && g.nodes.length === 0 && <span className="rounded bg-panel px-2 py-0.5 text-muted">No dependencies found.</span>}
          </div>
          {edgeInfo && (
            <div className="absolute bottom-2 right-2 z-10 w-64 rounded-md border border-line bg-panel p-2 text-[11px]" data-testid="edge-info">
              <div className="mb-1 font-medium">{edgeInfo.relationship_type} <span className="text-muted">x{edgeInfo.count}</span></div>
              <div className="text-muted">Evidence: {EVIDENCE_META[evidenceOf(edgeInfo)].label}</div>
              <div className="text-muted">Resolution: {edgeInfo.resolution_status}</div>
              <div className="truncate text-muted">Methods: {edgeInfo.discovery_methods.join(", ") || "-"}</div>
            </div>
          )}
          {menu && (
            <ul role="menu" aria-label="Node actions" ref={menuRef} onKeyDown={onMenuKeyDown} onContextMenu={(e) => e.preventDefault()} className="fixed z-50 w-48 rounded-md border border-line bg-panel py-1 text-xs shadow-xl" style={{ left: menu.x, top: menu.y }}>
              {menuItems(menu.node).map(([label, fn]) => (
                <li key={label}>
                  <button role="menuitem" className="w-full px-3 py-1 text-left hover:bg-line"
                    onClick={() => { closeMenu(); fn(); }}>{label}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </GraphActionsContext.Provider>
  );
}

export default function DependencyGraph(props: DependencyGraphProps) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}

export { default as Legend } from "./Legend";
export { mockGraph } from "./mock";
