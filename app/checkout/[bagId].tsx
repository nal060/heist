import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
} from 'react-native';
import type { ViewStyle } from 'react-native';
import { useLocalSearchParams, useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, typography, borderRadius, shadows } from '../../src/theme';
import { strings } from '../../src/constants/strings';
import { getBagById, createOrder, getOrderById } from '../../src/data';
import { getPaymentMethods, chargeSavedCard } from '../../src/data/payments';
import { useAuth } from '../../src/context/AuthContext';
import ErrorState from '../../src/components/ui/ErrorState';
import ScreenHeader from '../../src/components/ui/ScreenHeader';
import QuantityStepper from '../../src/components/ui/QuantityStepper';
import BusinessLogo from '../../src/components/business/BusinessLogo';
import Divider from '../../src/components/ui/Divider';
import { formatCurrency, roundMoney } from '../../src/utils/formatCurrency';
import { generateIdempotencyKey } from '../../src/utils/idempotencyKey';
import { runPayAttempt } from '../../src/utils/payAttempt';
import { checkBagFreshness } from '../../src/utils/bagFreshness';
import { ITBMS_RATE } from '../../src/constants/app';
import { formatPickupWindow, getPickupLabel } from '../../src/utils/formatTime';
import type { BagWithBusiness, PaymentMethod } from '../../src/types';
import type { PendingPayAttempt } from '../../src/utils/payAttempt';
import type { BagFreshness } from '../../src/utils/bagFreshness';

// Survives leaving and re-opening checkout, so a retry never starts a second order for the same bag.
const PENDING_ATTEMPT_BY_BAG = new Map<string, PendingPayAttempt>();

const FRESHNESS_MESSAGE: Record<Exclude<BagFreshness, 'ok'>, string> = {
  priceChanged: strings.checkout.bagPriceChanged,
  notEnough: strings.checkout.bagNotEnough,
  unavailable: strings.checkout.bagUnavailable,
};

