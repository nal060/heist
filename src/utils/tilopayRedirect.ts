import type { CardBrand } from '../types';

const CARD_BRANDS: CardBrand[] = ['visa', 'mastercard', 'amex', 'discover', 'diners', 'other'];

// Tilopay returns brand as a free string (e.g. 'visa'); coerce to our allowed set.
export function normalizeBrand(raw?: string): CardBrand {
  const brand = (raw ?? '').toLowerCase();
  return (CARD_BRANDS as string[]).includes(brand) ? (brand as CardBrand) : 'other';
}

export interface TokenizeRedirect {
  approved: boolean;
  token: string;
  cardLastFour: string;
  cardBrand: CardBrand;
  errorMessage: string | null; // set only when !approved
}

// Maps Tilopay's tokenize-redirect query params to a card-save payload.
//
// Param names confirmed from a real (declined) redirect: token, crd, code, description, brand,
// last-digits (also present: order, tpt, tilopay-transaction, tokenize, OrderHash, returnData).
// A declined tokenize returns an EMPTY token (code "05", tokenize "0"); a successful one returns
// a reusable token — so token presence is the success signal, not `code` (whose success value is
// still unconfirmed). ⚠️ Still pending: one SUCCESSFUL dump to confirm the token arrives in
// `token` vs `crd`. This function is the single place to adjust if so.
export function parseTokenizeRedirect(
  params: Record<string, string>,
  fallbackError: string,
): TokenizeRedirect {
  const token = params.token || params.crd || '';
  const approved = token !== '';
  return {
    approved,
    token,
    cardLastFour: params['last-digits'] ?? '',
    cardBrand: normalizeBrand(params.brand),
    errorMessage: approved ? null : (params.description ?? '').replace(/\+/g, ' ') || fallbackError,
  };
}
