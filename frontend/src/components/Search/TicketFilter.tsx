import { Ticket, X } from "lucide-react";
import { selectionStore, useSelection } from "../../stores/selectionStore";

/**
 * The Ticket filter of the left panel: when set, the package list, the package tree and the asset search show only
 * what carries this ticket number (found in the node comments: change lines or free-form tickets). The text is shown upper-case;
 * consumers debounce and trim it and never send a blank ticket.
 */
export default function TicketFilter() {
  const value = useSelection((s) => s.ticketFilter);
  return (
    <div className="flex items-center gap-1.5 border-b border-line px-2 py-1.5">
      <label htmlFor="ticket-filter" className="flex shrink-0 items-center gap-1 text-xs text-muted">
        <Ticket size={12} aria-hidden /> Ticket
      </label>
      <div className="relative min-w-0 flex-1">
        <input
          id="ticket-filter"
          type="text"
          placeholder="XYZ-1234"
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          title="Show only packages and assets whose node comment names this ticket number (whole name)"
          value={value}
          onChange={(e) => selectionStore.setTicketFilter(e.target.value)}
          className="w-full rounded border border-control bg-surface py-0.5 pl-2 pr-6 font-mono text-xs uppercase placeholder:normal-case placeholder:text-muted focus:border-accent focus:outline-none"
        />
        {value && (
          <button
            aria-label="Clear ticket filter"
            onClick={() => selectionStore.setTicketFilter("")}
            className="absolute right-1 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
          >
            <X size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
