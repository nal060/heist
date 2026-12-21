// Runtime-agnostic orchestration for charging a saved card.
//
// All IO is injected via `ChargeDeps` so this can be integration-tested under Node/Vitest
// with fakes — no Deno, no live Supabase, no live Tilopay. The Deno `serve()` wrapper in
// index.ts builds the real deps (Supabase client + fetch + token) and maps the result to a
// Response. Status codes and messages here must match what index.ts returned before.

import { parseChargeResult } from '../_shared/tilopay-logic.ts'

export interface PaymentMethodRow {
  id: string
  user_id: string
  card_token: string
  is_active: boolean
}

export interface PaymentRow {
  id: string
  total: number
  payment_status: string
  tilopay_business_account_id: string | null
}

export interface OrderRow {
  surplus_bag_id: string
  user_id: string
  status: string
}

export interface ChargeParams {
  card: string
  amount: number
  currency: string
  orderNumber: string
  email: string | null
}

export type ParsedStatus = 'approved' | 'declined'

// Result of the atomic claim-before-charge. `claimed` = we own this charge and must proceed;
// the others are short-circuits that must NOT re-charge.
export type IdempotencyOutcome =
  | { status: 'claimed' }
  | { status: 'in_flight' }
  | { status: 'succeeded'; tilopayOrderId: string | null }
  | { status: 'failed' }

export interface ClaimIdempotencyInput {
  key: string
  orderId: string
  userId: string
  paymentId: string
}

export interface ResolveIdempotencyInput {
  key: string
  status: 'succeeded' | 'failed'
  tilopayOrderId: string | null
}

export interface PaymentEvent {
  payment_id: string
  tilopay_order_id: string | null
  parsed_status: ParsedStatus
  raw_payload: Record<string, unknown>
}

export interface ChargeDeps {
  getPaymentMethod(id: string): Promise<PaymentMethodRow | null>
  getPaymentByOrder(orderId: string): Promise<PaymentRow | null>
  getOrder(orderId: string): Promise<OrderRow | null>
  getBusinessIdForBag(bagId: string): Promise<string | null>
  getActiveTilopayAccountId(businessId: string): Promise<string | null>
  charge(params: ChargeParams): Promise<{ httpOk: boolean; body: Record<string, unknown> }>
  markPaymentCompleted(orderId: string, tilopayOrderId: string | null): Promise<void>
  markPaymentFailed(orderId: string): Promise<void>
  insertPaymentEvent(evt: PaymentEvent): Promise<void>
  claimIdempotency(input: ClaimIdempotencyInput): Promise<IdempotencyOutcome>
  resolveIdempotency(input: ResolveIdempotencyInput): Promise<void>
  releaseOrder(orderId: string): Promise<void>
  generateOrderNumber(orderId: string): string
  currency: string
}

export interface ChargeSavedInput {
  userId: string
  userEmail: string | null
  orderId: string
  paymentMethodId: string
  idempotencyKey: string
}

export interface HandlerResult {
  status: number
  body: Record<string, unknown>
}

export async function handleChargeSaved(
  deps: ChargeDeps,
  input: ChargeSavedInput,
): Promise<HandlerResult> {
  // 1. Payment method — must exist, be active, and belong to the caller.
  const paymentMethod = await deps.getPaymentMethod(input.paymentMethodId)
  if (!paymentMethod || !paymentMethod.is_active) {
    return { status: 404, body: { error: 'Payment method not found or inactive' } }
  }
  if (paymentMethod.user_id !== input.userId) {
    return { status: 403, body: { error: 'Forbidden' } }
  }

  // 2. Payment row + double-charge guard.
  const payment = await deps.getPaymentByOrder(input.orderId)
  if (!payment) {
    return { status: 404, body: { error: 'Payment record not found for this order' } }
  }
  if (payment.payment_status === 'completed') {
    return { status: 409, body: { error: 'This order has already been paid' } }
  }

  // 3. Order + ownership.
  const order = await deps.getOrder(input.orderId)
  if (!order) {
    return { status: 404, body: { error: 'Order not found' } }
  }
  if (order.user_id !== input.userId) {
    return { status: 403, body: { error: 'Forbidden' } }
  }
  // A cancelled order has already released its stock, so charging it bills for food nobody holds.
  if (order.status !== 'reserved') {
    return { status: 409, body: { error: 'Order is no longer reserved' } }
  }

  // 4. Bag → business.
  const businessId = await deps.getBusinessIdForBag(order.surplus_bag_id)
  if (!businessId) {
    return { status: 404, body: { error: 'Bag not found' } }
  }

  // 5. Business must have an active Tilopay account.
  const accountId = await deps.getActiveTilopayAccountId(businessId)
  if (!accountId) {
    return { status: 422, body: { error: 'Business Tilopay account not active' } }
  }

  // 6. Claim the idempotency key — the atomic double-charge guard. A unique insert wins the
  //    right to charge; a conflict means this exact attempt is already running or resolved,
  //    so we return that outcome instead of charging again. This is what actually closes the
  //    concurrency race; the payment_status check above stays only as cheap defense in depth.
  const claim = await deps.claimIdempotency({
    key: input.idempotencyKey,
    orderId: input.orderId,
    userId: input.userId,
    paymentId: payment.id,
  })
  if (claim.status === 'in_flight') {
    return { status: 409, body: { error: 'A charge for this order is already in progress' } }
  }
  if (claim.status === 'succeeded') {
    return { status: 200, body: { success: true, tilopay_order_id: claim.tilopayOrderId } }
  }
  if (claim.status === 'failed') {
    // The first release may have failed; release is idempotent, so retrying here is safe.
    await releaseSafely(deps, input.orderId)
    return { status: 200, body: { success: false, error: 'Charge failed' } }
  }

  // 7. Charge the saved card.
  const orderNumber = deps.generateOrderNumber(input.orderId)
  const { httpOk, body } = await deps.charge({
    card: paymentMethod.card_token,
    amount: payment.total,
    currency: deps.currency,
    orderNumber,
    email: input.userEmail,
  })

  const { approved, tilopayOrderId, errorMessage } = parseChargeResult(httpOk, body)

  if (approved) {
    await deps.markPaymentCompleted(input.orderId, tilopayOrderId)
    await deps.insertPaymentEvent({
      payment_id: payment.id,
      tilopay_order_id: tilopayOrderId,
      parsed_status: 'approved',
      raw_payload: body,
    })
    await deps.resolveIdempotency({ key: input.idempotencyKey, status: 'succeeded', tilopayOrderId })
    return { status: 200, body: { success: true, tilopay_order_id: tilopayOrderId } }
  }

  await deps.markPaymentFailed(input.orderId)
  await deps.insertPaymentEvent({
    payment_id: payment.id,
    tilopay_order_id: tilopayOrderId,
    parsed_status: 'declined',
    raw_payload: body,
  })
  await deps.resolveIdempotency({ key: input.idempotencyKey, status: 'failed', tilopayOrderId })
  await releaseSafely(deps, input.orderId)
  return { status: 200, body: { success: false, error: errorMessage ?? 'Charge failed' } }
}

// An unpaid order must not keep the stock; a release failure must not hide the decline from the user.
async function releaseSafely(deps: ChargeDeps, orderId: string): Promise<void> {
  try {
    await deps.releaseOrder(orderId)
  } catch (err) {
    console.error('releaseOrder failed after decline', orderId, err)
  }
}
