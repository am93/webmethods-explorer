/** Error carrying the HTTP status and the server-provided `detail`. */
export class ApiError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

function detailOf(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const o = body as { detail?: unknown; message?: unknown };
    if (typeof o.detail === "string") return o.detail;
    if (o.detail !== undefined) return JSON.stringify(o.detail);
    if (typeof o.message === "string") return o.message;
  }
  return fallback;
}

export async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, {
    method,
    signal,
    // The custom header cannot be sent by another web page without a CORS preflight (which the server never
    // allows): it is what the server requires on every state-changing request (CSRF defence).
    headers: {
      "X-Requested-With": "wm-explorer",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!res.ok) throw new ApiError(res.status, detailOf(parsed, `HTTP ${res.status}`));
  return parsed as T;
}

export const enc = encodeURIComponent;
