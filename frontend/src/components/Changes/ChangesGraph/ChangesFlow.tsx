import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, Controls, MarkerType, ReactFlow, ReactFlowProvider, useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useTheme } from "../../../theme/themeStore";
import { releaseEdgeTypes, type ReleaseFlowEdge } from "../../ReleaseCheck/ReleaseGraphEdge";
import { ChangeGraphActionsContext, changeNodeTypes, type ChangeFlowNode } from "./ChangeNodes";
import { absoluteRect, layoutBounds, layoutChanges, simpleChangeLayout, viewportFor, type ChangeLayout } from "./layout";
import { edgeCount, edgeTitle, type ChangeModel, type GraphMode } from "./model";

export interface ChangesFlowProps {
  model: ChangeModel;
  mode: GraphMode;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onToggle: (pkg: string) => void;
  /** Node to bring into view once it is laid out (`n` changes on every request). */
  focus: { id: string; n: number } | null;
  /** Accessible name of the canvas. */
  label: string;
}

const FIT = { padding: 0.15, duration: 200, maxZoom: 1.2 };

/** Screen-reader texts of React Flow, worded for this graph (its defaults talk about moving and deleting). */
const ARIA = {
  "node.a11yDescription.default": "Changed packages and entities: press Enter or Space on a package to show or hide its changed entities.",
  "node.a11yDescription.keyboardDisabled": "Changed packages and entities: press Enter or Space on a package to show or hide its changed entities.",
  "edge.a11yDescription.default": "Arrow from the using item to the used item; dependencies come from the last scan.",
};

