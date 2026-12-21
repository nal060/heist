import { describe, it, expect } from 'vitest';
import { friendlyErrorMessage } from './friendlyError';
import { strings } from '../constants/strings';

describe('friendlyErrorMessage', () => {
  it('passes through messages that are already app strings', () => {
    expect(friendlyErrorMessage(new Error(strings.common.error))).toBe(strings.common.error);
    expect(friendlyErrorMessage(new Error(strings.checkout.paymentFailedMessage)))
      .toBe(strings.checkout.paymentFailedMessage);
  });

  it('hides raw database and network text behind the fallback', () => {
    expect(friendlyErrorMessage(new Error('new row violates check constraint "valid_prices"')))
      .toBe(strings.common.error);
    expect(friendlyErrorMessage(new Error('No se pudieron cargar los pedidos: JWT expired')))
      .toBe(strings.common.error);
    expect(friendlyErrorMessage(new TypeError('Network request failed'))).toBe(strings.common.error);
  });

  it('uses a caller-supplied fallback and handles non-Error values', () => {
    expect(friendlyErrorMessage('boom', strings.checkout.paymentFailed)).toBe(strings.checkout.paymentFailed);
    expect(friendlyErrorMessage(undefined)).toBe(strings.common.error);
  });
});
