import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { inventoryApi } from "../api/inventoryApi";
import type { SearchQuery } from "../api/inventoryTypes";

export const inventoryKeys = {
  instances: ["inv", "instances"] as const,
  packages: (iid: string) => ["inv", "packages", iid] as const,
  tree: (iid: string, pkg: string, path: string) => ["inv", "tree", iid, pkg, path] as const,
  asset: (id: string) => ["inv", "asset", id] as const,
  assetTypes: (iid: string) => ["inv", "asset-types", iid] as const,
  problems: (iid: string, pkg: string) => ["inv", "problems", iid, pkg] as const,
  deps: (id: string, dir: string) => ["inv", "deps", id, dir] as const,
};

export const useInstances = () => useQuery({ queryKey: inventoryKeys.instances, queryFn: inventoryApi.listInstances });

export const usePackages = (iid: string | null) =>
  useQuery({ queryKey: inventoryKeys.packages(iid ?? ""), queryFn: () => inventoryApi.listPackages(iid!), enabled: !!iid });

export const PROBLEM_LIMIT = 200;
export const useProblemAssets = (iid: string | null, pkg: string) =>
  useQuery({
    queryKey: inventoryKeys.problems(iid ?? "", pkg),
    queryFn: () => inventoryApi.problemAssets(iid!, pkg, PROBLEM_LIMIT),
    enabled: !!iid,
  });

export const useAssetTypes = (iid: string | null) =>
  useQuery({ queryKey: inventoryKeys.assetTypes(iid ?? ""), queryFn: () => inventoryApi.assetTypes(iid!), enabled: !!iid });

export const useAsset = (id: string | null) =>
  useQuery({ queryKey: inventoryKeys.asset(id ?? ""), queryFn: () => inventoryApi.asset(id!), enabled: !!id });

export const useAssetDependencies = (id: string | null, direction: "outgoing" | "incoming") =>
  useQuery({
    queryKey: inventoryKeys.deps(id ?? "", direction),
    queryFn: () => inventoryApi.dependencies(id!, direction),
    enabled: !!id,
  });

export const useInventorySearch = (query: SearchQuery, enabled: boolean) =>
  useQuery({
    queryKey: ["inv", "search", query], queryFn: () => inventoryApi.search(query), enabled,
    placeholderData: keepPreviousData, // 'Show more' keeps the current rows visible while the next page loads
  });
