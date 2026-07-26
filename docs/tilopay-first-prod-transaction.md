# Tilopay — First Production Transaction Verification

A runbook to validate the tokenize → save → charge flow with **one real card in production**,
because the two things fake data can't prove are only observable in prod:

1. The **success** redirect shape — which field carries the reusable token (`token` vs `crd`).
   (Sandbox can't save cards; our only real capture so far is a *declined* redirect.)
2. That `processRecurrentPayment` actually accepts our saved token (the real charge contract).

Everything else (guards, response branching, request assembly, decline handling, money rounding)
is already covered by the Vitest suite (`npm test`). This run closes the last mile.

Do this **once**, with a small amount, and reverse/refund it immediately. Record the findings at
the bottom so this doc becomes the source of truth afterward.

---

## Prerequisites

- [ ] Real Tilopay **production** credentials configured (`TILOPAY_API_USER`, `TILOPAY_API_PASSWORD`,
      `TILOPAY_KEY`, `TILOPAY_CURRENCY`) in the edge-function env.
- [ ] `TILOPAY_MOCK` / `EXPO_PUBLIC_TILOPAY_MOCK` are **NOT** `true` (mock bypasses Tilopay).
- [ ] A real credit/debit card you control (personal card is fine — it will be refunded).
- [ ] DB access (Supabase SQL editor / dashboard) to inspect `payments` and `tilopay_payment_events`.
- [ ] A tiny, real, active bag to buy (or create one), belonging to a business whose
      `tilopay_business_accounts.account_status = 'active'`.
- [ ] Decide how you'll **read the redirect params** (see next section) — this is the whole point
      of the run; skip it and you learn nothing.

## Decide how you'll read the first redirect (critical)

`console.log` is **invisible in a release/TestFlight build**. Pick one:

- [ ] **Recommended — dev/preview build attached to Metro, pointed at prod Tilopay creds.** The
      existing logs in `src/components/payment/TilopayWebView.tsx` (`[TilopayWebView] shouldStartLoad
      params: …`) will print the real success params in the Metro console.
- [ ] **Release build only** — you can't see console logs; ask the dev to add a temporary, redacted
      on-screen capture of the redirect param keys first (token value masked). Don't ship a release
      test without this or you'll be blind.

---

## Run the transaction

### A. Tokenize (capture the success shape)
- [ ] In the app, go to Payment Methods → Add Card.
- [ ] Enter the real card on Tilopay's page and submit.
- [ ] **Capture the full redirect param dump** from the log (or on-screen capture).
- [ ] Record it in *Findings* below. Confirm specifically:
  - [ ] Which field holds the token — `token` or `crd`?
  - [ ] What is `code` on success? (decline was `"05"`)
  - [ ] What is `tokenize` on success? (decline was `"0"`)
  - [ ] Are `last-digits` and `brand` populated correctly?

### B. Save
- [ ] Card appears in Payment Methods with the correct last-4 and brand.
- [ ] Confirm a `payment_methods` row exists for your user with a non-empty `card_token`
      (server-side only — never exposed to the client).

### C. Charge
- [ ] Buy the small test bag with the saved card.
- [ ] The app reaches the order-confirmation screen (success), OR shows a specific decline reason.

### D. Verify in the DB
- [ ] `payments` row for the order is `payment_status = 'completed'` with a `tilopay_order_id`:
  ```sql
  select id, order_id, total, payment_status, tilopay_order_id,
         platform_fee_amount, business_net_amount, tax_amount
  from payments
  where order_id = '<ORDER_ID>';
  ```
- [ ] An approved event was logged:
  ```sql
  select event_type, parsed_status, http_endpoint, received_at
  from tilopay_payment_events
  where tilopay_order_id = '<TILOPAY_ORDER_ID>'
  order by received_at desc;
  ```
- [ ] The `orders` row moved to the expected state and inventory decremented as expected.

### E. Reverse / refund (do NOT leave the charge standing)
- [ ] Refund via `POST /api/v1/processModification`:
  ```json
  { "key": "<TILOPAY_KEY>", "orderNumber": "<orderNumber sent at charge>", "type": 2, "amount": "<amount>" }
  ```
  `type`: `1` = capture, `2` = refund, `3` = reversal. We capture immediately (`capture: '1'`),
  so use **`2` (refund)**. (Refunds aren't wired into the app yet — call this manually via the
  Tilopay dashboard or a one-off API call.)
- [ ] Confirm the refund/reversal succeeded on Tilopay's side.

---

## Post-run cleanup
- [ ] If the token field was `token` or `crd` → no code change needed.
- [ ] If it was a **different** field → update `src/utils/tilopayRedirect.ts` (one line) and its
      test fixtures in `src/utils/tilopayRedirect.test.ts`; run `npm test`.
- [ ] Remove the temporary debug logs in `src/components/payment/TilopayWebView.tsx`
      (`shouldStartLoad` + `onNavigationStateChange` `console.log`s).
- [ ] Remove any temporary on-screen redirect capture that was added for a release-build test.
- [ ] `npm test` and `npm run typecheck` green.

---

## Safety notes
- Use the **smallest** purchasable amount; refund immediately after verifying.
- The reusable card token is a payment credential — never log its raw value to a persisted store;
  redact to key-presence when capturing the shape.
- If the card saves but the charge fails, capture the decline reason (now surfaced from Tilopay's
  `result`/`description`) and the `tilopay_payment_events` row before retrying.

---

## Findings (fill in during the run)

**Date / tester:**

**Successful tokenize redirect params (redact the token value):**
```
paste here
```

**Confirmed:**
- Token field on success: `token` | `crd` | other → ____
- `code` on success: ____
- `tokenize` on success: ____
- Charge result: completed? ____  · `tilopay_order_id`: ____
- Refund/reversal reference: ____

**Code changes needed (if any):**
