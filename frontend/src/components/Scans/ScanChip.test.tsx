import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { scansApi } from "../../api/scansApi";
import { scanStore } from "../../stores/scanStore";
import ScanChip from "./ScanChip";

test("an idle chip polls every 30 s and notices a scan that ran in between", async () => {
  vi.useFakeTimers();
  let id = "";
  const list = vi.spyOn(scansApi, "list").mockImplementation(async () => ({
    items: id ? [{ id, instance_id: "chip", status: "succeeded" }] : [],
    total: 0,
  }) as never);
  render(<QueryClientProvider client={new QueryClient()}><ScanChip instanceId="chip" /></QueryClientProvider>);
  await act(() => vi.advanceTimersByTimeAsync(100));
  id = "scan-1";
  await act(() => vi.advanceTimersByTimeAsync(29_000));
  expect(scanStore.tick("chip")).toBe(0);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(scanStore.tick("chip")).toBe(1);
  list.mockRestore();
  vi.useRealTimers();
});
