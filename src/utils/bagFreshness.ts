import type { SurplusBag } from '../types';

export type BagFreshness = 'ok' | 'priceChanged' | 'unavailable' | 'notEnough';

type BagSnapshot = Pick<SurplusBag, 'discounted_price' | 'quantity_available' | 'status'>;

const PRICE_EPSILON = 0.005;

// Compares the bag the user is looking at with a fresh read, right before paying.
export function checkBagFreshness(
  shown: BagSnapshot,
  fresh: BagSnapshot | undefined,
  quantity: number,
): BagFreshness {
  if (!fresh || fresh.status !== 'active' || fresh.quantity_available < 1) return 'unavailable';
  if (Math.abs(fresh.discounted_price - shown.discounted_price) > PRICE_EPSILON) return 'priceChanged';
  if (fresh.quantity_available < quantity) return 'notEnough';
  return 'ok';
}
