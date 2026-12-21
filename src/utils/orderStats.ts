import type { SurplusBag } from '../types';

interface OrderForStats {
  quantity: number;
  bag: Pick<SurplusBag, 'original_price' | 'discounted_price'> | null;
}

// A deleted bag leaves order.bag null; those orders simply don't count toward savings.
export function moneySaved(orders: OrderForStats[]): number {
  return orders.reduce((sum, o) => {
    if (!o.bag) return sum;
    return sum + (o.bag.original_price - o.bag.discounted_price) * o.quantity;
  }, 0);
}
