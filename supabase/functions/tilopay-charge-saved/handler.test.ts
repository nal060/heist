import { describe, it, expect, vi } from 'vitest';
import {
  handleChargeSaved,
  type ChargeDeps,
  type ChargeSavedInput,
  type IdempotencyOutcome,
} from './handler.ts';

// Documented Tilopay bodies (see tilopay-logic.test.ts).
const APPROVED = { type: '200', response: '1', order_id: '12135', auth: '123456' };
const DECLINED = { type: '300', result: 'Message error' };

const INPUT: ChargeSavedInput = {
  userId: 'user1',
  userEmail: 'a@b.com',
  orderId: 'order1',
  paymentMethodId: 'pm1',
  idempotencyKey: 'idem-1',
};

// Full happy-path deps; override per test. Side-effecting methods are spies so we can
// assert exactly which DB writes ran.
function makeDeps(overrides: Partial<ChargeDeps> = {}): ChargeDeps {
  return {
    currency: 'USD',
    generateOrderNumber: (id: string) => `HEIST-${id}`,
    getPaymentMethod: vi.fn(async () => ({
      id: 'pm1', user_id: 'user1', card_token: 'tok', is_active: true,
    })),
    getPaymentByOrder: vi.fn(async () => ({
      id: 'pay1', total: 6.41, payment_status: 'pending', tilopay_business_account_id: 'acct1',
    })),
    getOrder: vi.fn(async () => ({ surplus_bag_id: 'bag1', user_id: 'user1', status: 'reserved' })),
    getBusinessIdForBag: vi.fn(async () => 'biz1'),
    getActiveTilopayAccountId: vi.fn(async () => 'acct1'),
    charge: vi.fn(async () => ({ httpOk: true, body: APPROVED })),
    markPaymentCompleted: vi.fn(async () => {}),
    markPaymentFailed: vi.fn(async () => {}),
    insertPaymentEvent: vi.fn(async () => {}),
    claimIdempotency: vi.fn(async (): Promise<IdempotencyOutcome> => ({ status: 'claimed' })),
    resolveIdempotency: vi.fn(async () => {}),
    releaseOrder: vi.fn(async () => {}),
    ...overrides,
  };
}

// A fake that emulates the DB's UNIQUE(idempotency_key) claim: the first caller to reach it
// for a key wins ('claimed'); later callers see the current state. Check-and-set is
// synchronous, so it is atomic under JS's single-threaded model — exactly like the DB row.
function makeIdempotencyStore() {
  const rows = new Map<string, { attempt_status: string; tilopay_order_id: string | null }>();
  return {
    claim: vi.fn(async ({ key }: { key: string }): Promise<IdempotencyOutcome> => {
      const existing = rows.get(key);
      if (!existing) {
        rows.set(key, { attempt_status: 'in_flight', tilopay_order_id: null });
        return { status: 'claimed' };
      }
      if (existing.attempt_status === 'succeeded') {
        return { status: 'succeeded', tilopayOrderId: existing.tilopay_order_id };
      }
      if (existing.attempt_status === 'failed') return { status: 'failed' };
      return { status: 'in_flight' };
    }),
    resolve: vi.fn(async ({ key, status, tilopayOrderId }:
      { key: string; status: 'succeeded' | 'failed'; tilopayOrderId: string | null }) => {
      rows.set(key, { attempt_status: status, tilopay_order_id: tilopayOrderId });
    }),
  };
}

describe('handleChargeSaved — happy path', () => {
  it('charges, completes the payment, logs an approved event', async () => {
    const deps = makeDeps();
    const res = await handleChargeSaved(deps, INPUT);

    expect(res).toEqual({ status: 200, body: { success: true, tilopay_order_id: '12135' } });
    expect(deps.markPaymentCompleted).toHaveBeenCalledWith('order1', '12135');
    expect(deps.markPaymentFailed).not.toHaveBeenCalled();
    expect(deps.insertPaymentEvent).toHaveBeenCalledWith(
      expect.objectContaining({ payment_id: 'pay1', tilopay_order_id: '12135', parsed_status: 'approved' }),
    );
  });

  it('charges with the server-side amount, currency, order number and card token', async () => {
    const deps = makeDeps();
    await handleChargeSaved(deps, INPUT);

    expect(deps.charge).toHaveBeenCalledWith({
      card: 'tok',
      amount: 6.41,
      currency: 'USD',
      orderNumber: 'HEIST-order1',
      email: 'a@b.com',
    });
  });
});

