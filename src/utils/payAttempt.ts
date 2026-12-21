// One checkout pay attempt. Kept free of React so the double-charge rules are unit-tested.

export interface PendingPayAttempt {
  orderId: string;
  idempotencyKey: string;
}

// Carries the edge function's HTTP status so a definite rejection isn't mistaken for a lost response.
export class ChargeRequestError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}

// 4xx other than 409 (in progress / already paid) is rejected before any charge is attempted.
function isDefiniteRejection(e: unknown): boolean {
  if (!(e instanceof ChargeRequestError) || e.status === null) return false;
  return e.status >= 400 && e.status < 500 && e.status !== 409;
}

export interface PayAttemptDeps {
  createOrder(): Promise<{ id: string }>;
  charge(orderId: string, idempotencyKey: string): Promise<{ success: boolean }>;
  getPaymentStatus(orderId: string): Promise<string | null>;
  newKey(): string;
}

export type PayAttemptResult =
  | { outcome: 'paid'; orderId: string; pending: null }
  | { outcome: 'declined'; orderId: string; pending: null }
  | { outcome: 'unknown'; pending: PendingPayAttempt }
  | { outcome: 'orderFailed'; message: string; pending: null };

export async function runPayAttempt(
  deps: PayAttemptDeps,
  pending: PendingPayAttempt | null,
): Promise<PayAttemptResult> {
  let attempt = pending;
  if (!attempt) {
    try {
      const order = await deps.createOrder();
      attempt = { orderId: order.id, idempotencyKey: deps.newKey() };
    } catch (e) {
      return { outcome: 'orderFailed', message: (e as Error).message, pending: null };
    }
  }

  try {
    const result = await deps.charge(attempt.orderId, attempt.idempotencyKey);
    if (result.success) return { outcome: 'paid', orderId: attempt.orderId, pending: null };
    // A definite decline: the server released the order, so a retry needs a fresh one.
    return { outcome: 'declined', orderId: attempt.orderId, pending: null };
  } catch (e) {
    if (isDefiniteRejection(e)) return { outcome: 'declined', orderId: attempt.orderId, pending: null };
    // The charge may have gone through with the response lost; never start a second order for it.
    const status = await deps.getPaymentStatus(attempt.orderId).catch(() => null);
    if (status === 'completed') return { outcome: 'paid', orderId: attempt.orderId, pending: null };
    return { outcome: 'unknown', pending: attempt };
  }
}
