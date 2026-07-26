import { describe, it, expect } from 'vitest';
import { parseTokenizeRedirect, normalizeBrand } from './tilopayRedirect';

const FALLBACK = 'No se pudo guardar la tarjeta.';

// Real declined redirect captured from Tilopay (console log). Success is still pending a real
// approved dump, but this decline confirms the param names + the empty-token-on-failure behavior.
const REAL_DECLINE = {
  token: '',
  code: '05',
  description: 'Transaction+declined',
  auth: '',
  crd: '',
  order: 'TOK-5063-211906065334',
  tpt: '5211814',
  brand: 'mastercard',
  'last-digits': '0072',
  'tilopay-transaction': '5211814',
  tokenize: '0',
  OrderHash: 'da3fc88927f423bc9b1de722627ad62c4a0a667e36f210e37537e52bfb9b26f9',
  returnData: '',
};

describe('parseTokenizeRedirect', () => {
  it('treats the real declined dump as not approved, with the decoded reason', () => {
    const r = parseTokenizeRedirect(REAL_DECLINE, FALLBACK);
    expect(r.approved).toBe(false);
    expect(r.token).toBe('');
    expect(r.errorMessage).toBe('Transaction declined'); // '+' decoded to spaces
    // display fields are still parsed even on decline
    expect(r.cardLastFour).toBe('0072');
    expect(r.cardBrand).toBe('mastercard');
  });

  it('approves when a token is returned (expected success shape)', () => {
    expect(
      parseTokenizeRedirect(
        { token: 'tok_abc', 'last-digits': '4242', brand: 'Visa', tokenize: '1' },
        FALLBACK,
      ),
    ).toEqual({
      approved: true,
      token: 'tok_abc',
      cardLastFour: '4242',
      cardBrand: 'visa',
      errorMessage: null,
    });
  });

  it('falls back to the `crd` param when `token` is empty', () => {
    const r = parseTokenizeRedirect({ token: '', crd: 'tok_from_crd', brand: 'mastercard' }, FALLBACK);
    expect(r.approved).toBe(true);
    expect(r.token).toBe('tok_from_crd');
  });

  it('is NOT approved when no token comes back', () => {
    expect(parseTokenizeRedirect({ code: '00' }, FALLBACK).approved).toBe(false);
  });

  it('uses the fallback error when no description is present', () => {
    expect(parseTokenizeRedirect({ token: '' }, FALLBACK).errorMessage).toBe(FALLBACK);
  });
});

describe('normalizeBrand', () => {
  it('lowercases known brands', () => {
    expect(normalizeBrand('Visa')).toBe('visa');
    expect(normalizeBrand('MASTERCARD')).toBe('mastercard');
  });

  it('coerces unknown or missing brands to "other"', () => {
    expect(normalizeBrand('unionpay')).toBe('other');
    expect(normalizeBrand(undefined)).toBe('other');
    expect(normalizeBrand('')).toBe('other');
  });
});
