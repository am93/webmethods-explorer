/** Same shape the backend accepts (and the node-comment parser recognises): letters/digits, a dash, 1-12 digits. */
export const TICKET_RE = /^[A-Za-z][A-Za-z0-9]*-[0-9]{1,12}$/;

/** Upper-cased ticket, or null when the text (trimmed) is not a valid ticket. */
export function normalizeTicket(text: string): string | null {
  const t = text.trim();
  return TICKET_RE.test(t) ? t.toUpperCase() : null;
}

const TICKET_KEY_RE = /^([A-Za-z][A-Za-z0-9]*)-([0-9]+)$/;

/** Natural ticket order like the backend: by prefix, then by number (XYZ-2 before XYZ-10); other text after
 * the well-formed tickets of the same prefix. */
export function compareTickets(a: string, b: string): number {
  const ma = TICKET_KEY_RE.exec(a);
  const mb = TICKET_KEY_RE.exec(b);
  const pa = ma ? ma[1] : a;
  const pb = mb ? mb[1] : b;
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (ma && mb) return Number(ma[2]) - Number(mb[2]) || (a < b ? -1 : a > b ? 1 : 0);
  if (ma || mb) return ma ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface ParsedTickets {
  /** New, valid, upper-cased tickets in input order (no duplicates). */
  valid: string[];
  /** Entries that are not tickets (as typed, de-duplicated). */
  invalid: string[];
  /** Valid tickets that were given twice or are already in the pool. */
  duplicates: string[];
}

/** Split pasted text on spaces, commas, semicolons and newlines; validate, upper-case and de-duplicate. */
export function parseTickets(text: string, existing: Iterable<string> = []): ParsedTickets {
  const have = new Set([...existing].map((t) => t.toUpperCase()));
  const out: ParsedTickets = { valid: [], invalid: [], duplicates: [] };
  for (const part of text.split(/[\s,;]+/)) {
    if (!part) continue;
    const t = normalizeTicket(part);
    if (!t) {
      if (!out.invalid.includes(part)) out.invalid.push(part);
    } else if (have.has(t)) {
      if (!out.duplicates.includes(t)) out.duplicates.push(t);
    } else {
      have.add(t);
      out.valid.push(t);
    }
  }
  return out;
}
