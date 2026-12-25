import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { ScanOut } from "../api/managementTypes";
import { releaseKeys } from "../components/ReleaseCheck/useRelease";
import { scanStore } from "../stores/scanStore";
import { useInvalidateOnFinish } from "./useScans";

test("a finished scan makes release queries stale and tells the graph of its instance", () => {
  const qc = new QueryClient();
  const keys = [releaseKeys.check("i1", "XYZ-1"), releaseKeys.pool("i1")];
  keys.forEach((k) => qc.setQueryData(k, {}));
  const scan = (status: string) => ({ id: "s1", instance_id: "i1", status }) as ScanOut;
  const { rerender } = renderHook(({ s }) => useInvalidateOnFinish(s), {
    initialProps: { s: scan("running") },
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
  const before = scanStore.tick("i1");
  rerender({ s: scan("completed") });
  keys.forEach((k) => expect(qc.getQueryState(k)?.isInvalidated).toBe(true));
  expect(scanStore.tick("i1")).toBe(before + 1);
  expect(scanStore.tick("i2")).toBe(0);
});

describe("a scan that started and finished while nobody watched", () => {
  const scan = (id: string, iid = "n1", status = "succeeded") => ({ id, instance_id: iid, status }) as ScanOut;
  const run = (latestOf: string | undefined, first: ScanOut | undefined, ...next: ScanOut[]) => {
    const qc = new QueryClient();
    const before = scanStore.tick("n1") + scanStore.tick("n2");
    const { rerender } = renderHook(({ s }) => useInvalidateOnFinish(s, latestOf), {
      initialProps: { s: first },
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });
    next.forEach((s) => rerender({ s }));
    return scanStore.tick("n1") + scanStore.tick("n2") - before;
  };

  test("a new finished latest scan counts", () => expect(run("n1", scan("a"), scan("b"))).toBe(1));
  test("so does the first scan of an instance", () => expect(run("n1", undefined, scan("a"))).toBe(1));
  test("but not the first result after loading", () => expect(run(undefined, undefined, scan("a"))).toBe(0));
  test("switching instances does not, and each instance is remembered", () => {
    expect(run("n1", scan("a"), scan("x", "n2"), scan("a"))).toBe(0);
    expect(run("n1", scan("a"), scan("x", "n2"), scan("b"))).toBe(1);
  });
  test("looking at another old scan does not", () => expect(run(undefined, scan("a"), scan("b"))).toBe(0));
});
