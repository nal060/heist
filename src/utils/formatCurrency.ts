export function formatCurrency(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

// Money must never carry sub-cent precision — the EPSILON nudge avoids float drift (e.g. 1.005).
export function roundMoney(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function getDiscountPercentage(original: number, discounted: number): number {
  if (original <= 0) return 0;
  return Math.round(((original - discounted) / original) * 100);
}
