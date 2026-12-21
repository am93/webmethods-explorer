import { useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { parseTs } from "../../api/time";
import type { AssetDetail, AssetOut, Confidence, DependencyOut } from "../../api/inventoryTypes";
import { PROBLEM_LIMIT, useAsset, useAssetDependencies, usePackageTickets, usePackages, useProblemAssets } from "../../hooks/useInventory";
import { addPackageToGraph } from "../PackageTree/addPackage";
import { selectionStore, useSelection } from "../../stores/selectionStore";
import { AssetTypeIcon, ExtractionBadge } from "../PackageTree/assetIcon";

const CONFIDENCE: Record<Confidence, { label: string; cls: string; hint: string }> = {
  server_reported: { label: "server reported", cls: "border-emerald-700/60 text-emerald-400", hint: "Reported by the Integration Server" },
  static: { label: "static", cls: "border-sky-700/60 text-sky-400", hint: "Found by static analysis of asset definitions" },
  inferred: { label: "inferred", cls: "border-dashed border-amber-600/70 text-amber-400", hint: "Inferred heuristically - not confirmed" },
  unresolved: { label: "unresolved", cls: "border-red-700/60 text-red-400", hint: "Target could not be resolved to a known asset" },
};

export function ConfidenceBadge({ confidence }: { confidence: Confidence }) {
  const c = CONFIDENCE[confidence];
  return <span title={c.hint} className={`shrink-0 rounded border px-1 text-[10px] uppercase tracking-wide ${c.cls}`}>{c.label}</span>;
}

function fmt(ts: string | null) {
  if (!ts) return "never";
  const d = parseTs(ts);
  return d ? d.toLocaleString() : ts;
}

/** A date-only ISO value (`YYYY-MM-DD`) as a local calendar date; `new Date("YYYY-MM-DD")` would be UTC midnight
 * and show the previous day west of UTC. */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

function ErrorBanner({ title, message }: { title: string; message: string }) {
  return (
    <div role="alert" className="flex gap-2 rounded border border-red-800/60 bg-red-950/30 p-2 text-xs text-red-300">
      <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0"><div className="font-medium">{title}</div><div className="break-words font-mono text-[11px]">{message}</div></div>
    </div>
  );
}

/** Resolves an asset id to a clickable name (cached by react-query). */
function AssetLink({ id }: { id: string }) {
  const { data, isError } = useAsset(id);
  return (
    <button onClick={() => selectionStore.focusAsset(id)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-accent" title={data?.qualified_name ?? id}>
      <AssetTypeIcon type={data?.asset_type} />
      <span className="truncate">{data ? data.name : isError ? id : "…"}</span>
      {data && <span className="truncate font-mono text-[11px] text-muted">{data.package_name}</span>}
    </button>
  );
}

const PAGE = 50;

function DependencyList({
  title, direction, assetId, incompleteReason,
}: { title: string; direction: "outgoing" | "incoming"; assetId: string; incompleteReason: string | null }) {
  const { data, isLoading, error } = useAssetDependencies(assetId, direction);
  const [limit, setLimit] = useState(PAGE);
  const heading = `${title}${data ? ` (${data.items.length}${data.truncated ? "+" : ""})` : ""}`;
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium uppercase tracking-wider text-muted">{heading}</h3>
      {incompleteReason && <ErrorBanner title="List may be incomplete" message={incompleteReason} />}
      {isLoading && <div className="text-xs text-muted">Loading…</div>}
      {error && <ErrorBanner title={`Failed to load ${title.toLowerCase()}`} message={(error as Error).message} />}
      {data && data.items.length === 0 && (
        <div className="text-xs text-muted">
          {incompleteReason ? "None recorded, but the list is incomplete - absence is not evidence." : "None recorded."}
        </div>
      )}
      {data && (
        <ul className="flex flex-col">
          {data.items.slice(0, limit).map((d) => <DependencyRow key={d.id} dep={d} direction={direction} />)}
        </ul>
      )}
      {data && data.items.length > limit && (
        <button className="self-start text-xs text-accent hover:underline" onClick={() => setLimit((l) => l + PAGE)}>Show more</button>
      )}
      {data?.truncated && <div className="text-xs text-amber-400">Result truncated by the server; not all relationships are shown.</div>}
    </section>
  );
}

function DependencyRow({ dep, direction }: { dep: DependencyOut; direction: "outgoing" | "incoming" }) {
  const otherId = direction === "outgoing" ? dep.target_asset_id : dep.source_asset_id;
  return (
    <li className="flex items-center gap-2 border-b border-line/50 py-1 text-[13px]">
      {otherId ? (
        <AssetLink id={otherId} />
      ) : (
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-muted" title={dep.target_ref ?? undefined}>
          {dep.target_ref ?? "unknown target"}
        </span>
      )}
      <span className="shrink-0 text-[11px] text-muted">{dep.relationship_type}</span>
      <ConfidenceBadge confidence={dep.confidence} />
      {dep.resolution_status === "error" && <span className="text-[10px] uppercase text-red-400" title="Resolution failed">error</span>}
    </li>
  );
}

/** A ticket chip; a click sets the Ticket filter (tree + search), the details selection stays. */
function TicketChip({ ticket, title, label, children }: { ticket: string; title: string; label: string; children: ReactNode }) {
  return (
    <button
      onClick={() => selectionStore.setTicketFilter(ticket)}
      title={title}
      aria-label={label}
      className="rounded bg-line px-1.5 font-mono text-[11px] hover:bg-accent/25 hover:text-ink"
    >
      {children}
    </button>
  );
}

export const PACKAGE_TICKET_CAP = 30;

/** Distinct change tickets of the package's entities, with how many entities carry each one. */
function PackageTickets({ instanceId, pkg }: { instanceId: string | null; pkg: string }) {
  const { data, isLoading, error } = usePackageTickets(instanceId, pkg);
  const [all, setAll] = useState(false);
  const tickets = data?.tickets ?? [];
  const shown = all ? tickets : tickets.slice(0, PACKAGE_TICKET_CAP);
  return (
    <section aria-label="Change tickets">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
        Change tickets{data ? ` (${tickets.length})` : ""}
      </h3>
      {isLoading && <div className="text-xs text-muted">Loading tickets…</div>}
      {error && <div className="text-xs text-red-400">Could not load the tickets: {(error as Error).message}</div>}
      {data && tickets.length === 0 && <div className="text-xs text-muted">No change tickets found in this package.</div>}
      {shown.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {shown.map(({ ticket, asset_count }) => {
            const ent = `${asset_count} ${asset_count === 1 ? "entity" : "entities"} in this package`;
            return (
              <TicketChip key={ticket} ticket={ticket} title={`Show only packages and assets with ${ticket} (${ent})`}
                label={`Show only packages and assets with ${ticket} (${ent})`}>
                {ticket} <span className="text-muted">· {asset_count}</span>
              </TicketChip>
            );
          })}
        </div>
      )}
      {tickets.length > PACKAGE_TICKET_CAP && (
        <button className="mt-1 text-xs text-accent hover:underline" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `+${tickets.length - PACKAGE_TICKET_CAP} more`}
        </button>
      )}
    </section>
  );
}

