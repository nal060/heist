// A per-attempt key that makes the charge Edge Function idempotent: the same key can never
// charge twice. Prefers the platform's crypto UUID; falls back to a time + random token when
// `crypto.randomUUID` is unavailable (older Hermes), which is unique enough for this purpose.
export function generateIdempotencyKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const rand = () => Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${rand()}-${rand()}`;
}
