import type { InstanceIn, InstanceOut } from "../../api/managementTypes";

export interface InstanceDraft {
  name: string;
  /** Local copy of an Integration Server `Packages` folder (read from disk, never modified). */
  folderPath: string;
  /** Comma-separated glob patterns (e.g. `Acme*`); stored in scan_config.packages_include/exclude. */
  packagesInclude: string;
  packagesExclude: string;
  /** Also search Java sources and non-flow node files for names of known assets (inferred edges). */
  analyzeCode: boolean;
  /** scan_config of the instance being edited; unknown keys are preserved. */
  baseScanConfig: Record<string, unknown> | null;
}

export function emptyDraft(): InstanceDraft {
  return { name: "", folderPath: "", packagesInclude: "", packagesExclude: "", analyzeCode: false, baseScanConfig: null };
}

export function draftFromInstance(i: InstanceOut): InstanceDraft {
  const cfg = i.scan_config;
  return {
    ...emptyDraft(),
    name: i.name,
    folderPath: typeof cfg?.folder_path === "string" ? cfg.folder_path : "",
    packagesInclude: patternsToText(cfg?.packages_include),
    packagesExclude: patternsToText(cfg?.packages_exclude),
    analyzeCode: cfg?.analyze_code === true,
    baseScanConfig: cfg,
  };
}

function patternsToText(v: unknown): string {
  if (typeof v === "string") return v;
  return Array.isArray(v) ? v.filter((x) => typeof x === "string").join(", ") : "";
}

const textToPatterns = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export type DraftErrors = Partial<Record<keyof InstanceDraft, string>>;

/** Mirrors the server-side rules so users get immediate feedback. */
export function validateDraft(d: InstanceDraft): DraftErrors {
  const e: DraftErrors = {};
  if (!d.name.trim()) e.name = "Name is required";
  if (!d.folderPath.trim()) e.folderPath = "Folder path is required";
  return e;
}

export function toPayload(d: InstanceDraft): InstanceIn {
  const cfg: Record<string, unknown> = { ...(d.baseScanConfig ?? {}), source: "folder", folder_path: d.folderPath.trim() };
  const inc = textToPatterns(d.packagesInclude);
  const exc = textToPatterns(d.packagesExclude);
  if (inc.length) cfg.packages_include = inc; else delete cfg.packages_include;
  if (exc.length) cfg.packages_exclude = exc; else delete cfg.packages_exclude;
  if (d.analyzeCode) cfg.analyze_code = true; else delete cfg.analyze_code;
  return { name: d.name.trim(), scan_config: cfg };
}
