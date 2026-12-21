import { describe, it, expect } from 'vitest';
import { formatCurrency, roundMoney, getDiscountPercentage } from './formatCurrency';

describe('roundMoney', () => {
  it('collapses the ITBMS sub-cent bug (5.99 + 7% tax)', () => {
    const subtotal = 5.99;
    const tax = roundMoney(subtotal * 0.07); // was 0.4193
    const total = roundMoney(subtotal + tax); // was 6.4093
    expect(tax).toBe(0.42);
    expect(total).toBe(6.41);
  });

  it('never returns more than 2 decimal places', () => {
    expect(roundMoney(6.4093)).toBe(6.41);
    expect(roundMoney(0.4193)).toBe(0.42);
    expect(roundMoney(10)).toBe(10);
    expect(roundMoney(0)).toBe(0);
  });

  it('rounds half-cent up despite float representation (1.005)', () => {
    expect(roundMoney(1.005)).toBe(1.01);
  });
});

describe('formatCurrency', () => {
  it('always shows two decimals with a leading $', () => {
    expect(formatCurrency(6.4)).toBe('$6.40');
    expect(formatCurrency(0)).toBe('$0.00');
  });
});

describe('getDiscountPercentage', () => {
  it('computes the rounded discount', () => {
    expect(getDiscountPercentage(20, 5)).toBe(75);
  });

  it('guards against a zero/invalid original price', () => {
    expect(getDiscountPercentage(0, 5)).toBe(0);
  });
});
