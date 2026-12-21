import { inventoryApi } from "../../api/inventoryApi";
import { selectionStore } from "../../stores/selectionStore";
import { ticketOf, ticketSeed } from "../../stores/graphSeeds";

/** Puts the package itself on the graph (package level). The graph then shows the packages it depends on
 * and the packages that depend on it - not one box per asset. */
export function addPackageToGraph(pkg: string): string {
  selectionStore.requestAddToGraph([`pkg:${pkg}`]);
  return `${pkg}: added to the graph with the packages it depends on and the packages that depend on it.`;
}

/** Puts every package with this ticket number on the graph (package level, seed `ticket:<T>`). Only the
 * entities with the ticket count as references of those packages. */
export function addTicketToGraph(ticket: string): string {
  const seed = ticketSeed(ticket);
  const t = ticketOf(seed);
  if (!t) return "Enter a ticket number first.";
  selectionStore.requestAddToGraph([seed]);
  return `Ticket ${t}: its packages added to the graph with the packages they depend on and the packages that depend on them (only entities with ${t} count).`;
}

const PAGE = 500;
/** Most entities one click puts on the graph (readability). */
export const MAX_TICKET_ENTITIES = 300;

/** Puts every entity (non-removed asset) with this ticket on the graph at entity level, so the graph switches to
 * the "By asset" view. At most {@link MAX_TICKET_ENTITIES}, in package / name order. */
export async function addTicketEntitiesToGraph(instanceId: string, ticket: string): Promise<string> {
  const t = ticketOf(ticketSeed(ticket));
  if (!t) return "Enter a ticket number first.";
  try {
    const ids: string[] = [];
    let total = 0;
    do {
      const page = await inventoryApi.ticketAssets(instanceId, t, PAGE, ids.length);
      total = page.total;
      if (!page.items.length) break;
      ids.push(...page.items.map((a) => a.id));
    } while (ids.length < Math.min(total, MAX_TICKET_ENTITIES));
    if (!ids.length) return `No entities with ticket ${t}.`;
    const added = ids.slice(0, MAX_TICKET_ENTITIES);
    selectionStore.requestAddToGraph(added);
    return total > added.length
      ? `Ticket ${t}: added ${added.length} of ${total} entities to the graph (limit ${MAX_TICKET_ENTITIES}).`
      : `Ticket ${t}: ${added.length} ${added.length === 1 ? "entity" : "entities"} added to the graph.`;
  } catch {
    return `Could not load the entities with ticket ${t}; nothing was added.`;
  }
}
