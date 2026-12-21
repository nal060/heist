import { strings } from '../constants/strings';

// create_order raises bare codes (SOLD_OUT, BAG_UNAVAILABLE…); users only ever see Spanish text.
export function createOrderErrorMessage(rawMessage: string): string {
  if (rawMessage.includes('SOLD_OUT')) return strings.checkout.errors.soldOut;
  if (rawMessage.includes('BAG_UNAVAILABLE') || rawMessage.includes('BAG_NOT_FOUND')) {
    return strings.checkout.errors.bagUnavailable;
  }
  return strings.checkout.errors.orderFailed;
}
