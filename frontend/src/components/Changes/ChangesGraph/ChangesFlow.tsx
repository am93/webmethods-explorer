import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, Controls, MarkerType, ReactFlow, ReactFlowProvider, useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useTheme } from "../../../theme/themeStore";
import { releaseEdgeTypes, type ReleaseFlowEdge } from "../../ReleaseCheck/ReleaseGraphEdge";
import { ChangeGraphActionsContext, changeNodeTypes, type ChangeFlowNode } from "./ChangeNodes";
import {
  absoluteRect, fitsElk, layoutBounds, layoutChanges, simpleChangeLayout, viewportFor, type ChangeLayout,
} from "./layout";
import { edgeCount, edgeTitle, type ChangeModel, type GraphMode } from "./model";

export interface ChangesFlowProps {
  model: ChangeModel;
  mode: GraphMode;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onToggle: (pkg: string) => void;
  /** Open an entity (asset id of the last scan) in the explorer. */
  onOpen: (assetId: string) => void;
  /** Node to bring into view once it is laid out (`n` changes on every request). */
  focus: { id: string; n: number } | null;
  /**
   * The whole graph is fitted into view on the first layout after this changes (new result, other mode, expand
   * or collapse all); opening or closing one package keeps the user's pan and zoom.
   */
  fitKey: number;
  /** Accessible name of the canvas. */
  label: string;
}

const MAX_ZOOM = 1.2;
/** Quick toggles within this time start one layout, not one per click (ELK blocks the main thread while it runs). */
const LAYOUT_DELAY_MS = 30;

/** Screen-reader texts of React Flow, worded for this graph (its defaults talk about moving and deleting). */
const DESCRIPTION = "Changed packages and entities. On a package, Enter or Space shows or hides its changed entities; "
  + "select a package through the Changed items list. On an entity, Enter or Space selects it; double-click opens it in the explorer.";
const ARIA = {
  "node.a11yDescription.default": DESCRIPTION,
  "node.a11yDescription.keyboardDisabled": DESCRIPTION,
  "edge.a11yDescription.default": "Arrow from the using item to the used item; dependencies come from the last scan.",
};

interface Laid { model: ChangeModel; lay: ChangeLayout; fitKey: number; failed: boolean; simple: boolean }

function Inner({ model: wanted, mode, selectedId, onSelect, onToggle, onOpen, focus, fitKey, label }: ChangesFlowProps) {
  const theme = useTheme();
  const { tokens } = theme;
  const rf = useReactFlow();

  // Layout of the wanted model: ELK when it is small enough, else the linear simple layout. Started after a short
  // delay, so a superseded request (quick toggles) never starts; a superseded run's result is ignored.
  const [layout, setLayout] = useState<Laid | null>(null);
  useEffect(() => {
    let alive = true;
    const big = !fitsElk(wanted.nodes, wanted.edges);
    const timer = setTimeout(() => {
      const simple = (failed: boolean) => {
        if (alive) setLayout({ model: wanted, lay: simpleChangeLayout(wanted.nodes), fitKey, failed, simple: !failed });
      };
      if (big) {
        simple(false);
        return;
      }
      layoutChanges(wanted.nodes, wanted.edges).then(
        (lay) => { if (alive) setLayout({ model: wanted, lay, fitKey, failed: false, simple: false }); },
        // Never a blank canvas: a failed ELK layout falls back to the simple layout.
        () => simple(true),
      );
    }, big ? 0 : LAYOUT_DELAY_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [wanted, fitKey]);
  // The last laid-out model stays on screen until the wanted one is laid out: the nodes are not unmounted in
  // between, so keyboard focus stays on a package that was just opened or closed.
  const model = layout?.model ?? null;
  const lay = layout?.lay ?? null;
  const many = (model?.nodes.length ?? 0) > 150;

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

  // The viewport is computed from the layout (not from React Flow's measurements, which lag behind a package that
  // just opened).
  const box = useRef<HTMLDivElement>(null);
  const fit = useCallback((l: Laid, target: string | null, duration = 200) => {
    const el = box.current;
    if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
    const r = target
      ? absoluteRect(l.lay, target, l.model.nodes.find((n) => n.id === target)?.parent ?? null)
      : layoutBounds(l.lay, l.model.nodes.filter((n) => !n.parent).map((n) => n.id));
    if (!r) return;
    void rf.setViewport(viewportFor(r, el.clientWidth, el.clientHeight, target ? 0.25 : 0.06, MAX_ZOOM, 0.05), { duration });
  }, [rf]);

  // On a new layout: fit everything when its fit key is new; zoom to a pending focus request once a layout of the
  // current model has it (a request whose node is not in that layout is dropped, never replayed later).
  const fitted = useRef<number | null>(null);
  const pendingFocus = useRef<{ id: string; n: number } | null>(null);
  useEffect(() => { pendingFocus.current = focus; }, [focus]);
  const wantedRef = useRef(wanted);
  useEffect(() => { wantedRef.current = wanted; }, [wanted]);
  useEffect(() => {
    if (!layout) return;
    const id = requestAnimationFrame(() => {
      const f = pendingFocus.current;
      const current = layout.model === wantedRef.current;
      if (f && current) {
        pendingFocus.current = null;
        if (layout.lay.pos[f.id]) {
          fitted.current = layout.fitKey;
          fit(layout, f.id);
          return;
        }
      }
      if (fitted.current !== layout.fitKey) {
        fitted.current = layout.fitKey;
        fit(layout, null);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [layout, fit, focus]);

  // Hidden (the whole view kept mounted) = zero size; fit again when it becomes visible.
  const layoutRef = useRef(layout);
  useEffect(() => { layoutRef.current = layout; }, [layout]);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let wasEmpty = el.clientWidth === 0 || el.clientHeight === 0;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      const empty = el.clientWidth === 0 || el.clientHeight === 0;
      if (wasEmpty && !empty) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => { if (layoutRef.current) fit(layoutRef.current, null, 0); });
      }
      wasEmpty = empty;
    });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(frame); };
  }, [fit]);

  const actions = useMemo(() => ({
    select: (id: string) => onSelect(id === selectedId ? null : id),
    toggle: onToggle,
    open: onOpen,
  }), [onSelect, onToggle, onOpen, selectedId]);

  return (
    <ChangeGraphActionsContext.Provider value={actions}>
      <div className="flex h-full min-h-0 flex-col" data-testid="changes-graph">
        {layout?.failed && (
          <p role="status" className="border-b border-line px-3 py-1 text-[11px] text-amber-300">
            Graph layout failed - showing a simple layout
          </p>
        )}
        {layout?.simple && (
          <p role="status" className="border-b border-line px-3 py-1 text-[11px] text-muted">
            {layout.model.nodes.length} boxes and {layout.model.edges.length} arrows: shown in a simple grid with straight
            arrows (the full layout would be too slow). Close packages to get the full layout.
          </p>
        )}
        <div ref={box} className="relative min-h-0 flex-1">
          <ReactFlow
            // Own id: React Flow derives its description element ids from it (other graphs stay mounted too).
            id="changes-flow"
            nodes={nodes} edges={edges} nodeTypes={changeNodeTypes} edgeTypes={releaseEdgeTypes} ariaLabelConfig={ARIA}
            className={theme.scheme} minZoom={0.05} maxZoom={2}
            onlyRenderVisibleElements={many}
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
