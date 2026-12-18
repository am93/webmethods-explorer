import { request } from "./http";
import type { GraphRequest, GraphResponse } from "./graphTypes";

export function fetchGraph(req: GraphRequest, signal?: AbortSignal): Promise<GraphResponse> {
  const { show_intra_package, ...filters } = req.filters ?? {};
  const body = { ...req, filters: { ...filters, hide_intra_package: !show_intra_package } };
  return request<GraphResponse>("POST", "/api/dependencies/graph", body, signal);
}

export function isMockMode(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockGraph") === "1";
}
