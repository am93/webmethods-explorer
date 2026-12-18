/** The backend sends some timestamps without a timezone (e.g. "2026-12-18T07:44:30.2"); they are UTC.
 * `new Date()` would read those as local time, shifting them by the UTC offset. */
export function parseTs(s: string | null | undefined): Date | null {
  if (!s) return null;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s);
  const iso = /^\d{4}-\d{2}-\d{2}T/.test(s) && !hasZone ? `${s}Z` : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
