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