describe('handleChargeSaved — auth & ownership guards (no charge, no writes)', () => {
  it('404 when the payment method is missing', async () => {
    const deps = makeDeps({ getPaymentMethod: vi.fn(async () => null) });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Payment method not found or inactive' });
    expect(deps.charge).not.toHaveBeenCalled();
  });

  it('404 when the payment method is inactive', async () => {
    const deps = makeDeps({
      getPaymentMethod: vi.fn(async () => ({ id: 'pm1', user_id: 'user1', card_token: 't', is_active: false })),
    });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res.status).toBe(404);
  });

  it('403 when the payment method belongs to another user', async () => {
    const deps = makeDeps({
      getPaymentMethod: vi.fn(async () => ({ id: 'pm1', user_id: 'someone-else', card_token: 't', is_active: true })),
    });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res).toEqual({ status: 403, body: { error: 'Forbidden' } });
    expect(deps.charge).not.toHaveBeenCalled();
  });

  it('403 when the order belongs to another user', async () => {
    const deps = makeDeps({
      getOrder: vi.fn(async () => ({ surplus_bag_id: 'bag1', user_id: 'someone-else' })),
    });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res.status).toBe(403);
    expect(deps.charge).not.toHaveBeenCalled();
  });
});

describe('handleChargeSaved — payment/order/business preconditions', () => {
  it('404 when there is no payment row for the order', async () => {
    const deps = makeDeps({ getPaymentByOrder: vi.fn(async () => null) });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res).toEqual({ status: 404, body: { error: 'Payment record not found for this order' } });
  });

  it('409 and does NOT re-charge when the order is already paid', async () => {
    const deps = makeDeps({
      getPaymentByOrder: vi.fn(async () => ({
        id: 'pay1', total: 6.41, payment_status: 'completed', tilopay_business_account_id: 'acct1',
      })),
    });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res).toEqual({ status: 409, body: { error: 'This order has already been paid' } });
    expect(deps.charge).not.toHaveBeenCalled();
    expect(deps.markPaymentCompleted).not.toHaveBeenCalled();
  });

  it('404 when the order is missing', async () => {
    const deps = makeDeps({ getOrder: vi.fn(async () => null) });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res).toEqual({ status: 404, body: { error: 'Order not found' } });
  });

  it('404 when the bag/business cannot be resolved', async () => {
    const deps = makeDeps({ getBusinessIdForBag: vi.fn(async () => null) });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res).toEqual({ status: 404, body: { error: 'Bag not found' } });
    expect(deps.charge).not.toHaveBeenCalled();
  });

  it('422 when the business has no active Tilopay account', async () => {
    const deps = makeDeps({ getActiveTilopayAccountId: vi.fn(async () => null) });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res).toEqual({ status: 422, body: { error: 'Business Tilopay account not active' } });
    expect(deps.charge).not.toHaveBeenCalled();
  });
});

describe('handleChargeSaved — decline & failure paths', () => {
  it('marks the payment failed and surfaces the decline reason from `result`', async () => {
    const deps = makeDeps({ charge: vi.fn(async () => ({ httpOk: true, body: DECLINED })) });
    const res = await handleChargeSaved(deps, INPUT);

    expect(res).toEqual({ status: 200, body: { success: false, error: 'Message error' } });
    expect(deps.markPaymentFailed).toHaveBeenCalledWith('order1');
    expect(deps.markPaymentCompleted).not.toHaveBeenCalled();
    expect(deps.insertPaymentEvent).toHaveBeenCalledWith(
      expect.objectContaining({ parsed_status: 'declined' }),
    );
  });

  it('treats a network error (httpOk false) as a failed charge', async () => {
    const deps = makeDeps({
      charge: vi.fn(async () => ({ httpOk: false, body: { error: 'fetch failed' } })),
    });
    const res = await handleChargeSaved(deps, INPUT);

    expect(res).toEqual({ status: 200, body: { success: false, error: 'fetch failed' } });
    expect(deps.markPaymentFailed).toHaveBeenCalledWith('order1');
  });

  it('does not mark completed when Tilopay returns 200 but response is not "1"', async () => {
    const deps = makeDeps({
      charge: vi.fn(async () => ({ httpOk: true, body: { type: '200', response: '0' } })),
    });
    const res = await handleChargeSaved(deps, INPUT);
    expect((res.body as { success: boolean }).success).toBe(false);
    expect(deps.markPaymentCompleted).not.toHaveBeenCalled();
  });
});

