import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { vi } from "vitest";

export type Handler = (req: { method: string; path: string; body: Record<string, unknown> }) => unknown | Response;

/** Stubs global fetch with a sequence-aware handler; returns the recorded calls. */
export function stubFetch(handler: Handler) {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const req = { method: (init?.method ?? "GET").toUpperCase(), path: String(input), body: init?.body ? JSON.parse(String(init.body)) : {} };
      calls.push(req);
      const out = handler(req);
      if (out instanceof Response) return out;
      return new Response(JSON.stringify(out ?? {}), { status: 200 });
    }),
  );
  return calls;
}

export const errResponse = (status: number, detail: string) => new Response(JSON.stringify({ detail }), { status });

export function renderWithClient(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) };
}

export const instance = {
  id: "i1", name: "DEV", host: "is.example.com", port: 5555, protocol: "https", username: "admin", has_credentials: true,
  verify_tls: true, ca_bundle_path: null, timeout_s: 30, scan_config: null, created_at: "", updated_at: "",
};
