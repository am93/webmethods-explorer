import { useEffect, useRef, useState } from "react";
import AppLayout from "./components/Layout/AppLayout";
import PackageBrowser from "./components/PackageTree";
import EntityDetails from "./components/EntityDetails";
import DependencyGraph from "./components/DependencyGraph";
import { Eraser } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { inventoryApi } from "./api/inventoryApi";
import { inventoryKeys } from "./hooks/useInventory";
import { applyAddRequest, emptySeeds, selectionFor, withPackages, type GraphSeeds, type GraphView } from "./stores/graphSeeds";
import { pkgName } from "./stores/graphStore";
import { selectionStore, useSelection } from "./stores/selectionStore";
import { useThemeSync } from "./theme/themeStore";

const params = new URLSearchParams(window.location.search);
const MOCK = params.has("mockGraph") || params.has("mockInventory");

/** Accumulates "add to graph" requests and lets the user switch between package and asset level. */
function GraphPane() {
  const qc = useQueryClient();
  const instanceId = useSelection((s) => s.instanceId);
  const addRequest = useSelection((s) => s.addRequest);
  const [seeds, setSeeds] = useState<GraphSeeds>(emptySeeds);
  const lastNonce = useRef(0);

  useEffect(() => {
    if (!addRequest || addRequest.nonce === lastNonce.current) return;
    lastNonce.current = addRequest.nonce;
    setSeeds((prev) => applyAddRequest(prev, addRequest.assetIds));
    // Assets added at asset level also seed the package view with their packages (capped lookups).
    const assetIds = addRequest.assetIds.filter((i) => !i.startsWith("pkg:")).slice(0, 50);
    if (!assetIds.length) return;
    void Promise.all(
      assetIds.map((id) => qc.fetchQuery({ queryKey: inventoryKeys.asset(id), queryFn: () => inventoryApi.asset(id) }).catch(() => null)),
    ).then((list) => {
      const names = list.flatMap((a) => (a ? [a.package_name] : []));
      if (names.length) setSeeds((prev) => withPackages(prev, names));
    });
  }, [addRequest, qc]);

  useEffect(() => setSeeds(emptySeeds), [instanceId]);

  const selection = selectionFor(seeds);
  const empty = selection.length === 0;
  const tab = (v: GraphView, label: string, count: number) => (
    <button
      role="tab"
      aria-selected={seeds.view === v}
      onClick={() => setSeeds((p) => ({ ...p, view: v }))}
      className={`rounded px-2 py-0.5 ${seeds.view === v ? "bg-accent/25 text-ink" : "text-muted hover:bg-line hover:text-ink"}`}
    >
      {label} <span className="text-[10px]">{count}</span>
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label="Graph level" className="flex items-center gap-1 border-b border-line px-2 py-1 text-xs">
        <span className="mr-1 text-muted">View</span>
        {tab("package", "By package", seeds.packages.length)}
        {tab("asset", "By asset", seeds.assets.length)}
        <button
          onClick={() => setSeeds(emptySeeds)}
          disabled={seeds.packages.length === 0 && seeds.assets.length === 0}
          title="Remove everything from the graph (both views)"
          className="ml-2 flex items-center gap-1 rounded px-2 py-0.5 text-muted hover:bg-line hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
        >
          <Eraser size={12} aria-hidden /> Clear graph
        </button>
        <span className="ml-2 truncate text-[11px] text-muted">
          {seeds.view === "package"
            ? "One box per package; lines are aggregated dependencies (both directions)."
            : "One box per asset."}
        </span>
      </div>
      <div className="min-h-0 flex-1">
        {empty && !MOCK ? (
          <div className="p-4 text-sm text-muted">
            {seeds.view === "package"
              ? "Right-click a package and choose \u201cAdd package to graph\u201d. It is shown with the packages it depends on and the packages that depend on it."
              : "Add assets from the tree (double-click, or right-click \u2192 Add to graph)."}
          </div>
        ) : (
          <DependencyGraph
            selection={selection}
            instanceId={instanceId ?? undefined}
            mock={MOCK}
            onSelectNode={(n) => {
              if (n.asset_id) selectionStore.focusAsset(n.asset_id);
              else if (n.kind === "package") selectionStore.setActivePackage(pkgName(n));
            }}
          />
        )}
      </div>
    </div>
  );
}

export default function App() {
  useThemeSync();
  return <AppLayout browser={<PackageBrowser />} graph={<GraphPane />} details={<EntityDetails />} />;
}
