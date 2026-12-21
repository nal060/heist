# Overnight loop log — 2026-12-21

Base: `bugfix/payments` @ e770b15 (start SHA)
Start gate: VERIFY: PASS — tsc ✓ | vitest 67 passed | lint 0 errors, 26 warnings (baseline 26) | rules ✓

## PRs

| # | PR | Task | Tests before → after |
|---|----|------|----------------------|
| 1 | https://github.com/nal060/heist/pull/23 | K1 charge only reserved orders (703e391) | 67 → 71 |
| 2 | https://github.com/nal060/heist/pull/24 | K1 create_order rejects paused/cancelled bags (e4ce544) | 67 → 70 |
| 3 | https://github.com/nal060/heist/pull/25 | K2 release stock on declined charge (23e6c84, includes #23) | 67 → 75 |
| 4 | https://github.com/nal060/heist/pull/26 | K3 one order + one charge per attempt (0739309) | 67 → 75 |
| 5 | https://github.com/nal060/heist/pull/27 | K4+K5 re-check price/stock before paying (2d27c55, includes #26) | 67 → 80 |
| 6 | https://github.com/nal060/heist/pull/28 | K7 collect/cancel only reserved orders (cfad71c) | 67 → 72 |
| 7 | https://github.com/nal060/heist/pull/29 | F1 lock down restore_bag_quantity (e3ae00d) | 67 → 67 (+ psql proof) |
| 8 | https://github.com/nal060/heist/pull/30 | F2 local date instead of UTC (520099d) | 67 → 71 |
| 9 | https://github.com/nal060/heist/pull/31 | F3 one day-of-week encoding (446d8c2) | 67 → 70 |
| 10 | https://github.com/nal060/heist/pull/32 | F5 search special characters (078bd0a) | 67 → 72 |
| 11 | https://github.com/nal060/heist/pull/33 | F6 favorites revert + clear on sign-out (0c6d800) | 67 → 76 |
| 12 | https://github.com/nal060/heist/pull/34 | F7 order history/profile null-safe (897fb43) | 67 → 69 |
| 13 | https://github.com/nal060/heist/pull/35 | K6 no raw errors in business screens (48589fe + fix 4cc3935) | 67 → 70 |

## How to merge (read first)
- **#25 includes #23's commit**, and **#27 includes #26's commit**, because each pair changes the same lines. Merge **#25** and close #23 as superseded. Merge **#27** and close #26 as superseded. Merging both PRs of a pair conflicts in the test file and in the checkout screen.
- **Small conflicts, resolved by keeping both sides:** #24 conflicts with #26/#27 in `strings.ts` (both add keys under `checkout`), and with #32 in `src/data/index.ts` (both add an import after the supabase import).
- **Everything else merges independently** (checked pairwise with `git merge-tree`).
- **Migrations needing `supabase db push` by a human after merge:** #24 (`create_order` status check), #25 (`release_unpaid_order`), #29 (`restore_bag_quantity` lockdown). None were applied to the live DB.

## Final audit
Every PR branch head was re-checked from a clean local DB (`supabase db reset --local`, then `verify.sh origin/bugfix/payments`):
```
bugfix/charge-only-reserved-orders | exit=0 | Tests  71 passed | VERIFY: PASS (0 warning(s))
bugfix/create-order-rejects-unavailable-bags | exit=0 | Tests  70 passed | VERIFY: PASS (0 warning(s))
bugfix/release-stock-on-declined-charge | exit=0 | Tests  75 passed | VERIFY: PASS (0 warning(s))
bugfix/checkout-no-double-charge | exit=0 | Tests  75 passed | VERIFY: PASS (0 warning(s))
bugfix/checkout-recheck-price-and-stock | exit=0 | Tests  80 passed | VERIFY: PASS (0 warning(s))
bugfix/order-status-transition-guards | exit=0 | Tests  72 passed | VERIFY: PASS (0 warning(s))
bugfix/lock-down-restore-bag-quantity | exit=0 | Tests  67 passed | VERIFY: PASS (0 warning(s))
bugfix/local-date-not-utc | exit=0 | Tests  71 passed | VERIFY: PASS (0 warning(s))
bugfix/day-of-week-encoding | exit=0 | Tests  70 passed | VERIFY: PASS (0 warning(s))
bugfix/search-special-characters | exit=0 | Tests  72 passed | VERIFY: PASS (0 warning(s))
bugfix/favorites-fail-loudly | exit=0 | Tests  76 passed | VERIFY: PASS (0 warning(s))
bugfix/order-history-deleted-bags | exit=0 | Tests  69 passed | VERIFY: PASS (0 warning(s))
bugfix/no-raw-errors-business-screens | exit=0 | Tests  70 passed | VERIFY: PASS (0 warning(s))
```

