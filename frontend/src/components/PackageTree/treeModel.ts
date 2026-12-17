import type { PackageOut, TreeNode } from "../../api/inventoryTypes";

export type RowKind = "package" | "folder" | "group" | "asset";

export interface ExpandMeta {
  pkg: string;
  /** `path` query value for lazily loaded levels. */
  path: string;
  /** Client-side group rows have no server level. */
  local?: boolean;
}
export interface ChildState {
  nodes?: TreeNode[];
  loading: boolean;
  error?: string;
}

export interface Row {
  id: string;
  kind: RowKind;
  depth: number;
  label: string;
  parentId: string | null;
  pkg: string;
  /** `path` query value used to load this row's children (server levels). */
  path: string;
  assetId?: string;
  assetType?: string;
  childCount?: number;
  /** Client-side type group (no server level). */
  local?: boolean;
  hasChildren: boolean;
  expanded: boolean;
  loading: boolean;
  error?: string;
  pkgInfo?: PackageOut;
}

export const pkgRowId = (pkg: string) => `p:${pkg}`;
export const folderRowId = (parent: string, key: string) => `${parent}/folder:${key}`;
export const groupRowId = (parent: string, type: string) => `${parent}/group:${type}`;
export const assetRowId = (parent: string, assetId: string) => `${parent}/asset:${assetId}`;

/** Row id -> where to fetch children from. */
export type ExpandedMap = Record<string, ExpandMeta>;

export function flattenTree(
  packages: PackageOut[],
  expanded: ExpandedMap,
  children: Record<string, ChildState | undefined>,
  groupByType: boolean,
): Row[] {
  const rows: Row[] = [];

  const emit = (parentId: string, pkg: string, depth: number) => {
    const st = children[parentId];
    if (!st?.nodes) return;
    const assetNodes: TreeNode[] = [];
    for (const n of st.nodes) {
      if (n.kind === "asset") {
        assetNodes.push(n);
        continue;
      }
      const id = folderRowId(parentId, n.key);
      pushContainer(id, n.kind, n.label, depth, parentId, pkg, n.key, n.child_count ?? undefined);
    }
    if (groupByType) {
      const byType = new Map<string, TreeNode[]>();
      for (const n of assetNodes) {
        const t = n.asset_type ?? "unknown";
        byType.set(t, [...(byType.get(t) ?? []), n]);
      }
      for (const [type, items] of [...byType].sort(([a], [b]) => a.localeCompare(b))) {
        const gid = groupRowId(parentId, type);
        const open = !!expanded[gid];
        rows.push({
          id: gid, kind: "group", depth, label: type, parentId, pkg, path: "", local: true, assetType: type,
          childCount: items.length, hasChildren: true, expanded: open, loading: false,
        });
        if (open) items.forEach((n) => pushAsset(n, gid, depth + 1, pkg));
      }
    } else {
      assetNodes.forEach((n) => pushAsset(n, parentId, depth, pkg));
    }
  };

  const pushAsset = (n: TreeNode, parentId: string, depth: number, pkg: string) => {
    rows.push({
      id: assetRowId(parentId, n.asset_id ?? n.key), kind: "asset", depth, label: n.label, parentId, pkg, path: "",
      assetId: n.asset_id ?? n.key, assetType: n.asset_type ?? undefined, hasChildren: false, expanded: false, loading: false,
    });
  };

  const pushContainer = (
    id: string, kind: RowKind, label: string, depth: number, parentId: string | null, pkg: string,
    path: string, childCount?: number, pkgInfo?: PackageOut,
  ) => {
    const open = !!expanded[id];
    const st = children[id];
    rows.push({
      id, kind, depth, label, parentId, pkg, path, childCount, pkgInfo, hasChildren: true, expanded: open,
      loading: open && !!st?.loading, error: open ? st?.error : undefined,
    });
    if (open) emit(id, pkg, depth + 1);
  };

  for (const p of packages) {
    pushContainer(pkgRowId(p.name), "package", p.name, 0, null, p.name, "", p.asset_count, p);
  }
  return rows;
}

/** Ids of ancestors that must be expanded to reveal an asset, with their fetch meta. */
export function revealChain(
  pkg: string,
  namespacePath: string,
  assetType: string,
  assetId: string,
  groupByType: boolean,
): { expand: ExpandedMap; assetRowId: string } {
  const expand: ExpandedMap = {};
  let id = pkgRowId(pkg);
  expand[id] = { pkg, path: "" };
  const segs = namespacePath ? namespacePath.split(".") : [];
  for (let i = 0; i < segs.length; i++) {
    const key = segs.slice(0, i + 1).join(".");
    id = folderRowId(id, key);
    expand[id] = { pkg, path: key };
  }
  if (groupByType) {
    id = groupRowId(id, assetType);
    expand[id] = { pkg, path: "", local: true };
  }
  return { expand, assetRowId: assetRowId(id, assetId) };
}

/** Selection state machine for asset rows (ids are asset ids in visible order). */
export interface SelectionLike {
  selected: string[];
  anchor: string | null;
}
export function applyClick(
  state: SelectionLike,
  order: string[],
  id: string,
  mods: { ctrl: boolean; shift: boolean },
): SelectionLike {
  if (mods.shift && state.anchor && order.includes(state.anchor)) {
    const a = order.indexOf(state.anchor);
    const b = order.indexOf(id);
    const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
    const base = mods.ctrl ? state.selected : [];
    return { selected: [...new Set([...base, ...range])], anchor: state.anchor };
  }
  if (mods.ctrl) {
    const has = state.selected.includes(id);
    return { selected: has ? state.selected.filter((s) => s !== id) : [...state.selected, id], anchor: id };
  }
  return { selected: [id], anchor: id };
}
