import { describe, it, expect, vi } from 'vitest';
import {
  chargeApproved,
  tilopayErrorMessage,
  parseChargeResult,
  buildRecurrentPaymentBody,
  performTilopayCharge,
  type FetchLike,
  computeExpiresAt,
  tokenIsFresh,
  parseLoginResponse,
  generateOrderNumber,
  parseTokenizeResponse,
  parseConsultStatus,
} from './tilopay-logic.ts';

// Fixtures copied verbatim from the Tilopay API documentation
// (https://documenter.getpostman.com/view/12758640/TVKA5KUT).

const APPROVED_CHARGE = {
  type: '200',
  response: '1',
  description: 'Transacción aprobada',
  auth: '123456',
  tpt: 734329,
  order_id: '12135',
  tilopayTransaction: 734329,
  orderHash: 'f3ad85046d249bc7a781eed5285a5ded92045a2e11108063504deec72ec9b338',
};
const DECLINED_300 = { type: '300', result: 'Message error' };
const DECLINED_400 = { type: '400', result: 'Message error' };

const LOGIN_OK = { access_token: 'eyJ0eXA...', token_type: 'bearer', expires_in: 86400 };
const TOKENIZE_OK = {
  type: '100',
  url: 'https://secure.tilopay.com/htmls/TOK-5063-740506121440_1648145457file.html',
};
const TOKENIZE_ERR_300 = { type: '300', result: 'Message error' };
const TOKENIZE_ERR_402 = { type: '402', result: 'Message error' };
const CONSULT_OK = {
  type: '200',
  message: '',
  response: [
    { id_tilopay: 734312, orderNumber: '1212122', amount: '5.00', code: '1', net_to_liquidate: '4.04' },
  ],
};

describe('chargeApproved', () => {
  it('approves a documented 200/response=1 body', () => {
    expect(chargeApproved(true, APPROVED_CHARGE)).toBe(true);
  });

  it('rejects a decline (type 300)', () => {
    expect(chargeApproved(true, DECLINED_300)).toBe(false);
  });

  it('rejects when HTTP is not ok even if the body looks approved', () => {
    expect(chargeApproved(false, APPROVED_CHARGE)).toBe(false);
  });

  it('rejects type 200 with response "0"', () => {
    expect(chargeApproved(true, { type: '200', response: '0' })).toBe(false);
  });

  it('rejects an empty / malformed body', () => {
    expect(chargeApproved(true, {})).toBe(false);
  });
});

describe('tilopayErrorMessage', () => {
  it('reads the decline reason from `result` (the documented decline field)', () => {
    expect(tilopayErrorMessage(DECLINED_300)).toBe('Message error');
  });

  it('falls back to `message` then `error`', () => {
    expect(tilopayErrorMessage({ message: 'from message' })).toBe('from message');
    expect(tilopayErrorMessage({ error: 'network down' })).toBe('network down');
  });

  it('prefers result over message over error', () => {
    expect(tilopayErrorMessage({ result: 'r', message: 'm', error: 'e' })).toBe('r');
  });

  it('defaults when nothing is present', () => {
    expect(tilopayErrorMessage({})).toBe('Charge failed');
  });
});

describe('parseChargeResult', () => {
  it('returns approved + tilopay order id on success', () => {
    expect(parseChargeResult(true, APPROVED_CHARGE)).toEqual({
      approved: true,
      tilopayOrderId: '12135',
      errorMessage: null,
    });
  });

  it('returns the decline reason and no order id on failure', () => {
    expect(parseChargeResult(true, DECLINED_400)).toEqual({
      approved: false,
      tilopayOrderId: null,
      errorMessage: 'Message error',
    });
  });

  it('handles a thrown network error shape', () => {
    expect(parseChargeResult(false, { error: 'fetch failed' })).toEqual({
      approved: false,
      tilopayOrderId: null,
      errorMessage: 'fetch failed',
    });
  });
});

describe('buildRecurrentPaymentBody', () => {
  it('builds the documented request body with capture and hashVersion', () => {
    const body = buildRecurrentPaymentBody({
      key: 'K',
      card: 'tok_123',
      amount: 6.41,
      currency: 'USD',
      orderNumber: 'HEIST-abc-1',
      email: 'a@b.com',
    });
    expect(body).toEqual({
      key: 'K',
      card: 'tok_123',
      amount: 6.41,
      currency: 'USD',
      orderNumber: 'HEIST-abc-1',
      capture: '1',
      email: 'a@b.com',
      hashVersion: 'V2',
    });
  });

  it('omits email when null', () => {
    const body = buildRecurrentPaymentBody({
      key: 'K', card: 'c', amount: '5.00', currency: 'USD', orderNumber: 'o', email: null,
    });
    expect(body.email).toBeUndefined();
  });
});

