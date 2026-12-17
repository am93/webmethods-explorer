import { useEffect, useState } from "react";
import type { SearchFilters } from "../../api/inventoryTypes";

export interface SearchState {
  q: string;
  filters: SearchFilters;
}
export const emptyFilters: SearchFilters = { package: "", type: "", deprecated: "any", extraction_status: "" };
export const emptySearch: SearchState = { q: "", filters: emptyFilters };
export const MIN_QUERY_LENGTH = 2;
export const SEARCH_DEBOUNCE_MS = 300;

export const isSearchActive = (q: string) => q.trim().length >= MIN_QUERY_LENGTH;

export function useDebouncedValue<T>(value: T, delayMs = SEARCH_DEBOUNCE_MS): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return v;
}