function Details({ asset }: { asset: AssetDetail }) {
  return (
    <div className="flex flex-col gap-4 p-3 text-sm">
      <header>
        <div className="flex items-center gap-2">
          <AssetTypeIcon type={asset.asset_type} size={16} />
          <h2 className={`min-w-0 break-words text-base font-semibold ${asset.deprecated ? "line-through text-muted" : ""}`}>{asset.display_name || asset.name}</h2>
        </div>
        <div className="mt-1 break-all font-mono text-[11px] text-muted">{asset.qualified_name}</div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <span className="rounded border border-line px-1 text-[10px] uppercase tracking-wide text-muted">{asset.asset_type}{asset.subtype ? ` / ${asset.subtype}` : ""}</span>
          <ExtractionBadge status={asset.extraction_status} />
          {asset.deprecated && <span className="rounded border border-amber-700/60 px-1 text-[10px] uppercase text-amber-400">deprecated</span>}
        </div>
      </header>

      {asset.extraction_error && <ErrorBanner title="Extraction error" message={asset.extraction_error} />}

      {asset.description && <p className="text-[13px] text-ink/90">{asset.description}</p>}

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <Field label="Package">{asset.package_name}</Field>
        <Field label="Namespace"><span className="font-mono">{asset.namespace_path || "(root)"}</span></Field>
        <Field label="Version">{asset.version ?? "-"}</Field>
        <Field label="Visibility">{asset.visibility ?? "-"}</Field>
        <Field label="Tags">
          {asset.tags?.length ? <span className="flex flex-wrap gap-1">{asset.tags!.map((t) => <span key={t} className="rounded bg-line px-1.5 text-[11px]">{t}</span>)}</span> : "-"}
        </Field>
        <Field label="Last scanned">{fmt(asset.last_scanned_at)}</Field>
        <Field label="Last modified">{fmt(asset.last_modified_at)}</Field>
        {asset.last_change_date && <Field label="Last change">{fmtDate(asset.last_change_date)}</Field>}
        <Field label="Tickets">
          {(asset.tickets ?? []).length > 0 ? (
            <span className="flex flex-wrap gap-1">
              {(asset.tickets ?? []).map((t) => (
                <TicketChip key={t} ticket={t} title={`Show only packages and assets with ${t}`} label={`Filter by ticket ${t}`}>
                  {t}
                </TicketChip>
              ))}
            </span>
          ) : "-"}
        </Field>
        <Field label="Checksum"><span className="font-mono text-[11px]">{asset.checksum ?? "-"}</span></Field>
      </dl>

      <DependencyList title="Dependencies" direction="outgoing" assetId={asset.id} incompleteReason={asset.references_error} />
      <DependencyList title="Dependents" direction="incoming" assetId={asset.id} incompleteReason={asset.dependents_error} />

      <button onClick={() => selectionStore.requestAddToGraph([asset.id])} className="self-start rounded border border-line px-2 py-1 text-xs hover:border-accent hover:text-accent">
        Add to graph
      </button>
    </div>
  );
}

