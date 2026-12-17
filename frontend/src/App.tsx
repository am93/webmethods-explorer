import { useEffect, useRef, useState } from "react";
import AppLayout from "./components/Layout/AppLayout";
import PackageBrowser from "./components/PackageTree";
import EntityDetails from "./components/EntityDetails";
import DependencyGraph from "./components/DependencyGraph";
import { selectionStore, useSelection } from "./stores/selectionStore";

const params = new URLSearchParams(window.location.search);
const MOCK = params.has("mockGraph") || params.has("mockInventory");

/** Accumulates "add to graph" requests into the graph's seed selection. */
function GraphPane() {
  const instanceId = useSelection((s) => s.instanceId);
  const addRequest = useSelection((s) => s.addRequest);
  const [seeds, setSeeds] = useState<string[]>([]);
  const lastNonce = useRef(0);

  useEffect(() => {
    if (!addRequest || addRequest.nonce === lastNonce.current) return;
    lastNonce.current = addRequest.nonce;
    setSeeds((prev) => Array.from(new Set([...prev, ...addRequest.assetIds])));
  }, [addRequest]);

  useEffect(() => setSeeds([]), [instanceId]);

  return (
    <DependencyGraph
      selection={seeds}
      instanceId={instanceId ?? undefined}
      mock={MOCK}
      onSelectNode={(n) => {
        if (n.asset_id) selectionStore.focusAsset(n.asset_id);
      }}
    />
  );
}

export default function App() {
  return <AppLayout browser={<PackageBrowser />} graph={<GraphPane />} details={<EntityDetails />} />;
}
