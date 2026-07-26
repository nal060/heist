// Pure, runtime-agnostic Tilopay helpers.
//
// No Deno APIs, no network, no external imports — so the edge functions (Deno) AND the
// Node test runner can both import this file. All Tilopay response parsing / decision
// logic lives here so it can be unit-tested against the documented response shapes.

export interface TilopayBody {
  type?: string;
  response?: unknown; // charge: "1" | "0"; consult: array of transactions
  result?: string;
  message?: string;
  error?: string;
  description?: string;
  order_id?: string;
  url?: string;
  [key: string]: unknown;
}

// ─── Charge (processRecurrentPayment) ────────────────────────────────────────

export interface ChargeResult {
  approved: boolean;
  tilopayOrderId: string | null;
  errorMessage: string | null;
}

// Tilopay approves only when the HTTP call is ok, type is "200" and response is "1".
export function chargeApproved(httpOk: boolean, body: TilopayBody): boolean {
  return httpOk && body.type === '200' && body.response === '1';
}

// Declines carry the reason in `result`; other errors use `message`/`error`. Read all,
// preferring the most specific. (The gateway's decline reason lives in `result`.)
export function tilopayErrorMessage(body: TilopayBody): string {
  return body.result ?? body.message ?? body.error ?? 'Charge failed';
}

export function parseChargeResult(httpOk: boolean, body: TilopayBody): ChargeResult {
  const approved = chargeApproved(httpOk, body);
  return {
    approved,
    tilopayOrderId: typeof body.order_id === 'string' ? body.order_id : null,
    errorMessage: approved ? null : tilopayErrorMessage(body),
  };
}

export interface RecurrentPaymentParams {
  key: string;
  card: string;
  amount: number | string;
  currency: string;
  orderNumber: string;
  email?: string | null;
}

export function buildRecurrentPaymentBody(p: RecurrentPaymentParams): Record<string, unknown> {
  return {
    key: p.key,
    card: p.card,
    amount: p.amount,
    currency: p.currency,
    orderNumber: p.orderNumber,
    capture: '1',
    email: p.email ?? undefined,
    hashVersion: 'V2',
  };
}

// ─── Auth token lifecycle (login) ─────────────────────────────────────────────

// The "safe to use until" instant: real expiry minus a buffer so the token never dies
// mid-request.
export function computeExpiresAt(expiresInSeconds: number, nowMs: number, bufferMs: number): number {
  return nowMs + expiresInSeconds * 1000 - bufferMs;
}

export function tokenIsFresh(expiresAtMs: number, nowMs: number): boolean {
  return expiresAtMs > nowMs;
}

export interface LoginResult {
  accessToken: string;
  tokenType: string;
  expiresIn: number;
}

export function parseLoginResponse(body: Record<string, unknown>): LoginResult {
  const accessToken = body.access_token;
  const expiresIn = body.expires_in;
  if (typeof accessToken !== 'string' || typeof expiresIn !== 'number') {
    throw new Error('Tilopay login response missing access_token or expires_in');
  }
  const tokenType = typeof body.token_type === 'string' ? body.token_type : 'bearer';
  return { accessToken, tokenType, expiresIn };
}

// ─── Order number ─────────────────────────────────────────────────────────────

// `now` is injectable so tests are deterministic.
export function generateOrderNumber(orderId: string, now: number = Date.now()): string {
  return `HEIST-${orderId}-${now}`;
}

// ─── Tokenization (processTokenize) ───────────────────────────────────────────

// Success returns type "100" with a hosted URL. Errors carry a type ("300"/"402") and a
// `result` message. We tolerate a url with no type (the mock path) but reject any explicit
// non-"100" type or a missing url.
export function parseTokenizeResponse(body: TilopayBody): { url: string } {
  const url = typeof body.url === 'string' ? body.url : '';
  const isErrorType = body.type !== undefined && body.type !== '100';
  if (isErrorType || url.length === 0) {
    throw new Error(tilopayErrorMessage(body));
  }
  return { url };
}

// ─── Transaction query (consult) — used by reconciliation ─────────────────────

export type ConsultStatus = 'approved' | 'declined' | 'unknown';

// consult returns { response: [ { code: "1", ... } ] }; code "1" === approved.
export function parseConsultStatus(body: TilopayBody): ConsultStatus {
  const list = Array.isArray(body.response) ? body.response : [];
  if (list.length === 0) return 'unknown';
  const first = list[0] as Record<string, unknown>;
  if (first.code === '1') return 'approved';
  if (typeof first.code === 'string') return 'declined';
  return 'unknown';
}
