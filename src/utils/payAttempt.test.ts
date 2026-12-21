import { describe, it, expect, vi } from 'vitest';
import { runPayAttempt, ChargeRequestError, type PayAttemptDeps } from './payAttempt';

function makeDeps(overrides: Partial<PayAttemptDeps> = {}): PayAttemptDeps {
  let n = 0;
  return {
    createOrder: vi.fn(async () => ({ id: 'order1' })),
    charge: vi.fn(async () => ({ success: true })),
    getPaymentStatus: vi.fn(async () => 'pending'),
    newKey: vi.fn(() => `key-${++n}`),
    ...overrides,
  };
}

describe('runPayAttempt', () => {
  it('creates one order and charges it once on the happy path', async () => {
    const deps = makeDeps();
    const res = await runPayAttempt(deps, null);

    expect(res).toEqual({ outcome: 'paid', orderId: 'order1', pending: null });
    expect(deps.createOrder).toHaveBeenCalledTimes(1);
    expect(deps.charge).toHaveBeenCalledWith('order1', 'key-1');
  });

  it('keeps the attempt when the charge result is unknown, and a retry reuses the same order and key', async () => {
    const charge = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ success: true });
    const deps = makeDeps({ charge });

    const first = await runPayAttempt(deps, null);
    expect(first.outcome).toBe('unknown');
    expect(first.pending).toEqual({ orderId: 'order1', idempotencyKey: 'key-1' });

    const second = await runPayAttempt(deps, first.pending);
    expect(second).toEqual({ outcome: 'paid', orderId: 'order1', pending: null });
    expect(deps.createOrder).toHaveBeenCalledTimes(1);
    expect(charge).toHaveBeenNthCalledWith(2, 'order1', 'key-1');
  });

  it('treats an unknown result as paid when the server already completed the payment', async () => {
    const deps = makeDeps({
      charge: vi.fn(async () => { throw new Error('This order has already been paid'); }),
      getPaymentStatus: vi.fn(async () => 'completed'),
    });
    const res = await runPayAttempt(deps, { orderId: 'order1', idempotencyKey: 'key-1' });

    expect(res).toEqual({ outcome: 'paid', orderId: 'order1', pending: null });
    expect(deps.createOrder).not.toHaveBeenCalled();
  });

  it('drops the attempt after a definite decline so the next try starts a fresh order', async () => {
    const deps = makeDeps({ charge: vi.fn(async () => ({ success: false })) });
    const res = await runPayAttempt(deps, null);

    expect(res).toEqual({ outcome: 'declined', orderId: 'order1', pending: null });
  });

  it('treats a 4xx rejection (e.g. inactive card) as a definite failure, not an unknown result', async () => {
    const deps = makeDeps({
      charge: vi.fn(async () => { throw new ChargeRequestError('Payment method not found', 404); }),
    });
    const res = await runPayAttempt(deps, null);

    expect(res).toEqual({ outcome: 'declined', orderId: 'order1', pending: null });
    expect(deps.getPaymentStatus).not.toHaveBeenCalled();
  });

  it('keeps the attempt on a 409 (charge already in progress)', async () => {
    const deps = makeDeps({
      charge: vi.fn(async () => { throw new ChargeRequestError('in progress', 409); }),
    });
    const res = await runPayAttempt(deps, null);

    expect(res.outcome).toBe('unknown');
    expect(res.pending).toEqual({ orderId: 'order1', idempotencyKey: 'key-1' });
  });

  it('keeps the attempt when the payment-status lookup also fails', async () => {
    const deps = makeDeps({
      charge: vi.fn(async () => { throw new Error('timeout'); }),
      getPaymentStatus: vi.fn(async () => { throw new Error('offline'); }),
    });
    const res = await runPayAttempt(deps, null);

    expect(res.outcome).toBe('unknown');
    expect(res.pending).toEqual({ orderId: 'order1', idempotencyKey: 'key-1' });
  });

  it('reports order-creation failures without charging', async () => {
    const deps = makeDeps({ createOrder: vi.fn(async () => { throw new Error('Agotado'); }) });
    const res = await runPayAttempt(deps, null);

    expect(res).toEqual({ outcome: 'orderFailed', message: 'Agotado', pending: null });
    expect(deps.charge).not.toHaveBeenCalled();
  });
});
