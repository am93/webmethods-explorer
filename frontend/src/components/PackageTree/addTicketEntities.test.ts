import { addTicketEntitiesToGraph } from "./addPackage";
import { applyAddRequest, emptySeeds } from "../../stores/graphSeeds";
import { selectionStore } from "../../stores/selectionStore";
import { mockInventoryApi } from "./mockInventory";
import type { AssetOut, Page } from "../../api/inventoryTypes";

beforeEach(() => {
  window.history.replaceState(null, "", "/?mockInventory=1");
  selectionStore.reset();
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const fake = (n: number, pageSize = 500) =>
  vi.spyOn(mockInventoryApi, "ticketAssets").mockImplementation(async (_i, _t, limit, offset) => {
    const size = Math.min(limit, pageSize);
    const items = Array.from({ length: Math.max(0, Math.min(size, n - offset)) }, (_, k) => ({ id: `a${offset + k}` }) as AssetOut);
    return { items, total: n, limit, offset } satisfies Page<AssetOut>;
  });
const requested = () => selectionStore.getState().addRequest?.assetIds;

test("requests the ids of every entity with the ticket and switches the graph to the asset view", async () => {
  const msg = await addTicketEntitiesToGraph("inst-1", " xyz-1234 ");
  expect(msg).toBe("Ticket XYZ-1234: 3 entities added to the graph.");
  const ids = requested()!;
  expect(ids).toHaveLength(3);
  expect(applyAddRequest(emptySeeds, ids)).toMatchObject({ view: "asset", assets: ids });
});

test("pages through results smaller than the request", async () => {
  const spy = fake(250, 100);
  await addTicketEntitiesToGraph("inst-1", "T-1");
  expect(spy).toHaveBeenCalledTimes(3);
  expect(requested()).toHaveLength(250);
});

test("caps at 300 entities and says so", async () => {
  const spy = fake(1200);
  const msg = await addTicketEntitiesToGraph("inst-1", "T-1");
  expect(spy).toHaveBeenCalledTimes(1);
  expect(requested()).toEqual(Array.from({ length: 300 }, (_, k) => `a${k}`));
  expect(msg).toMatch(/added 300 of 1200 entities/);
});

test("zero results and errors add nothing", async () => {
  expect(await addTicketEntitiesToGraph("inst-1", "XYZ-9")).toBe("No entities with ticket XYZ-9.");
  vi.spyOn(mockInventoryApi, "ticketAssets").mockRejectedValue(new Error("boom"));
  expect(await addTicketEntitiesToGraph("inst-1", "XYZ-1")).toMatch(/Could not load .* nothing was added/);
  expect(requested()).toBeUndefined();
});
