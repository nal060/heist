import { describe, it, expect } from 'vitest';
import { checkBagFreshness } from './bagFreshness';
import type { BagStatus } from '../types';

const SHOWN = { discounted_price: 4.5, quantity_available: 3, status: 'active' as BagStatus };

describe('checkBagFreshness', () => {
  it('is ok when nothing changed', () => {
    expect(checkBagFreshness(SHOWN, { ...SHOWN }, 2)).toBe('ok');
  });

  it('flags a price change so the user sees the new price before paying', () => {
    expect(checkBagFreshness(SHOWN, { ...SHOWN, discounted_price: 5 }, 1)).toBe('priceChanged');
  });

  it('ignores sub-cent floating noise', () => {
    expect(checkBagFreshness(SHOWN, { ...SHOWN, discounted_price: 4.5000001 }, 1)).toBe('ok');
  });

  it('blocks a bag that is gone, paused, cancelled or sold out', () => {
    expect(checkBagFreshness(SHOWN, undefined, 1)).toBe('unavailable');
    expect(checkBagFreshness(SHOWN, { ...SHOWN, status: 'draft' }, 1)).toBe('unavailable');
    expect(checkBagFreshness(SHOWN, { ...SHOWN, status: 'cancelled' }, 1)).toBe('unavailable');
    expect(checkBagFreshness(SHOWN, { ...SHOWN, status: 'sold_out', quantity_available: 0 }, 1)).toBe('unavailable');
  });

  it('flags when fewer bags are left than the chosen quantity', () => {
    expect(checkBagFreshness(SHOWN, { ...SHOWN, quantity_available: 1 }, 2)).toBe('notEnough');
  });
});
