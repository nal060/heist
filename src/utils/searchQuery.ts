// Characters with meaning inside a PostgREST `or=(col.ilike.%x%,…)` filter, plus ilike wildcards.
const UNSAFE_SEARCH_CHARS = /[,()"\\%_*]/g;

export function sanitizeSearchTerm(raw: string): string {
  return raw.replace(UNSAFE_SEARCH_CHARS, ' ').replace(/\s+/g, ' ').trim();
}
