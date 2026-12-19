/** What the user put on the graph, kept apart per level so the Packages / Assets views can be switched. */
export type GraphView = "package" | "asset";

export interface GraphSeeds {
  /** Package names (package-level seeds). */
  packages: string[];
  /** Ticket numbers, upper-case (package-level seeds: every package with the ticket, only its ticketed entities count). */
  tickets: string[];
  /** Asset ids (entity-level seeds). */
  assets: string[];
  view: GraphView;
}

export const emptySeeds: GraphSeeds = { packages: [], tickets: [], assets: [], view: "package" };

export const PKG_PREFIX = "pkg:";
export const TICKET_PREFIX = "ticket:";

export const isTicketSeed = (id: string) => id.startsWith(TICKET_PREFIX);
/** Ticket number of a `ticket:<T>` seed, trimmed and upper-cased (the backend matches case-insensitively). */
export const ticketOf = (id: string) => id.slice(TICKET_PREFIX.length).trim().toUpperCase();
/** The `ticket:<T>` seed for a ticket number. */
export const ticketSeed = (ticket: string) => `${TICKET_PREFIX}${ticket.trim().toUpperCase()}`;

const union = (a: string[], b: string[]) => Array.from(new Set([...a, ...b]));

/**
 * `pkg:<name>` seeds go to the package list and `ticket:<T>` seeds to the ticket list (both switch to the package
 * view); anything else is an asset id.
 */
export function applyAddRequest(s: GraphSeeds, ids: string[]): GraphSeeds {
  const pk = ids.filter((i) => i.startsWith(PKG_PREFIX)).map((i) => i.slice(PKG_PREFIX.length));
  const tickets = ids.filter(isTicketSeed).map(ticketOf).filter(Boolean);
  const assets = ids.filter((i) => !i.startsWith(PKG_PREFIX) && !isTicketSeed(i));
  let next = s;
  if (pk.length) next = { ...next, packages: union(next.packages, pk), view: "package" };
  if (tickets.length) next = { ...next, tickets: union(next.tickets, tickets), view: "package" };
  if (assets.length) next = { ...next, assets: union(next.assets, assets), view: "asset" };
  return next;
}

export function withPackages(s: GraphSeeds, names: string[]): GraphSeeds {
  const merged = union(s.packages, names);
  return merged.length === s.packages.length ? s : { ...s, packages: merged };
}

/** Number of package-level seeds (packages and tickets). */
export const packageSeedCount = (s: GraphSeeds) => s.packages.length + s.tickets.length;

/**
 * Seeds in the form `buildRequest` understands (`pkg:` and `ticket:` -> package level, plain ids -> entity level).
 */
export function selectionFor(s: GraphSeeds): string[] {
  return s.view === "package" ? [...s.packages.map((p) => `${PKG_PREFIX}${p}`), ...s.tickets.map(ticketSeed)] : s.assets;
}

/** Human labels of the package-level seeds: package names, then `Ticket <T>`. */
export function seedLabels(s: GraphSeeds): string[] {
  return [...s.packages, ...s.tickets.map((t) => `Ticket ${t}`)];
}