describe('handleChargeSaved — idempotency (Phase 3)', () => {
  it('claims before charging and resolves the key to succeeded on approval', async () => {
    const deps = makeDeps();
    await handleChargeSaved(deps, INPUT);

    expect(deps.claimIdempotency).toHaveBeenCalledWith({
      key: 'idem-1', orderId: 'order1', userId: 'user1', paymentId: 'pay1',
    });
    expect(deps.resolveIdempotency).toHaveBeenCalledWith({
      key: 'idem-1', status: 'succeeded', tilopayOrderId: '12135',
    });
  });

  it('resolves the key to failed on a decline', async () => {
    const deps = makeDeps({ charge: vi.fn(async () => ({ httpOk: true, body: DECLINED })) });
    await handleChargeSaved(deps, INPUT);
    expect(deps.resolveIdempotency).toHaveBeenCalledWith({
      key: 'idem-1', status: 'failed', tilopayOrderId: null,
    });
  });

  it('returns 409 and does NOT charge when a claim is already in flight', async () => {
    const deps = makeDeps({
      claimIdempotency: vi.fn(async (): Promise<IdempotencyOutcome> => ({ status: 'in_flight' })),
    });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res.status).toBe(409);
    expect(deps.charge).not.toHaveBeenCalled();
    expect(deps.markPaymentFailed).not.toHaveBeenCalled();
  });

  it('returns the prior success without re-charging when the key already succeeded', async () => {
    const deps = makeDeps({
      claimIdempotency: vi.fn(
        async (): Promise<IdempotencyOutcome> => ({ status: 'succeeded', tilopayOrderId: 'prior-9' }),
      ),
    });
    const res = await handleChargeSaved(deps, INPUT);
    expect(res).toEqual({ status: 200, body: { success: true, tilopay_order_id: 'prior-9' } });
    expect(deps.charge).not.toHaveBeenCalled();
    expect(deps.markPaymentCompleted).not.toHaveBeenCalled();
  });

  it('charges exactly once when two attempts race on the same idempotency key', async () => {
    const store = makeIdempotencyStore();
    const charge = vi.fn(async () => ({ httpOk: true, body: APPROVED }));
    const deps = makeDeps({
      charge,
      claimIdempotency: store.claim,
      resolveIdempotency: store.resolve,
    });

    const [a, b] = await Promise.all([
      handleChargeSaved(deps, INPUT),
      handleChargeSaved(deps, INPUT),
    ]);

    // Exactly one real charge; the loser is short-circuited (409 in-flight or the settled result).
    expect(charge).toHaveBeenCalledTimes(1);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('re-invoking after success does not charge a second time', async () => {
    const store = makeIdempotencyStore();
    const charge = vi.fn(async () => ({ httpOk: true, body: APPROVED }));
    const deps = makeDeps({ charge, claimIdempotency: store.claim, resolveIdempotency: store.resolve });

    const first = await handleChargeSaved(deps, INPUT);
    const second = await handleChargeSaved(deps, INPUT);

    expect(charge).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ status: 200, body: { success: true, tilopay_order_id: '12135' } });
    expect(second).toEqual({ status: 200, body: { success: true, tilopay_order_id: '12135' } });
  });
});

describe('handleChargeSaved — only reserved orders are charged', () => {
  it.each(['cancelled', 'collected', 'expired'])(
    'does not charge an order whose status is %s',
    async (status) => {
      const deps = makeDeps({
        getOrder: vi.fn(async () => ({ surplus_bag_id: 'bag1', user_id: 'user1', status })),
      });
      const res = await handleChargeSaved(deps, INPUT);

      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'Order is no longer reserved' });
      expect(deps.claimIdempotency).not.toHaveBeenCalled();
      expect(deps.charge).not.toHaveBeenCalled();
      expect(deps.markPaymentCompleted).not.toHaveBeenCalled();
    },
  );

  it('charges a reserved order', async () => {
    const deps = makeDeps({
      getOrder: vi.fn(async () => ({ surplus_bag_id: 'bag1', user_id: 'user1', status: 'reserved' })),
    });
    const res = await handleChargeSaved(deps, INPUT);

    expect(res.status).toBe(200);
    expect(deps.charge).toHaveBeenCalledTimes(1);
  });
});

describe('handleChargeSaved — a declined charge releases the stock', () => {
  it('cancels the order and restores stock when Tilopay declines', async () => {
    const deps = makeDeps({ charge: vi.fn(async () => ({ httpOk: true, body: DECLINED })) });
    const res = await handleChargeSaved(deps, INPUT);

    expect(res.body.success).toBe(false);
    expect(deps.markPaymentFailed).toHaveBeenCalledWith('order1');
    expect(deps.releaseOrder).toHaveBeenCalledTimes(1);
    expect(deps.releaseOrder).toHaveBeenCalledWith('order1');
  });

  it('does not release the order when the charge is approved', async () => {
    const deps = makeDeps();
    await handleChargeSaved(deps, INPUT);

    expect(deps.releaseOrder).not.toHaveBeenCalled();
  });

  it('still answers the user if releasing the order fails', async () => {
    const deps = makeDeps({
      charge: vi.fn(async () => ({ httpOk: true, body: DECLINED })),
      releaseOrder: vi.fn(async () => { throw new Error('db down'); }),
    });
    const res = await handleChargeSaved(deps, INPUT);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(false);
    expect(deps.resolveIdempotency).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'idem-1', status: 'failed' }),
    );
  });

  it('retries the release when a failed attempt is replayed', async () => {
    const deps = makeDeps({
      claimIdempotency: vi.fn(async (): Promise<IdempotencyOutcome> => ({ status: 'failed' })),
    });
    const res = await handleChargeSaved(deps, INPUT);

    expect(res.body).toEqual({ success: false, error: 'Charge failed' });
    expect(deps.charge).not.toHaveBeenCalled();
    expect(deps.releaseOrder).toHaveBeenCalledWith('order1');
  });
});
