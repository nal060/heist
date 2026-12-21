import { describe, it, expect } from 'vitest';
import { moneySaved } from './orderStats';

describe('moneySaved', () => {
  it('sums (original - discounted) × quantity over orders', () => {
    const orders = [
      { quantity: 2, bag: { original_price: 10, discounted_price: 4 } },
      { quantity: 1, bag: { original_price: 8, discounted_price: 3 } },
    ];
    expect(moneySaved(orders)).toBe(17);
  });

  it('skips orders whose bag was deleted instead of crashing', () => {
    const orders = [
      { quantity: 1, bag: null },
      { quantity: 1, bag: { original_price: 6, discounted_price: 2 } },
    ];
    expect(moneySaved(orders)).toBe(4);
  });
});