function problemText(a: AssetDetail | AssetOut): string {
  const parts: string[] = [];
  if (a.extraction_status !== "ok") parts.push(`extraction ${a.extraction_status}${a.extraction_error ? `: ${a.extraction_error}` : ""}`);
  if (a.references_error) parts.push(`references: ${a.references_error}`);
  if (a.dependents_error) parts.push(`dependents: ${a.dependents_error}`);
  return parts.join(" · ");
}

function ProblemAssets({ instanceId, pkg }: { instanceId: string | null; pkg: string }) {
  const { data, isLoading, error } = useProblemAssets(instanceId, pkg);
  if (isLoading) return <div className="text-xs text-muted">Loading assets with problems…</div>;
  if (error) return <div className="text-xs text-red-400">Could not load the list: {(error as Error).message}</div>;
  if (!data || data.total === 0) return null;
  return (
    <section aria-label="Assets with problems">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Assets with problems ({data.total})</h3>
      <ul className="max-h-72 space-y-1 overflow-auto rounded border border-line p-1">
        {data.items.map((a) => (
          <li key={a.id}>
            <button className="block w-full rounded px-1.5 py-1 text-left hover:bg-line" onClick={() => selectionStore.focusAsset(a.id)} title={a.qualified_name}>
              <span className="flex items-center gap-1.5">
                <AssetTypeIcon type={a.asset_type} />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{a.qualified_name}</span>
                <ExtractionBadge status={a.extraction_status} />
              </span>
              <span className="mt-0.5 block break-words text-[11px] text-amber-400">{problemText(a) || "incomplete information"}</span>
            </button>
          </li>
        ))}
      </ul>
      {data.total > PROBLEM_LIMIT && <div className="mt-1 text-[11px] text-muted">Showing the first {PROBLEM_LIMIT} of {data.total}. Use search with the “Extraction” filter for the rest.</div>}
    </section>
  );
}

function PackageDetails({ name }: { name: string }) {
  const instanceId = useSelection((st) => st.instanceId);
  const { data, isLoading, error } = usePackages(instanceId);
  const [msg, setMsg] = useState<string | null>(null);
  if (isLoading) return <div className="p-4 text-xs text-muted">Loading…</div>;
  if (error) return <div className="p-3"><ErrorBanner title="Could not load packages" message={(error as Error).message} /></div>;
  const pkg = data?.items.find((p) => p.name === name);
  if (!pkg) return <div className="p-4 text-sm text-muted">Package {name} is not in the inventory.</div>;
  const cov = pkg.coverage;
  return (
    <div className="space-y-3 p-3 text-sm" aria-label="Package details">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 truncate text-base font-semibold" title={pkg.name}>{pkg.name}</h2>
        <span className="shrink-0 rounded border border-line px-1 text-[10px] uppercase tracking-wide text-muted">package</span>
        {pkg.enabled === false && <span className="shrink-0 rounded border border-amber-700/60 px-1 text-[10px] uppercase text-amber-400">disabled</span>}
      </div>
      <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs">
        <Field label="Version">{pkg.version ?? "-"}</Field>
        <Field label="Enabled">{pkg.enabled === null || pkg.enabled === undefined ? "unknown" : pkg.enabled ? "yes" : "no"}</Field>
        <Field label="Assets">{pkg.asset_count}</Field>
        <Field label="Last scanned">{fmt(pkg.last_scanned_at)}</Field>
        <Field label="Dependency coverage">
          {cov.assets_total === 0
            ? "no assets"
            : cov.assets_with_dependency_errors === 0
              ? "all assets analysed"
              : `${cov.assets_with_dependency_errors} of ${cov.assets_total} assets have incomplete dependency information`}
        </Field>
        {pkg.description && <Field label="Description">{pkg.description}</Field>}
      </dl>
      <PackageTickets key={pkg.name} instanceId={instanceId} pkg={pkg.name} />
      <ProblemAssets instanceId={instanceId} pkg={pkg.name} />
      <div>
        <button className="rounded border border-line px-2 py-1 text-xs hover:bg-line disabled:opacity-50" onClick={() => setMsg(addPackageToGraph(pkg.name))}>
          Add package to graph
        </button>
        {msg && <div role="status" className="mt-2 text-xs text-muted">{msg}</div>}
      </div>
    </div>
  );
}

export default function EntityDetails() {
  const id = useSelection((s) => s.activeAssetId);
  const activePackage = useSelection((s) => s.activePackage);
  const { data, isLoading, error } = useAsset(id);
  if (!id && activePackage) return <PackageDetails name={activePackage} />;
  if (!id) return <div className="p-4 text-sm text-muted">Select a package or an asset to see its details and direct dependencies.</div>;
  if (isLoading) return <div className="p-4 text-xs text-muted">Loading…</div>;
  if (error || !data) return <div className="p-3"><ErrorBanner title="Could not load asset" message={(error as Error | null)?.message ?? "Unknown error"} /></div>;
  return <Details key={data.id} asset={data} />;
}
