import { request } from "./http";
import type { GraphRequest, GraphResponse } from "./graphTypes";

export function fetchGraph(req: GraphRequest, signal?: AbortSignal): Promise<GraphResponse> {
  return request<GraphResponse>("POST", "/api/dependencies/graph", req, signal);
}

export function isMockMode(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mockGraph") === "1";
}
