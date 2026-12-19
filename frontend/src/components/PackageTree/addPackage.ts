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
