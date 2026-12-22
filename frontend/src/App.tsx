import { useEffect, useMemo, useRef, useState } from "react";
import AppLayout from "./components/Layout/AppLayout";
import PackageBrowser from "./components/PackageTree";
import EntityDetails from "./components/EntityDetails";
import DependencyGraph from "./components/DependencyGraph";
import { useAppViewProps } from "./components/ReleaseCheck/appView";
import { Eraser } from "lucide-react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { inventoryApi } from "./api/inventoryApi";
import { inventoryKeys } from "./hooks/useInventory";
import {
  applyAddRequest, emptySeeds, isTicketSeed, packageSeedCount, seedLabels, selectionFor, withPackages, type GraphSeeds, type GraphView,
} from "./stores/graphSeeds";
import { pkgName } from "./stores/graphStore";
import { selectionStore, useSelection } from "./stores/selectionStore";
import { useThemeSync } from "./theme/themeStore";
import TipOfTheDay from "./components/Tips/TipOfTheDay";
import StoppedScreen from "./components/Shutdown/StoppedScreen";
import { useStopped } from "./components/Shutdown/shutdownStore";

const params = new URLSearchParams(window.location.search);
const MOCK = params.has("mockGraph") || params.has("mockInventory");

/** Accumulates "add to graph" requests and lets the user switch between package and asset level. */
function GraphPane() {
  const qc = useQueryClient();
  const instanceId = useSelection((s) => s.instanceId);
  const addRequest = useSelection((s) => s.addRequest);
  const [seeds, setSeeds] = useState<GraphSeeds>(emptySeeds);
  const lastNonce = useRef(0);
  const ticketsRef = useRef<{ instanceId: string | null; tickets: string[] }>({ instanceId, tickets: [] });
  ticketsRef.current = { instanceId, tickets: seeds.tickets };

  useEffect(() => {
    if (!addRequest || addRequest.nonce === lastNonce.current) return;
    lastNonce.current = addRequest.nonce;
    setSeeds((prev) => applyAddRequest(prev, addRequest.assetIds));
    // Assets added at asset level also seed the package view with their packages (capped lookups).
    const assetIds = addRequest.assetIds.filter((i) => !i.startsWith("pkg:") && !isTicketSeed(i)).slice(0, 50);
    if (!assetIds.length) return;
    const { instanceId: iid, tickets } = ticketsRef.current;
    void Promise.all([
      Promise.all(
        assetIds.map((id) => qc.fetchQuery({ queryKey: inventoryKeys.asset(id), queryFn: () => inventoryApi.asset(id) }).catch(() => null)),
      ),
      // Packages already on the graph through a ticket are not added as plain packages: that would lift the ticket's
      // restriction to its entities. An explicit "Add package to graph" (a `pkg:` seed) still does.
      Promise.all(
        (iid ? tickets : []).map((t) => qc.fetchQuery({
          queryKey: inventoryKeys.packages(iid!, t), queryFn: () => inventoryApi.listPackages(iid!, t),
        }).catch(() => null)),
      ),
    ]).then(([list, ticketPages]) => {
      const covered = new Set(ticketPages.flatMap((p) => p?.items.map((i) => i.name) ?? []));
      const names = list.flatMap((a) => (a && !covered.has(a.package_name) ? [a.package_name] : []));
      if (names.length) setSeeds((prev) => withPackages(prev, names));
    });
  }, [addRequest, qc]);

  useEffect(() => setSeeds(emptySeeds), [instanceId]);

  // Packages put on the graph by a ticket are reference packages too (their ticketed entities are the references).
  const ticketPackages = useQueries({
    queries: seeds.tickets.map((t) => ({
      queryKey: inventoryKeys.packages(instanceId ?? "", t),
      queryFn: () => inventoryApi.listPackages(instanceId!, t),
      enabled: !!instanceId,
    })),
  });
  const ticketPkgKey = ticketPackages.map((q) => q.data?.items.map((p) => p.name).join(",") ?? "").join("|");
  const extraReferences = useMemo(() => [...new Set(ticketPkgKey.split(/[|,]/).filter(Boolean))], [ticketPkgKey]);

  const selection = selectionFor(seeds);
  const empty = selection.length === 0;
  const tab = (v: GraphView, label: string, count: number, title?: string) => (
    <button
      role="tab"
      title={title || undefined}
      aria-selected={seeds.view === v}
      onClick={() => setSeeds((p) => ({ ...p, view: v }))}
      className={`rounded px-2 py-0.5 ${seeds.view === v ? "bg-accent/25 text-ink" : "text-muted hover:bg-line hover:text-ink"}`}
    >
      {label} <span className="text-[10px]">{count}</span>
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label="Graph level" className="flex items-center gap-1 whitespace-nowrap border-b border-line px-2 py-1 text-xs">
        <span className="mr-1 text-muted">View</span>
        {tab("package", "By package", packageSeedCount(seeds), seedLabels(seeds).join(", "))}
        {tab("asset", "By asset", seeds.assets.length)}
        <button
          onClick={() => setSeeds(emptySeeds)}
          disabled={packageSeedCount(seeds) === 0 && seeds.assets.length === 0}
          title="Remove everything from the graph (both views)"
          className="ml-2 flex items-center gap-1 rounded px-2 py-0.5 text-muted hover:bg-line hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
        >
          <Eraser size={12} aria-hidden /> Clear graph
        </button>
        {seeds.view === "package" && seeds.tickets.length > 0 && (
          <span className="ml-1 flex shrink-0 gap-1" role="group" aria-label="Ticket seeds">
            {seeds.tickets.map((t) => (
              <span key={t} title={`Every package with ${t}; only its entities with ${t} count as references`} className="rounded bg-line px-1.5 font-mono text-[11px] text-ink">
                Ticket {t}
              </span>
            ))}
          </span>
        )}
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
              ? "Right-click a package and choose \u201cAdd package to graph\u201d, or enter a ticket number in the Ticket filter and choose \u201cAdd all packages with this ticket to graph\u201d (or \u201cAdd all entities with this ticket to graph\u201d for the entity level). Packages are shown with the packages they depend on and the packages that depend on them."
              : "Add assets from the tree (double-click, or right-click \u2192 Add to graph)."}
          </div>
        ) : (
          <DependencyGraph
            selection={selection}
            extraReferences={extraReferences}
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

/** The whole working UI; unmounted once the server has been shut down, so nothing keeps calling it. */
function Workspace() {
  const appViews = useAppViewProps();
  return (
    <>
      <AppLayout browser={<PackageBrowser />} graph={<GraphPane />} details={<EntityDetails />} {...appViews} />
      <TipOfTheDay />
    </>
  );
}

export default function App() {
  useThemeSync();
  return useStopped() ? <StoppedScreen /> : <Workspace />;
}
