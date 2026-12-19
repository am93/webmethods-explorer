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
  /** Packages read in parallel (scan_config.concurrency, whole number 1-16; the server default is 4). */
  concurrency: string;
  /** scan_config of the instance being edited; unknown keys are preserved. */
  baseScanConfig: Record<string, unknown> | null;
}

export const DEFAULT_CONCURRENCY = 4;
export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 16;

export function emptyDraft(): InstanceDraft {
  return {
    name: "", folderPath: "", packagesInclude: "", packagesExclude: "", analyzeCode: false,
    concurrency: String(DEFAULT_CONCURRENCY), baseScanConfig: null,
  };
}

/** A stored value shown in the form; anything that is not a whole number 1-16 shows as the default. */
function concurrencyToText(v: unknown): string {
  return typeof v === "number" && Number.isInteger(v) && v >= MIN_CONCURRENCY && v <= MAX_CONCURRENCY
    ? String(v) : String(DEFAULT_CONCURRENCY);
}

const parseConcurrency = (s: string): number | null => (/^\d{1,3}$/.test(s.trim()) ? Number(s.trim()) : null);

export function draftFromInstance(i: InstanceOut): InstanceDraft {
  const cfg = i.scan_config;
  return {
    ...emptyDraft(),
    name: i.name,
    folderPath: typeof cfg?.folder_path === "string" ? cfg.folder_path : "",
    packagesInclude: patternsToText(cfg?.packages_include),
    packagesExclude: patternsToText(cfg?.packages_exclude),
    analyzeCode: cfg?.analyze_code === true,
    concurrency: concurrencyToText(cfg?.concurrency),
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
  const n = parseConcurrency(d.concurrency);
  if (n === null || n < MIN_CONCURRENCY || n > MAX_CONCURRENCY) {
    e.concurrency = `Enter a whole number from ${MIN_CONCURRENCY} to ${MAX_CONCURRENCY}`;
  }
  return e;
}

export function toPayload(d: InstanceDraft): InstanceIn {
  const cfg: Record<string, unknown> = { ...(d.baseScanConfig ?? {}), source: "folder", folder_path: d.folderPath.trim() };
  const inc = textToPatterns(d.packagesInclude);
  const exc = textToPatterns(d.packagesExclude);
  if (inc.length) cfg.packages_include = inc; else delete cfg.packages_include;
  if (exc.length) cfg.packages_exclude = exc; else delete cfg.packages_exclude;
  if (d.analyzeCode) cfg.analyze_code = true; else delete cfg.analyze_code;
  const n = parseConcurrency(d.concurrency);
  if (n !== null && n !== DEFAULT_CONCURRENCY) cfg.concurrency = n; else delete cfg.concurrency; // absent = default
  return { name: d.name.trim(), scan_config: cfg };
}
