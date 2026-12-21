# Tilopay Implementation Plan

Phased plan to close the gaps in the Tilopay payment integration. Grounded in the
[Tilopay API](https://documenter.getpostman.com/view/12758640/TVKA5KUT) and the current
code (`supabase/functions/tilopay-*`, `src/data/payments.ts`, `src/data/index.ts`).

Refunds are intentionally **out of scope** for now (see [Out of scope](#out-of-scope)).

---

## Context

The saved-card *charging* path works and is PCI-safe (token handling is server-side, the PAN
never touches our servers). What's missing is everything needed to run a **marketplace** on
top of it: merchants never get paid, the charged amount is client-controlled, charges aren't
idempotent, a lost network response silently loses money, and a failed charge orphans
inventory. These phases fix that.

### Relevant endpoints

| Endpoint | Purpose |
|----------|---------|
| `POST /api/v1/login` | Bearer token (already used) |
| `POST /api/v1/processTokenize` | Hosted card tokenization (already used) |
| `POST /api/v1/processRecurrentPayment` | Charge a saved token — `{key, amount, currency, orderNumber, capture, email, card, hashVersion}` (already used) |
| `POST /api/v1/orders/liquidation/split` | **Split/liquidate a charged order to businesses** (see below) |
| `POST /api/v1/consult` | Query one transaction by `{key, orderNumber, merchantId}` — basis for reconciliation |
| `POST /api/v1/consultTransactions` | Query many by date range — basis for daily reconciliation |
| `POST /api/v1/processModification` | `type` 1=Capture, 2=Refund, 3=Reversal (future — refunds) |

### The split endpoint

Tilopay liquidates a *charged* order to businesses by their payout email. **MONCH is the merchant
of record**: we charge 100% to the platform, then call split to route each business its net —
the platform (owner account) automatically keeps the remainder (commission + tax).

Request (`POST /api/v1/orders/liquidation/split`):
```json
{
  "order_id": "1",                    // the Tilopay order id from the charge response
  "commerces": [
    { "email": "commerce-1@example.com", "amount": "7.5" }
  ],
  "lang": "es"
}
```
Response (`type: "200"`) echoes `splitted_orders`, including an implicit **owner** line for the
retained remainder. Example: a $33.00 order splitting `7.5` + `5.5` to two commerces leaves
`20.00` on the owner account — you specify only the business amounts; the platform's cut is the
leftover. For our single-business orders, `commerces` has exactly one entry = the business's net.

Charge and split are **two separate calls**, so split can fail after a successful charge and must
be retried independently (that's why we keep a settlement ledger with a split status).

**Scope decision — liquidate monthly, not per order.** Splitting per order incurs a per-split
cost, so liquidation runs **once per month (batched per merchant)**. During checkout we do *not*
split; we only record the accrual (merchant net vs MONCH). A month-end job performs the
liquidation. **Open item (pending Tilopay confirmation):** the documented split endpoint is keyed
to a single charged `order_id`, so how one monthly liquidation maps to a month of orders is
unconfirmed — it may be (a) one split per order run in a monthly batch, (b) one split per merchant
against an accumulated balance, or (c) an out-of-band bank transfer with the ledger as the only
source of truth. The ledger below **retains both** the per-order `tilopay_order_id`s and the
monthly rollup so any of the three works; the split-call step in the monthly job stays abstract
until confirmed.

### Cross-cutting decisions

- **Fee base.** Commission is charged on the **bag subtotal** (`discounted_price × quantity`),
  not on tax. ITBMS (7%) is a pass-through we remit; it is never part of the business's net.
- **Commission rate.** `tilopay_business_accounts.platform_fee_bps` currently defaults to
  `500` (5%). The plan's business model is a **25% commission** (`2500` bps). Set the real
  rate per business; keep it configurable (no hardcoding).
- **Amounts are integers-safe.** Compute money in cents server-side to avoid float drift; store
  as `numeric`.
- **Phase order note.** Phase 2 (server-authoritative pricing) is a *correctness prerequisite*
  for Phase 1 (you cannot accrue a fee on a client-controlled amount). They are numbered per
  request, but **Phase 2 must deploy with or before Phase 1.**

---

## Phase 1 — Merchant payout: accrual ledger + monthly liquidation

**Goal:** every completed charge records, once, how much is owed to the merchant vs kept by MONCH,
so the month-end balance is a **pure read** (no calculation). A monthly job then liquidates each
merchant's accumulated net.

### 1a. Accrue at charge time (the source of truth)

**Compute fee/net at charge success.** In `tilopay-charge-saved`, after a confirmed charge, compute
from the server-authoritative subtotal (Phase 2):
- `monch_commission = round(subtotal × platform_fee_bps / 10000)`
- `merchant_net = subtotal − monch_commission`
- `tax_amount = total − subtotal` (ITBMS pass-through — kept distinct from MONCH revenue)

Persist to the existing `payments` columns (`platform_fee_amount`, `business_net_amount`,
`tax_amount`, `tilopay_business_account_id`).

**Two ledger layers** (new migration), kept in lockstep by a **DB trigger** on `payments` that
fires when `payment_status → completed` — so the ledger is written in the same transaction as the
payment and can never drift:

- `settlement_lines` — immutable audit line, one per completed payment: `id, business_id,
  payment_id (unique), order_id, tilopay_order_id, gross_amount, merchant_net, monch_commission,
  tax_amount, period_year, period_month, created_at`. Retains `tilopay_order_id` so *any* monthly
  split mechanism (per-order or aggregate) is possible later.
- `merchant_monthly_settlements` — **the EOM source of truth**, one row per `(business_id,
  period_year, period_month)`, updated incrementally:
  ```sql
  INSERT INTO merchant_monthly_settlements (business_id, period_year, period_month,
      gross_total, merchant_net_total, monch_total, tax_total, order_count)
  VALUES (…)
  ON CONFLICT (business_id, period_year, period_month) DO UPDATE SET
      gross_total        = merchant_monthly_settlements.gross_total        + EXCLUDED.gross_total,
      merchant_net_total = merchant_monthly_settlements.merchant_net_total + EXCLUDED.merchant_net_total,
      monch_total        = merchant_monthly_settlements.monch_total        + EXCLUDED.monch_total,
      tax_total          = merchant_monthly_settlements.tax_total          + EXCLUDED.tax_total,
      order_count        = merchant_monthly_settlements.order_count        + 1;
  ```
  Plus liquidation state: `status ('open'|'liquidating'|'liquidated'), tilopay_split_reference,
  liquidated_at`. At month-end you `SELECT` this row — no summation over payments.

RLS: businesses read their own rows in both tables; writes are service-role only.

> If a charge is later reversed/refunded (future scope), the trigger must post a compensating
> negative line and decrement the rollup — noted so the incremental design stays correct.

### 1b. Monthly liquidation job — ⏸ DEFERRED (pending Tilopay confirmation)

**Do not build yet.** The split-call mechanism is unconfirmed (see the split-endpoint note above),
so hold this sub-phase until Tilopay confirms how a monthly liquidation maps to the per-`order_id`
split API. It is documented here only so that **1a captures the right data now** — once confirmed,
this becomes a self-contained addition with no rework of the ledger. Build 1a and the rest of the
plan around it in the meantime.

**Runtime (when built): a Supabase edge function scheduled by `pg_cron`** (via `pg_net` / scheduled functions).
Rationale: same stack as the DB and the reconcile job, direct DB access, no extra IAM or secret
distribution, and it comfortably fits edge-function limits at this scale (~320 merchants, monthly).
Use AWS Lambda + EventBridge only if the run outgrows edge-function wall-clock/CPU limits or the
team standardizes on AWS — premature now.

The job (`tilopay-monthly-liquidation`):
1. Selects `merchant_monthly_settlements` rows for the **closed** month with `status='open'`.
2. Per merchant, flips `status='liquidating'`, performs the liquidation (**split-call mechanism
   pending Tilopay confirmation — see the split-endpoint note above**), then sets
   `status='liquidated'` with `tilopay_split_reference` + `liquidated_at`. Emit `split_liquidation`
   events.
3. **Idempotent/resumable:** only `open` rows are processed and the status transition guards against
   double-paying, so a re-run is safe. Failures leave the row `open`/`liquidating` with a logged
   error for the next run.

### 1c. Business visibility

Surface current-month accrued (owed) and past-month liquidated totals on the existing business
payout screen (`app/business-payout-settings.tsx`) via a new `src/data/business.ts` query that
reads `merchant_monthly_settlements` directly.

**Files:** `supabase/functions/tilopay-charge-saved/index.ts`, new
`supabase/functions/tilopay-monthly-liquidation/index.ts`,
`supabase/functions/_shared/tilopay.ts` (a `liquidate()` helper once the mechanism is confirmed),
new migration `supabase/migrations/20260726_settlement_ledger.sql` (tables + trigger + cron),
`src/data/business.ts`, `app/business-payout-settings.tsx`, `src/types/index.ts`.

**Verify:** run several mock charges for one business in a month → assert each writes an immutable
`settlement_lines` row and the single `merchant_monthly_settlements` row's totals equal the sum
(and `SELECT` needs no calculation). Assert `merchant_net + monch_commission == subtotal` and
`tax_total` is separate. Run the monthly job for a closed month → rows flip to `liquidated` with a
reference; re-run → no double-liquidation.

---

## Phase 2 — Server-authoritative pricing (fix client-controlled charge)

**Goal:** the server, not the client, decides what is charged. Today `createOrder` trusts
`input.total` and the charge uses `payment.total` — a tampered client can pay $0.01.

**Changes**
1. **`create_order` Postgres RPC** (`SECURITY DEFINER`): inputs `bag_id`, `quantity` (and the
   Phase 3 idempotency key). It:
   - reads `discounted_price`, `pickup_*`, `date`, and availability from `surplus_bags`;
   - computes `subtotal = discounted_price × quantity`, `tax = round(subtotal × 0.07)`,
     `total = subtotal + tax` (tax rate as a single server-side constant);
   - performs the guarded reservation (Phase 5) and inserts the `orders` + `payments` rows in
     one transaction.
2. **Trim the client contract.** `CreateOrderInput` becomes `{ bagId, quantity }` only. The
   checkout screen keeps its price math **for display only**; it is no longer authoritative.
3. `src/data/index.ts::createOrder` calls the RPC and returns the row.

**Files:** new migration `supabase/migrations/20260712_create_order_rpc.sql`,
`src/data/index.ts`, `app/checkout/[bagId].tsx`.

**Verify:** call `createOrder` with a manipulated total (via a crafted request) → assert the
persisted `payments.total` equals the server recomputation, not the client value. Normal
checkout still succeeds with correct totals.

---

## Phase 3 — Idempotency & double-charge protection

**Goal:** a retry or double-tap never charges twice; wire the unused
`payment_idempotency_keys` table.

**Changes**
1. **Stable `orderNumber`.** Change `generateOrderNumber` from `HEIST-{orderId}-{Date.now()}`
   to a deterministic `HEIST-{orderId}` (optionally `-{attempt}`). Tilopay dedups by
   `orderNumber`, and `consult` (Phase 4) can then find the transaction.
2. **Claim-before-charge.** The client generates a per-attempt idempotency UUID and passes it to
   `chargeSavedCard`. The edge function inserts into `payment_idempotency_keys` (unique on
   `idempotency_key`) with `attempt_status='in_flight'`, `locked_until = now() + 5 min`:
   - insert conflict + still `in_flight` → return 409 (charge already running);
   - existing + `succeeded` → return the prior success (no re-charge);
   - insert wins → proceed to charge, then set `succeeded`/`failed` + `resolved_at`.
   This atomic unique-insert **replaces** the current read-then-act `payment_status ===
   'completed'` check, which has a concurrency race.

**Files:** `supabase/functions/_shared/tilopay.ts`,
`supabase/functions/tilopay-charge-saved/index.ts`, `src/data/payments.ts`,
`app/checkout/[bagId].tsx`.

**Verify:** fire two concurrent `chargeSavedCard` calls with the same idempotency key → exactly
one charge occurs (assert single `tilopay_payment_events` charge row); the second returns the
first's result. Re-invoke after success → no second charge.

---

## Phase 4 — Charge reconciliation (recover lost responses)

**Goal:** fix the "charged but marked failed" money-loss path. Tilopay has **no push webhook**
in this API, so recovery is poll-based via `consult` / `consultTransactions`.

**Changes**
1. **Don't finalize on network error.** In the charge `catch`, mark the payment `processing`
   (not `failed`) and leave the idempotency key `in_flight`/`timed_out`.
2. **`tilopay-reconcile` edge function:** for payments in `processing`/`pending` older than N
   seconds, call `POST /api/v1/consult {key, orderNumber, merchantId}` and resolve to
   `completed` (→ the Phase 1a trigger writes the accrual ledger) or `failed` (→ run the Phase 5
   inventory restore + cancel the order). Emit `status_poll` / `callback_received` events (types
   already exist). Monthly liquidation is out of this job's scope (deferred — Phase 1b).
3. **Daily reconciliation:** a scheduled run (Supabase `pg_cron` or scheduled function) uses
   `consultTransactions` for the day to detect any drift between Tilopay and our `payments`
   table — satisfies the plan's "conciliación diaria pagos ↔ órdenes."

**Files:** new `supabase/functions/tilopay-reconcile/index.ts`,
`supabase/functions/tilopay-charge-saved/index.ts`, new migration for the cron schedule.

**Verify:** simulate a lost response (mock the fetch to throw *after* a mock "charge") → payment
lands `processing`; run reconcile → it flips to the true Tilopay state and the accrual or
restore runs accordingly.

---

## Phase 5 — Inventory atomicity (reserve + event-driven release)

**Goal:** never oversell, and never orphan inventory on a failed charge — without a timed hold.

**Changes**
1. **Guarded reserve.** Replace `decrement_bag_quantity` (which floors at 0 and can't reject)
   with `reserve_bag_quantity(bag_id, amount) RETURNS boolean`:
   ```sql
   UPDATE surplus_bags
      SET quantity_available = quantity_available - amount,
          status = CASE WHEN quantity_available - amount = 0 THEN 'sold_out' ELSE status END,
          updated_at = now()
    WHERE id = bag_id AND quantity_available >= amount;   -- row lock serializes concurrent buyers
   -- return (ROW_COUNT = 1); false => reject "sold out"
   ```
   Fold this into the Phase 2 `create_order` RPC so reserve + order + payment are one
   transaction; `false` → `RAISE EXCEPTION` → nothing persists. The existing
   `CHECK (quantity_available >= 0)` is the backstop. Delete the JS pre-check in `createOrder`.
2. **Guarded restore.** Add `restore_bag_quantity(bag_id, amount)` (increment, capped at
   `quantity_total`, and flip `sold_out → active` if it reopens). Call it on the release paths:
   - charge failed (Phase 3/4 failure branch),
   - `cancelOrder` and `cancelBag` (currently they cancel orders but **never** return stock).
3. Because saved-card charging is synchronous, the happy path has no reservation window to time
   out. The only leak is an edge-function crash mid-charge, which Phase 4 reconciliation cleans
   up (a `processing` payment that `consult` reports failed → cancel + restore).

**Files:** new migration `supabase/migrations/20260712_atomic_reserve.sql` (reserve/restore fns
+ updated `create_order`), `src/data/index.ts`, `src/data/business.ts` (`cancelOrder`,
`cancelBag`), `supabase/functions/tilopay-charge-saved/index.ts` and `tilopay-reconcile`.

**Verify:** two concurrent buyers of the last bag → exactly one order created, the other gets
"sold out," and `quantity_available` never goes negative. Force a charge failure → the reserved
quantity is restored and the order is cancelled.

---

## Phase 6 — Hardening

**Goal:** production-readiness cleanup around the edges.

**Changes**
- **Response mapping / 3DS.** Map Tilopay response/`type` codes to specific user-facing messages
  instead of the generic "Charge failed"; detect and surface any SCA/3DS challenge on
  `processRecurrentPayment` rather than treating it as a decline.
- **Card metadata trust.** Stop trusting client-supplied `card_last_four`/`card_brand`/expiry in
  `tilopay-save-card`; derive/validate from Tilopay (via `consult` or the tokenization callback).
  At minimum validate the brand enum and last-4 format server-side.
- **Business Tilopay onboarding.** Flow to set `tilopay_user_id` + `tilopay_payout_email` and
  move `account_status` `pending → active` (charging already requires `active`); wire to
  `app/business-payout-settings.tsx`.
- **Cleanup.** Remove `console.log(body)` in `tilopay-save-card` (it logs card metadata); make
  `setDefaultPaymentMethod` atomic via an RPC; confirm `amount` formatting matches Tilopay's
  expectation (string with 2 decimals vs number) against a `consult` response.

**Files:** `supabase/functions/tilopay-save-card/index.ts`,
`supabase/functions/tilopay-charge-saved/index.ts`, `src/data/payments.ts`,
`app/business-payout-settings.tsx`, `src/data/business.ts`.

**Verify:** save-card no longer logs PII; a declined charge shows a specific reason; a business
cannot be charged against until its account is `active`.

---

## Out of scope

- **Refunds / reversals.** When built, use `POST /api/v1/processModification` with `type=2`
  (refund) or `type=3` (reversal); the `refund_requests` table and `refund_initiated` event type
  already exist to support it.
- **Yappy** as a second payment method (plan lists it; not implemented anywhere).
- The M12 service-fee "bump" and promoted-listing revenue — config/roadmap, not payment plumbing.

## Suggested sequencing

Phase 2 + Phase 5 first (they share the `create_order` RPC and make amounts and inventory
trustworthy) → Phase 3 (idempotency) → Phase 1a (accrual ledger — the EOM source of truth; 1b
liquidation deferred pending Tilopay confirmation) → Phase 4 (reconciliation) → Phase 6
(hardening).
