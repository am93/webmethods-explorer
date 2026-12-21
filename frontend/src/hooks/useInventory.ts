import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { inventoryApi } from "../api/inventoryApi";
import type { SearchQuery } from "../api/inventoryTypes";

export const inventoryKeys = {
  instances: ["inv", "instances"] as const,
  // The ticket is appended only when set, so prefix invalidation of the unfiltered keys still covers both.
  packages: (iid: string, ticket = "") => (ticket ? ["inv", "packages", iid, ticket] : ["inv", "packages", iid]) as readonly string[],
  tree: (iid: string, pkg: string, path: string, ticket = "") =>
    (ticket ? ["inv", "tree", iid, pkg, path, ticket] : ["inv", "tree", iid, pkg, path]) as readonly string[],
  packageTickets: (iid: string, pkg: string) => ["inv", "package-tickets", iid, pkg] as const,
  asset: (id: string) => ["inv", "asset", id] as const,
  assetTypes: (iid: string) => ["inv", "asset-types", iid] as const,
  problems: (iid: string, pkg: string) => ["inv", "problems", iid, pkg] as const,
  deps: (id: string, dir: string) => ["inv", "deps", id, dir] as const,
};

export const useInstances = () => useQuery({ queryKey: inventoryKeys.instances, queryFn: inventoryApi.listInstances });

/** `ticket` must already be trimmed; blank = all packages. */
export const usePackages = (iid: string | null, ticket = "") =>
  useQuery({
    queryKey: inventoryKeys.packages(iid ?? "", ticket),
    queryFn: () => inventoryApi.listPackages(iid!, ticket || undefined),
    enabled: !!iid,
  });

export const PROBLEM_LIMIT = 200;
export const useProblemAssets = (iid: string | null, pkg: string) =>
  useQuery({
    queryKey: inventoryKeys.problems(iid ?? "", pkg),
    queryFn: () => inventoryApi.problemAssets(iid!, pkg, PROBLEM_LIMIT),
    enabled: !!iid,
  });

/** All change tickets of one package's entities (fetched only when the package is shown). */
export const usePackageTickets = (iid: string | null, pkg: string) =>
  useQuery({
    queryKey: inventoryKeys.packageTickets(iid ?? "", pkg),
    queryFn: () => inventoryApi.packageTickets(iid!, pkg),
    enabled: !!iid && !!pkg,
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
