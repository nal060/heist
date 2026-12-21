import { strings } from '../constants/strings';

function collectStrings(node: unknown, out: Set<string>): Set<string> {
  if (typeof node === 'string') out.add(node);
  else if (node && typeof node === 'object') {
    Object.values(node).forEach((child) => collectStrings(child, out));
  }
  return out;
}

// Every user-facing string the app defines; anything else (SQL, network, English) is technical.
const KNOWN_MESSAGES = collectStrings(strings, new Set<string>());

// Data functions must throw a bare strings.ts message for it to surface; anything appended falls back.
export function friendlyErrorMessage(err: unknown, fallback: string = strings.common.error): string {
  const message = err instanceof Error ? err.message : null;
  return message && KNOWN_MESSAGES.has(message) ? message : fallback;
}