export default function CheckoutScreen() {
  const { bagId } = useLocalSearchParams<{ bagId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [quantity, setQuantity] = useState(1);
  const [bag, setBag] = useState<BagWithBusiness | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [paying, setPaying] = useState(false);
  const [selectedCard, setSelectedCard] = useState<PaymentMethod | null>(null);
  const [loadingCards, setLoadingCards] = useState(true);
  // Refs, not state: a second tap in the same frame must see the lock synchronously.
  const payingRef = useRef(false);
  const pendingAttemptRef = useRef<PendingPayAttempt | null>(PENDING_ATTEMPT_BY_BAG.get(bagId) ?? null);
  const [hasPendingAttempt, setHasPendingAttempt] = useState(pendingAttemptRef.current !== null);

  const loadBag = useCallback(() => {
    setLoading(true);
    setError(false);
    getBagById(bagId)
      .then((data) => setBag(data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [bagId]);

  const loadCards = useCallback(() => {
    setLoadingCards(true);
    getPaymentMethods()
      .then((data) => {
        setSelectedCard(data.find((c) => c.is_default) ?? data[0] ?? null);
      })
      .catch(() => {}) // silent — payment method load failure shouldn't block checkout
      .finally(() => setLoadingCards(false));
  }, []);

  useEffect(() => {
    loadBag();
  }, [loadBag]);

  // Reload cards whenever the screen regains focus (e.g. after adding a payment method)
  useFocusEffect(
    useCallback(() => {
      loadCards();
    }, [loadCards]),
  );

  const subtotal = roundMoney((bag?.discounted_price ?? 0) * quantity);
  const tax = roundMoney(subtotal * ITBMS_RATE);
  const total = roundMoney(subtotal + tax);
  const maxQuantity = bag ? Math.min(bag.quantity_available, 5) : 1;
  const canPay = !loadingCards && selectedCard !== null;

  const handlePay = useCallback(async () => {
    if (payingRef.current) return;
    if (!user) { Alert.alert(strings.common.error); return; }
    // A saved card is required — the pay button is disabled until one exists.
    if (!bag || !selectedCard) return;
    payingRef.current = true;
    setPaying(true);

    // A new order is priced from the live bag: never charge an amount the user hasn't seen.
    if (!pendingAttemptRef.current) {
      // getBagById returns undefined on any read error, so a missing result can't prove the bag is gone;
      // create_order still rejects truly unavailable bags server-side.
      const fresh = await getBagById(bag.id).catch(() => undefined);
      if (!fresh) {
        payingRef.current = false;
        setPaying(false);
        Alert.alert(strings.common.error, strings.checkout.bagCheckFailed);
        return;
      }
      const freshness = checkBagFreshness(bag, fresh, quantity);
      if (freshness !== 'ok') {
        setBag(fresh);
        setQuantity((q) => Math.max(1, Math.min(q, fresh.quantity_available)));
        payingRef.current = false;
        setPaying(false);
        Alert.alert(strings.checkout.bagChangedTitle, FRESHNESS_MESSAGE[freshness]);
        return;
      }
    }

    // Amounts shown above are display-only; the server recomputes them authoritatively.
    const result = await runPayAttempt(
      {
        createOrder: () => createOrder({ bagId: bag.id, quantity }),
        charge: (orderId, key) => chargeSavedCard(orderId, selectedCard.id, key),
        getPaymentStatus: async (orderId) =>
          (await getOrderById(orderId))?.payment?.payment_status ?? null,
        newKey: generateIdempotencyKey,
      },
      pendingAttemptRef.current,
    );
    pendingAttemptRef.current = result.pending;
    if (result.pending) PENDING_ATTEMPT_BY_BAG.set(bag.id, result.pending);
    else PENDING_ATTEMPT_BY_BAG.delete(bag.id);
    setHasPendingAttempt(result.pending !== null);

    if (result.outcome === 'paid') {
      // Lock stays held: the screen is being replaced, a late tap must not pay again.
      router.replace(`/order-confirmation/${result.orderId}`);
      return;
    }

    payingRef.current = false;
    setPaying(false);
    if (result.outcome === 'declined') {
      // A decline often means the saved card is no longer valid — point the user
      // to manage (remove/re-add) their payment methods.
      Alert.alert(
        strings.checkout.paymentFailed,
        strings.checkout.paymentFailedMessage,
        [
          { text: strings.common.cancel, style: 'cancel' },
          { text: strings.checkout.updatePaymentMethod, onPress: () => router.push('/payment-methods') },
        ],
      );
    } else if (result.outcome === 'unknown') {
      Alert.alert(strings.checkout.paymentUnknownTitle, strings.checkout.paymentUnknownMessage);
    } else {
      Alert.alert(strings.common.error, result.message);
    }
  }, [user, bag, quantity, selectedCard, router]);

  const handleChangePaymentMethod = useCallback(() => {
    // The pending attempt's idempotency key is bound to the card it was charged with.
    if (hasPendingAttempt) {
      Alert.alert(strings.checkout.paymentUnknownTitle, strings.checkout.paymentUnknownMessage);
      return;
    }
    router.push('/payment-methods');
  }, [hasPendingAttempt, router]);

  if (loading) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ActivityIndicator size="large" color={colors.primary[500]} />
      </View>
    );
  }

  if (error) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ErrorState onRetry={loadBag} />
      </View>
    );
  }

  if (!bag) {
    return (
      <View style={[styles.container, styles.centered]}>
        <Text>{strings.common.bagNotFound}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <ScreenHeader title={strings.checkout.title} />

      <ScrollView showsVerticalScrollIndicator={false}>
        {/* Business & Bag Info */}
        <View style={styles.card}>
          <View style={styles.businessRow}>
            <BusinessLogo
              imageUrl={bag.business.photo_url}
              name={bag.business.name}
              size="md"
            />
            <View style={styles.businessInfo}>
              <Text style={styles.businessName}>{bag.business.name}</Text>
              <Text style={styles.bagTitle}>{bag.title}</Text>
            </View>
          </View>

          <View style={styles.pickupRow}>
            <Ionicons name="time-outline" size={18} color={colors.primary[500]} />
            <Text style={styles.pickupText}>
              {strings.checkout.pickupWindow}: {getPickupLabel(bag.date)} · {formatPickupWindow(bag.pickup_start_time, bag.pickup_end_time)}
            </Text>
          </View>
        </View>

        {/* Quantity Selector */}
        <View style={styles.card}>
          <Text style={styles.sectionLabel}>{strings.checkout.quantity}</Text>
          {/* Frozen while an unconfirmed attempt exists: the retry must charge the same order. */}
          <QuantityStepper
            value={quantity}
            onChange={setQuantity}
            min={hasPendingAttempt ? quantity : 1}
            max={hasPendingAttempt ? quantity : maxQuantity}
          />
        </View>

        {/* Payment Method */}
        <View style={styles.card}>
          <Text style={styles.sectionLabel}>{strings.checkout.paymentMethod}</Text>
          {loadingCards ? (
            <ActivityIndicator color={colors.primary[500]} style={styles.cardLoader} />
          ) : selectedCard ? (
            <View style={styles.paymentMethodRow}>
              <View style={styles.paymentIconContainer}>
                <Ionicons
                  name={'card-outline' as React.ComponentProps<typeof Ionicons>['name']}
                  size={20}
                  color={colors.primary[500]}
                />
              </View>
              <Text style={styles.paymentMethodText}>
                {strings.paymentMethods.maskedPrefix}{selectedCard.card_last_four}
              </Text>
              <TouchableOpacity
                onPress={handleChangePaymentMethod}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                accessibilityRole="button"
                accessibilityLabel={strings.checkout.changeMethod}
              >
                <Text style={styles.changeMethodText}>{strings.checkout.changeMethod}</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.paymentMethodRow}
              onPress={handleChangePaymentMethod}
              accessibilityRole="button"
              accessibilityLabel={strings.checkout.addPaymentMethod}
            >
              <View style={styles.paymentIconContainer}>
                <Ionicons
                  name={'add-circle-outline' as React.ComponentProps<typeof Ionicons>['name']}
                  size={20}
                  color={colors.primary[500]}
                />
              </View>
              <Text style={styles.paymentMethodText}>{strings.checkout.addPaymentMethod}</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Order Summary */}
        <View style={styles.card}>
          <Text style={styles.sectionLabel}>{strings.checkout.orderSummary}</Text>

          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>{strings.checkout.subtotal}</Text>
            <Text style={styles.summaryValue}>{formatCurrency(subtotal)}</Text>
          </View>
          <View style={styles.summaryRow}>
            <Text style={styles.summaryLabel}>{strings.checkout.tax} (ITBMS 7%)</Text>
            <Text style={styles.summaryValue}>{formatCurrency(tax)}</Text>
          </View>
          <Divider marginVertical={spacing.md} />
          <View style={styles.summaryRow}>
            <Text style={styles.totalLabel}>{strings.checkout.total}</Text>
            <Text style={styles.totalValue}>{formatCurrency(total)}</Text>
          </View>
        </View>

        <View style={styles.scrollSpacer} />
      </ScrollView>

      {/* Pay Button */}
      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + spacing.md }]}>
        <TouchableOpacity
          style={[styles.payButton, (paying || !canPay) && styles.payButtonDisabled]}
          onPress={handlePay}
          disabled={paying || !canPay}
          accessibilityRole="button"
          accessibilityState={{ disabled: paying || !canPay }}
          accessibilityLabel={strings.checkout.payButton.replace('{amount}', formatCurrency(total))}
        >
          {paying ? (
            <ActivityIndicator color={colors.white} />
          ) : (
            <Text style={styles.payButtonText}>
              {strings.checkout.payButton.replace('{amount}', formatCurrency(total))}
            </Text>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background.secondary,
  },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    backgroundColor: colors.white,
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    ...(shadows.sm as ViewStyle),
  },
  businessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  businessInfo: {
    flex: 1,
  },
  businessName: {
    fontSize: typography.fontSize.base,
    fontWeight: typography.fontWeight.semibold,
    color: colors.text.primary,
  },
  bagTitle: {
    fontSize: typography.fontSize.sm,
    color: colors.text.secondary,
    marginTop: 2,
  },
  pickupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.gray[100],
  },
  pickupText: {
    fontSize: typography.fontSize.sm,
    color: colors.text.secondary,
  },
  sectionLabel: {
    fontSize: typography.fontSize.sm,
    fontWeight: typography.fontWeight.semibold,
    color: colors.text.secondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: spacing.md,
  },
  cardLoader: {
    alignSelf: 'flex-start',
  },
  paymentMethodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  paymentIconContainer: {
    width: 40,
    height: 40,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.primary[50],
    alignItems: 'center',
    justifyContent: 'center',
  },
  paymentMethodText: {
    fontSize: typography.fontSize.base,
    color: colors.text.primary,
    flex: 1,
  },
  changeMethodText: {
    fontSize: typography.fontSize.sm,
    color: colors.primary[500],
    fontWeight: typography.fontWeight.semibold,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  summaryLabel: {
    fontSize: typography.fontSize.base,
    color: colors.text.secondary,
  },
  summaryValue: {
    fontSize: typography.fontSize.base,
    color: colors.text.primary,
  },
  totalLabel: {
    fontSize: typography.fontSize.md,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.primary,
  },
  totalValue: {
    fontSize: typography.fontSize.md,
    fontWeight: typography.fontWeight.bold,
    color: colors.primary[500],
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    backgroundColor: colors.white,
    borderTopWidth: 1,
    borderTopColor: colors.gray[200],
  },
  payButton: {
    backgroundColor: colors.primary[500],
    borderRadius: borderRadius.md,
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
  payButtonDisabled: {
    opacity: 0.7,
  },
  payButtonText: {
    fontSize: typography.fontSize.md,
    fontWeight: typography.fontWeight.bold,
    color: colors.white,
  },
  scrollSpacer: {
    height: 120, // clears the absolute-positioned bottom pay bar
  },
});
