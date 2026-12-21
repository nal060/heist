import { describe, it, expect, vi, beforeEach } from 'vitest';
import { strings } from '../constants/strings';

// Minimal chainable fake of the supabase query builder: records filters, resolves to `result`.
interface FakeQuery {
  table: string;
  update: Record<string, unknown> | null;
  filters: [string, unknown][];
}
const queries: FakeQuery[] = [];
let result: { data: unknown; error: { message: string } | null } = { data: null, error: null };
const rpc = vi.fn(async () => ({ error: null }));

function from(table: string) {
  const q: FakeQuery = { table, update: null, filters: [] };
  queries.push(q);
  const builder = {
    update(values: Record<string, unknown>) { q.update = values; return builder; },
    eq(col: string, val: unknown) { q.filters.push([col, val]); return builder; },
    select() { return builder; },
    maybeSingle: async () => result,
  };
  return builder;
}

vi.mock('../lib/supabase', () => ({ supabase: { from: (t: string) => from(t), rpc } }));

const { collectOrder, cancelOrder } = await import('./business');

beforeEach(() => {
  queries.length = 0;
  rpc.mockClear();
  result = { data: null, error: null };
});

describe('collectOrder', () => {
  it('only collects an order that is still reserved, with a full timestamp', async () => {
    result = { data: { id: 'o1' }, error: null };
    await collectOrder('o1');

    expect(queries[0].filters).toEqual([['id', 'o1'], ['status', 'reserved']]);
    expect(String(queries[0].update?.collected_at)).toMatch(/T\d{2}:\d{2}/);
  });

  it('fails with a friendly message when the order was already cancelled or collected', async () => {
    result = { data: null, error: null };
    await expect(collectOrder('o1')).rejects.toThrow(strings.businessOrders.notReserved);
  });

  it('never shows raw database text', async () => {
    result = { data: null, error: { message: 'new row violates row-level security policy' } };
    await expect(collectOrder('o1')).rejects.toThrow(strings.businessOrders.collectFailed);
  });
});

describe('cancelOrder', () => {
  it('fails with a friendly message instead of silently succeeding when nothing was cancelled', async () => {
    result = { data: null, error: null };
    await expect(cancelOrder('o1')).rejects.toThrow(strings.businessOrders.notReserved);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('restores stock once for a reserved order', async () => {
    result = { data: { surplus_bag_id: 'bag1', quantity: 2 }, error: null };
    await cancelOrder('o1');

    expect(queries[0].filters).toEqual([['id', 'o1'], ['status', 'reserved']]);
    expect(rpc).toHaveBeenCalledWith('restore_bag_quantity', { bag_id: 'bag1', amount: 2 });
  });
});
