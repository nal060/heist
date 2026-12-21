import { describe, it, expect } from 'vitest';
import { createOrderErrorMessage } from './createOrderError';
import { strings } from '../constants/strings';

describe('createOrderErrorMessage', () => {
  it('maps SOLD_OUT to the sold-out message', () => {
    expect(createOrderErrorMessage('SOLD_OUT')).toBe(strings.checkout.errors.soldOut);
  });

  it('maps BAG_UNAVAILABLE and BAG_NOT_FOUND to the unavailable message', () => {
    expect(createOrderErrorMessage('BAG_UNAVAILABLE')).toBe(strings.checkout.errors.bagUnavailable);
    expect(createOrderErrorMessage('BAG_NOT_FOUND')).toBe(strings.checkout.errors.bagUnavailable);
  });

  it('never leaks raw database text for unknown errors', () => {
    const msg = createOrderErrorMessage('permission denied for table orders');
    expect(msg).toBe(strings.checkout.errors.orderFailed);
    expect(msg).not.toContain('permission');
  });
});
