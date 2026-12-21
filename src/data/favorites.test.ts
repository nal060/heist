import { describe, it, expect, vi, beforeEach } from 'vitest';

// Every builder call resolves to `result`, so each write can be made to fail.
let result: { data: unknown; error: { message: string } | null } = { data: null, error: null };
function from() {
  const builder: Record<string, unknown> = {};
  for (const m of ['upsert', 'delete', 'select', 'eq']) builder[m] = () => builder;
  builder.then = (resolve: (v: unknown) => void) => resolve(result);
  return builder;
}
vi.mock('../lib/supabase', () => ({ supabase: { from: () => from() } }));

const data = await import('./index');

beforeEach(() => { result = { data: null, error: null }; });

describe('favorite writes fail loudly so the optimistic heart is reverted', () => {
  const writes = [
    ['addFavoriteBag', () => data.addFavoriteBag('u1', 'b1')],
    ['removeFavoriteBag', () => data.removeFavoriteBag('u1', 'b1')],
    ['addFavoriteBusiness', () => data.addFavoriteBusiness('u1', 'biz1')],
    ['removeFavoriteBusiness', () => data.removeFavoriteBusiness('u1', 'biz1')],
  ] as const;

  it.each(writes)('%s throws when the database rejects the write', async (_name, call) => {
    result = { data: null, error: { message: 'new row violates row-level security policy' } };
    await expect(call()).rejects.toThrow();
  });

  it.each(writes)('%s resolves when the write succeeds', async (_name, call) => {
    await expect(call()).resolves.toBeUndefined();
  });
});

describe('favorite id reads', () => {
  it('throw on error instead of looking like "no favorites"', async () => {
    result = { data: null, error: { message: 'offline' } };
    await expect(data.getFavoriteBusinessIds('u1')).rejects.toThrow();
    await expect(data.getFavoriteBagIds('u1')).rejects.toThrow();
  });
});
