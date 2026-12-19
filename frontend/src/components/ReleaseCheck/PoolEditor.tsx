import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Plus, Trash2, X } from "lucide-react";
import type { PoolOut } from "../../api/releaseTypes";
import { parseTickets, type ParsedTickets } from "./tickets";
import { usePoolMutation } from "./useRelease";

export interface PoolEditorProps {
  instanceId: string;
  pool: PoolOut | undefined;
  loading: boolean;
  error: Error | null;
  /** Distinct pool packages, when known from a result on the current pool (the pool endpoint has no such total). */
  packageCount: number | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Reference tickets (release pool)": paste tickets, chips with remove, Clear pool with an inline confirmation. */
export default function PoolEditor({ instanceId, pool, loading, error, packageCount }: PoolEditorProps) {
  const [text, setText] = useState("");
  const [rejected, setRejected] = useState<ParsedTickets | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const tickets = pool?.tickets ?? [];
  const mutation = usePoolMutation();
  const clearRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wasConfirming = useRef(false);
  // When the confirmation closes, focus returns to "Clear pool" (or to the input once the pool is empty).
  useEffect(() => {
    if (wasConfirming.current && !confirmClear) (clearRef.current?.disabled ? inputRef.current : clearRef.current)?.focus();
    wasConfirming.current = confirmClear;
  }, [confirmClear, tickets.length]);

  const add = () => {
    const parsed = parseTickets(text, tickets.map((t) => t.ticket));
    setRejected(parsed.invalid.length || parsed.duplicates.length ? parsed : null);
    if (!parsed.valid.length) {
      // Keep only what was not accepted, so it can be corrected.
      setText(parsed.invalid.join(" "));
      return;
    }
    mutation.mutate({ iid: instanceId, op: "add", tickets: parsed.valid }, { onSuccess: () => setText(parsed.invalid.join(" ")) });
  };

  return (
    <section aria-labelledby="pool-heading" className="flex min-h-0 flex-col gap-2">
      <h2 id="pool-heading" className="text-xs font-medium uppercase tracking-wider text-muted">Reference tickets (release pool)</h2>
      <label htmlFor="pool-input" className="sr-only">Tickets to add</label>
      <textarea
        ref={inputRef}
        id="pool-input"
        rows={3}
        value={text}
        spellCheck={false}
        placeholder="Paste tickets: XYZ-1234, XYZ-2000; OPS-12 …"
        title="Separate tickets with spaces, commas, semicolons or new lines. Ctrl+Enter adds them."
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            add();
          }
        }}
        className="w-full resize-y rounded border border-control bg-surface px-2 py-1 font-mono text-xs focus:border-accent focus:outline-none"
      />
      <div className="flex items-center gap-2">
        <button
          onClick={add}
          disabled={!text.trim() || mutation.isPending}
          className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-line px-2 py-0.5 text-xs hover:bg-line disabled:opacity-40 disabled:hover:bg-transparent"
        >
          <Plus size={12} aria-hidden /> Add to pool
        </button>
        <span className="text-[11px] text-muted">Separate with space, comma, semicolon or new line</span>
      </div>
      {rejected && rejected.invalid.length > 0 && (
        <p role="alert" className="text-[11px] text-amber-300">
          Not added (not a ticket like XYZ-1234): <span className="font-mono">{rejected.invalid.join(", ")}</span>
        </p>
      )}
      {rejected && rejected.duplicates.length > 0 && (
        <p className="text-[11px] text-muted">
          Already in the pool or listed twice: <span className="font-mono">{rejected.duplicates.join(", ")}</span>
        </p>
      )}
      {mutation.error && <p role="alert" className="text-[11px] text-red-400">{mutation.error.message}</p>}

      <div className="flex items-center gap-2 text-[11px] text-muted" aria-live="polite">
        <span>
          {plural(tickets.length, "ticket", "tickets")}
          {packageCount !== null && `, ${plural(packageCount, "package", "packages")}`}
        </span>
        {pool && <span>(max {pool.max_tickets})</span>}
        <button
          ref={clearRef}
          onClick={() => setConfirmClear(true)}
          disabled={!tickets.length || mutation.isPending}
          className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-line hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent"
        >
          <Trash2 size={12} aria-hidden /> Clear pool
        </button>
      </div>
      {confirmClear && (
        <div
          role="alertdialog"
          aria-label="Confirm clear pool"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setConfirmClear(false);
            }
          }}
          className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
          <p className="mb-2 text-amber-300">Remove all {plural(tickets.length, "ticket", "tickets")} from the pool?</p>
          <div className="flex gap-2">
            <button
              onClick={() => mutation.mutate({ iid: instanceId, op: "replace", tickets: [] }, { onSettled: () => setConfirmClear(false) })}
              className="rounded border border-line px-2 py-0.5 hover:bg-line"
            >
              Clear
            </button>
            <button autoFocus onClick={() => setConfirmClear(false)} className="rounded px-2 py-0.5 text-muted hover:bg-line hover:text-ink">Cancel</button>
          </div>
        </div>
      )}

      {loading && <p className="text-xs text-muted">Loading pool…</p>}
      {error && <p role="alert" className="text-xs text-red-400">Failed to load the pool: {error.message}</p>}
      {tickets.length > 0 && (
        <ul aria-label="Pool tickets" className="flex min-h-0 flex-wrap content-start gap-1 overflow-auto">
          {tickets.map((t) => (
            <li
              key={t.ticket}
              title={t.asset_count ? `${plural(t.asset_count, "asset", "assets")} in ${plural(t.package_count, "package", "packages")}` : "no assets found with this ticket"}
              className="flex items-center gap-1 rounded bg-line py-0.5 pl-1.5 pr-0.5 font-mono text-[11px] text-ink"
            >
              {t.asset_count === 0 && (
                <>
                  <AlertTriangle size={11} className="text-amber-400" aria-hidden />
                  <span className="sr-only">Warning: no assets found with this ticket.</span>
                </>
              )}
              {t.ticket}
              <button
                aria-label={`Remove ${t.ticket}`}
                onClick={() => mutation.mutate({ iid: instanceId, op: "remove", ticket: t.ticket })}
                disabled={mutation.isPending}
                className="rounded p-0.5 text-muted hover:bg-panel hover:text-ink"
              >
                <X size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
