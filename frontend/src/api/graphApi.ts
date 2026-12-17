import type { GraphRequest, GraphResponse } from "./graphTypes";

export async function fetchGraph(req: GraphRequest, signal?: AbortSignal): Promise<GraphResponse> {
  const res = await fetch("/api/dependencies/graph", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) throw new Error(`graph: HTTP ${res.status}`);
  return (await res.json()) as GraphResponse;
}

export function isMockMode(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockGraph") === "1";
}