function Inner({ model: wanted, mode, selectedId, onSelect, onToggle, focus, label }: ChangesFlowProps) {
  const theme = useTheme();
  const { tokens } = theme;
  const rf = useReactFlow();

  // Positions belong to one model; a newer one shows nothing stale (its own layout replaces them).
  const [layout, setLayout] = useState<{ model: ChangeModel; lay: ChangeLayout; failed: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    layoutChanges(wanted.nodes, wanted.edges).then(
      (lay) => { if (alive) setLayout({ model: wanted, lay, failed: false }); },
      // Never a blank canvas: a failed ELK layout falls back to a plain grid (edges then drawn straight).
      () => { if (alive) setLayout({ model: wanted, lay: simpleChangeLayout(wanted.nodes), failed: true }); },
    );
    return () => { alive = false; };
  }, [wanted]);
  // The last laid-out model stays on screen until the wanted one is laid out (a few ms): the nodes are not
  // unmounted in between, so keyboard focus stays on a package that was just opened or closed.
  const model = layout?.model ?? null;
  const lay = layout?.lay ?? null;
  const layoutFailed = !!layout?.failed;

  const parentOf = useMemo(() => new Map((model?.nodes ?? []).map((n) => [n.id, n.parent])), [model]);

  // Nodes in visual order (each open package right before its entities), so the tab order follows the picture.
  const nodes: ChangeFlowNode[] = useMemo(() => {
    if (!lay || !model) return [];
    const byId = new Map(model.nodes.map((n) => [n.id, n]));
    return lay.order.flatMap((id) => {
      const n = byId.get(id);
      if (!n) return [];
      return [{
        id: n.id,
        type: n.kind === "package" ? "changePackage" as const : "changeEntity" as const,
        position: lay.pos[n.id] ?? { x: 0, y: 0 },
        ...(n.parent ? { parentId: n.parent, extent: "parent" as const } : {}),
        ...(lay.size[n.id] ?? { width: 160, height: 50 }),
        draggable: false,
        selectable: false,
        focusable: false,
        connectable: false,
        style: { pointerEvents: "all" as const },
        data: { spec: n, selected: n.id === selectedId, mode },
      }];
    });
  }, [model, lay, selectedId, mode]);

  const edges: ReleaseFlowEdge[] = useMemo(() => (model?.edges ?? []).map((e) => {
    const touches = (id: string) => !!selectedId && (id === selectedId || parentOf.get(id) === selectedId);
    const touched = touches(e.source) || touches(e.target);
    const title = edgeTitle(e);
    const color = tokens.accent;
    return {
      id: e.id, source: e.source, target: e.target, type: "releaseEdge" as const,
      selectable: false, focusable: false, ariaLabel: title, zIndex: 1,
      markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 },
      style: { stroke: color, strokeWidth: touched ? 2.6 : 1.6, opacity: selectedId && !touched ? 0.3 : 1 },
      data: { route: lay?.routes[e.id] ?? null, title, count: edgeCount(e), labelFill: tokens.ink, labelBg: tokens.surface },
    };
  }), [model, tokens, selectedId, lay, parentOf]);

  // Fit on every new layout, or zoom to the node of a pending focus request. The viewport is computed from the
  // layout (not from React Flow's measurements, which lag behind a package that just opened).
  const box = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ id: string; n: number } | null>(null);
  useEffect(() => { pendingFocus.current = focus; }, [focus]);
  const fit = useCallback((target: string | null, duration = 200) => {
    const el = box.current;
    if (!lay || !model || !el || el.clientWidth === 0 || el.clientHeight === 0) return;
    const r = target
      ? absoluteRect(lay, target, parentOf.get(target) ?? null)
      : layoutBounds(lay, model.nodes.filter((n) => !n.parent).map((n) => n.id));
    if (!r) return;
    void rf.setViewport(viewportFor(r, el.clientWidth, el.clientHeight, target ? 0.25 : 0.06, target ? 1.2 : FIT.maxZoom), { duration });
  }, [lay, model, parentOf, rf]);
  useEffect(() => {
    if (!lay) return;
    const id = requestAnimationFrame(() => {
      const f = pendingFocus.current;
      if (f && lay.pos[f.id]) {
        pendingFocus.current = null;
        // Keyboard focus stays where the request came from (the list); the node shows as selected.
        fit(f.id);
      } else {
        fit(null);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [lay, fit, focus]);

  // Hidden (the whole view kept mounted) = zero size; fit again when it becomes visible.
  const fitRef = useRef(fit);
  useEffect(() => { fitRef.current = fit; }, [fit]);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let wasEmpty = el.clientWidth === 0 || el.clientHeight === 0;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      const empty = el.clientWidth === 0 || el.clientHeight === 0;
      if (wasEmpty && !empty) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => fitRef.current(null, 0));
      }
      wasEmpty = empty;
    });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); };
  }, []);

  const actions = useMemo(() => ({
    select: (id: string) => onSelect(id === selectedId ? null : id),
    toggle: onToggle,
  }), [onSelect, onToggle, selectedId]);

  return (
    <ChangeGraphActionsContext.Provider value={actions}>
      <div className="flex h-full min-h-0 flex-col" data-testid="changes-graph">
        {layoutFailed && (
          <p role="status" className="border-b border-line px-3 py-1 text-[11px] text-amber-300">
            Graph layout failed - showing a simple layout
          </p>
        )}
        <div ref={box} className="relative min-h-0 flex-1">
          <ReactFlow
            // Own id: React Flow derives its description element ids from it (other graphs stay mounted too).
            id="changes-flow"
            nodes={nodes} edges={edges} nodeTypes={changeNodeTypes} edgeTypes={releaseEdgeTypes} ariaLabelConfig={ARIA}
            className={theme.scheme} minZoom={0.1} maxZoom={2} fitView fitViewOptions={FIT}
            nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false}
            elementsSelectable={false} deleteKeyCode={null} zoomOnDoubleClick={false}
            proOptions={{ hideAttribution: true }}
            onPaneClick={() => onSelect(null)}
            aria-label={label}
          >
            <Background color={tokens.dots} gap={20} />
            <Controls position="top-right" showInteractive={false} />
          </ReactFlow>
        </div>
      </div>
    </ChangeGraphActionsContext.Provider>
  );
}

/** React Flow canvas of the change graph (ELK layout, open packages as boxes around their entities). */
export default function ChangesFlow(props: ChangesFlowProps) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}
