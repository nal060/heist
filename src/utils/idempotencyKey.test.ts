import { describe, it, expect, afterEach } from 'vitest';
import { generateIdempotencyKey } from './idempotencyKey';

const originalCrypto = globalThis.crypto;

afterEach(() => {
  Object.defineProperty(globalThis, 'crypto', { value: originalCrypto, configurable: true });
});

describe('generateIdempotencyKey', () => {
  it('uses crypto.randomUUID when available', () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: { randomUUID: () => 'fixed-uuid' },
      configurable: true,
    });
    expect(generateIdempotencyKey()).toBe('fixed-uuid');
  });

  it('falls back to a unique token when randomUUID is unavailable', () => {
    Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
    const a = generateIdempotencyKey();
    const b = generateIdempotencyKey();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(0);
  });
});