## Process note
- **#35 was pushed with a failing gate.** Commit 48589fe went up while `verify.sh` printed `✗ tsc errors`. My command chain checked `grep`'s exit code instead of the gate's. The fix (4cc3935) was pushed within minutes, with a correction comment on the PR. After that, gate exit codes were checked explicitly, and the final audit above re-verified every branch.

## Skipped
- **F4 bag price/quantity validation, F8 order-confirmation error state, F9 consumer list `status='active'` filters, F10 edit-bag status toggle, F11 trigger `search_path`, F12 tab refetch-on-focus, F13 business profile refetch, F14 onboarding location name:** not started, because I stopped at the 15-PR cap. They're still unticked in the backlog with file:line.
- **K6 in the auth screens** (sign-in, verify, user-location, welcome) still shows raw Supabase or English text. Left alone because it's auth behavior.
- **Timeout/killed-app path of K2:** needs the reconciliation decision under Needs you.

## Needs you
Found by the Phase 1 audits (A1–A5, read-only). Each item needs a product decision, a schema change to an existing table, or a payment/auth change outside the `[payment-ok]` tasks.

**Critical**
- **Direct INSERT into `orders`/`payments` is still allowed by RLS** (remote_schema.sql:862, 866, 1003). Any logged-in user can create an order with any price and a `completed` payment, which also accrues a payout in the ledger. Fix: a new migration that drops policies "Users can create orders", "users_create_orders" and "Users can create payments" (`create_order` is SECURITY DEFINER and keeps working). I skipped it because it changes payment authorization. Strongly recommended before release.
- **`TILOPAY_MOCK=true` skips ownership checks** (tilopay-charge-saved/index.ts:46-55). Any user can mark any order paid. Check that it's unset in production secrets, and move the mock branch behind the ownership checks.
- **Refunds:** cancelling a paid order or bag (business.ts:342-400) never refunds and never reverses the settlement ledger, so the customer pays and the business is still paid out. Decide whether cancelling after payment is blocked or refunds through Tilopay.
- **Unpaid `reserved` orders:** a charge that times out or a killed app leaves the order reserved with stock held, and the business can collect it (no `payment_status` check in getBusinessOrders/getOrderByCode/collectOrder). Decide between a `pending_payment` status and an expiry/reconciliation job (pg_cron + Tilopay consult). K2 only covers the definite-decline path.

**High**
- **An `in_flight` idempotency key never expires** (tilopay-charge-saved/index.ts claimIdempotency ignores `locked_until`). If the function dies mid-charge, every retry with that key gets 409 forever. This needs the reconciliation job (Tilopay consult) together with the unpaid-orders decision above.
- **Owners can UPDATE any column on `orders`** for their bags (remote_schema.sql:839), including total_price and payment_status. Fix: a trigger or column-level grants, or move cancel/collect into SECURITY DEFINER RPCs (this also makes cancel + restore atomic, see business.ts:342-400).
- **Owners can set `tilopay_onboarded`, `rating` and `total_reviews`** on their business (remote_schema.sql:983).
- **`delete_own_account` fails once a user has payments/settlement lines** (FKs without cascade, settlement RESTRICT). Decide between anonymizing and cascading. There's also no delete-account UI, which the App Store requires.
- **`payments` has no unique constraint per order** (TILO:411). A partial unique index would be a schema change on an existing table.
- **`business-photos` storage policies aren't owner-scoped** (20260606000001:13-24). Any user can delete other businesses' photos.
- **Editing a bag's `quantity_total` doesn't adjust `quantity_available`** (edit/[id].tsx:154). Needs a rule for bags with reservations, ideally as an RPC.
- **Bag pickup date and times are fixed at creation** (17:00–18:00 hardcoded, create.tsx:114). `create_order` copies them, so orders get the wrong time and a past date. Needs a design for recurring schedules.
- **Onboarding retry can create a duplicate business** (bag-review.tsx:58-91), and there's no unique index on `businesses(user_id)`. Decide whether one business per account is the rule.
- **The dashboard "revenue today" includes 7% ITBMS and differs from the payout figures** (business.ts:137). The payout month uses device time while the DB uses UTC (business.ts:463).
- **devSimulate.ts reads `EXPO_PUBLIC_SUPABASE_SERVICE_KEY`.** Confirm it isn't set in any release/EAS environment, or a service-role key ships in the bundle.

**Medium**
- **Missing CHECK/NOT NULL constraints** (bag prices > 0, pickup_end > pickup_start, status NOT NULL, payment amounts). All of them alter existing tables.
- **Orphaned orders after a bag hard-delete** lose their business and ledger attribution. `bag_price_history` has an FK that blocks bag deletes.
- **Auth:** a cold start while offline sends returning users to onboarding (AuthContext.tsx:52-57).
- **Fake review bars on the bag screen** (bag/[id].tsx:90-95). The payment-methods screen has a hardcoded production Supabase URL fallback.