describe('performTilopayCharge (real request assembly, injected fetch)', () => {
  const args = {
    base: 'https://app.tilopay.com',
    bearerToken: 'TKN',
    key: 'K',
    card: 'tok_123',
    amount: 6.41,
    currency: 'USD',
    orderNumber: 'HEIST-order1',
    email: 'a@b.com',
  };

  it('sends the documented request (url, method, auth header, body)', async () => {
    const fetchFn = vi.fn<Parameters<FetchLike>, ReturnType<FetchLike>>(async () => ({
      ok: true,
      json: async () => APPROVED_CHARGE,
    }));

    const result = await performTilopayCharge(fetchFn, args);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://app.tilopay.com/api/v1/processRecurrentPayment');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer TKN');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({
      key: 'K',
      card: 'tok_123',
      amount: 6.41,
      currency: 'USD',
      orderNumber: 'HEIST-order1',
      capture: '1',
      email: 'a@b.com',
      hashVersion: 'V2',
    });
    expect(result).toEqual({ httpOk: true, body: APPROVED_CHARGE });
  });

  it('passes a declined body straight through with httpOk true', async () => {
    const fetchFn: FetchLike = async () => ({ ok: true, json: async () => DECLINED_300 });
    expect(await performTilopayCharge(fetchFn, args)).toEqual({ httpOk: true, body: DECLINED_300 });
  });

  it('reports httpOk false on a non-2xx HTTP status', async () => {
    const fetchFn: FetchLike = async () => ({ ok: false, json: async () => DECLINED_400 });
    expect(await performTilopayCharge(fetchFn, args)).toEqual({ httpOk: false, body: DECLINED_400 });
  });

  it('turns a thrown network error into httpOk false + error body', async () => {
    const fetchFn: FetchLike = async () => { throw new Error('socket hang up'); };
    expect(await performTilopayCharge(fetchFn, args)).toEqual({
      httpOk: false,
      body: { error: 'socket hang up' },
    });
  });
});

describe('token lifecycle', () => {
  it('computeExpiresAt subtracts the buffer from real expiry', () => {
    expect(computeExpiresAt(86400, 1_000_000, 300_000)).toBe(1_000_000 + 86_400_000 - 300_000);
  });

  it('tokenIsFresh is false at or past the safe-until instant', () => {
    expect(tokenIsFresh(2000, 1000)).toBe(true);
    expect(tokenIsFresh(1000, 1000)).toBe(false);
    expect(tokenIsFresh(999, 1000)).toBe(false);
  });

  it('parseLoginResponse extracts the documented token fields', () => {
    expect(parseLoginResponse(LOGIN_OK)).toEqual({
      accessToken: 'eyJ0eXA...',
      tokenType: 'bearer',
      expiresIn: 86400,
    });
  });

  it('parseLoginResponse defaults token_type to bearer', () => {
    expect(parseLoginResponse({ access_token: 'x', expires_in: 10 }).tokenType).toBe('bearer');
  });

  it('parseLoginResponse throws on a missing token', () => {
    expect(() => parseLoginResponse({ expires_in: 10 })).toThrow(/access_token/);
    expect(() => parseLoginResponse({ access_token: 'x' })).toThrow(/expires_in/);
  });
});

describe('generateOrderNumber', () => {
  it('is deterministic — one order id always maps to the same order number', () => {
    expect(generateOrderNumber('abc')).toBe('HEIST-abc');
    expect(generateOrderNumber('abc')).toBe(generateOrderNumber('abc'));
  });
});

describe('parseTokenizeResponse', () => {
  it('returns the hosted url on a documented success', () => {
    expect(parseTokenizeResponse(TOKENIZE_OK)).toEqual({ url: TOKENIZE_OK.url });
  });

  it('tolerates a url with no type (mock path)', () => {
    expect(parseTokenizeResponse({ url: 'mock://tokenize' })).toEqual({ url: 'mock://tokenize' });
  });

  it('throws with the reason on a type 300 error', () => {
    expect(() => parseTokenizeResponse(TOKENIZE_ERR_300)).toThrow('Message error');
  });

  it('throws on a type 402 error', () => {
    expect(() => parseTokenizeResponse(TOKENIZE_ERR_402)).toThrow('Message error');
  });

  it('throws when success type has no url', () => {
    expect(() => parseTokenizeResponse({ type: '100' })).toThrow();
  });
});

describe('parseConsultStatus', () => {
  it('reports approved when the first transaction code is "1"', () => {
    expect(parseConsultStatus(CONSULT_OK)).toBe('approved');
  });

  it('reports declined for a non-"1" string code', () => {
    expect(parseConsultStatus({ response: [{ code: '0' }] })).toBe('declined');
  });

  it('reports unknown for an empty or non-array response', () => {
    expect(parseConsultStatus({ response: [] })).toBe('unknown');
    expect(parseConsultStatus({ response: 'x' })).toBe('unknown');
    expect(parseConsultStatus({})).toBe('unknown');
  });
});
