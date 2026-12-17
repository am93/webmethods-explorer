import type { PackageOut, TreeNode } from "../../api/inventoryTypes";
import { applyClick, flattenTree, pkgRowId, revealChain, folderRowId, type ChildState } from "./treeModel";

const pkg = (name: string): PackageOut => ({
  id: name, name, version: "1", enabled: true, description: null, asset_count: 2, last_scanned_at: null,
  coverage: { assets_total: 2, assets_with_dependency_errors: 0, ratio: 1 },
});
const folder = (key: string): TreeNode => ({ kind: "folder", key, label: key.split(".").pop()! });
const asset = (id: string, type: string): TreeNode => ({ kind: "asset", key: id, label: id, asset_type: type, asset_id: id });

describe("flattenTree", () => {
  const p = pkg("A");
  const root = pkgRowId("A");
  const children: Record<string, ChildState> = {
    [root]: { loading: false, nodes: [folder("ns"), asset("a1", "flow"), asset("a2", "document_type"), asset("a3", "flow")] },
    [folderRowId(root, "ns")]: { loading: false, nodes: [asset("n1", "flow")] },
  };

  it("shows only packages when collapsed", () => {
    const rows = flattenTree([p], {}, {}, false);
    expect(rows.map((r) => [r.kind, r.depth, r.expanded])).toEqual([["package", 0, false]]);
  });

  it("expands level by level, folders before assets", () => {
    const rows = flattenTree([p], { [root]: { pkg: "A", path: "" } }, children, false);
    expect(rows.map((r) => r.label)).toEqual(["A", "ns", "a1", "a2", "a3"]);
    const rows2 = flattenTree([p], { [root]: { pkg: "A", path: "" }, [folderRowId(root, "ns")]: { pkg: "A", path: "ns" } }, children, false);
    expect(rows2.map((r) => [r.label, r.depth])).toEqual([["A", 0], ["ns", 1], ["n1", 2], ["a1", 1], ["a2", 1], ["a3", 1]]);
  });

  it("marks loading and error on expanded rows", () => {
    const rows = flattenTree([p], { [root]: { pkg: "A", path: "" } }, { [root]: { loading: true } }, false);
    expect(rows[0].loading).toBe(true);
    const err = flattenTree([p], { [root]: { pkg: "A", path: "" } }, { [root]: { loading: false, error: "boom" } }, false);
    expect(err[0].error).toBe("boom");
  });

  it("groups assets by type with collapsible group rows", () => {
    const exp = { [root]: { pkg: "A", path: "" } };
    const collapsed = flattenTree([p], exp, children, true);
    expect(collapsed.map((r) => [r.kind, r.label])).toEqual([["package", "A"], ["folder", "ns"], ["group", "document_type"], ["group", "flow"]]);
    expect(collapsed.find((r) => r.label === "flow")?.childCount).toBe(2);
    const gid = collapsed.find((r) => r.label === "flow")!.id;
    const open = flattenTree([p], { ...exp, [gid]: { pkg: "A", path: "", local: true } }, children, true);
    expect(open.filter((r) => r.kind === "asset").map((r) => r.label)).toEqual(["a1", "a3"]);
  });
});

describe("revealChain", () => {
  it("expands package, each namespace prefix and group", () => {
    const c = revealChain("A", "x.y", "flow", "id1", true);
    expect(Object.values(c.expand).map((m) => m.path)).toEqual(["", "x", "x.y", ""]);
    expect(c.assetRowId).toContain("/asset:id1");
  });
});

describe("applyClick multi-select", () => {
  const order = ["a", "b", "c", "d", "e"];
  const none = { ctrl: false, shift: false };
  it("plain click selects one", () => {
    expect(applyClick({ selected: ["a", "b"], anchor: "a" }, order, "c", none)).toEqual({ selected: ["c"], anchor: "c" });
  });
  it("ctrl toggles", () => {
    const s1 = applyClick({ selected: ["a"], anchor: "a" }, order, "c", { ctrl: true, shift: false });
    expect(s1.selected).toEqual(["a", "c"]);
    expect(applyClick(s1, order, "a", { ctrl: true, shift: false }).selected).toEqual(["c"]);
  });
  it("shift selects range from anchor in either direction", () => {
    expect(applyClick({ selected: ["b"], anchor: "b" }, order, "d", { ctrl: false, shift: true }).selected).toEqual(["b", "c", "d"]);
    expect(applyClick({ selected: ["d"], anchor: "d" }, order, "b", { ctrl: false, shift: true }).selected).toEqual(["b", "c", "d"]);
  });
  it("ctrl+shift extends existing selection", () => {
    expect(applyClick({ selected: ["a", "d"], anchor: "d" }, order, "e", { ctrl: true, shift: true }).selected.sort()).toEqual(["a", "d", "e"]);
  });
});
