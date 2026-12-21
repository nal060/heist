import React, { useState, useCallback } from 'react';
import { View, FlatList, StyleSheet, Text, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { colors, spacing, typography, borderRadius, shadows } from '../src/theme';
import { strings } from '../src/constants/strings';
import { getOrderHistory } from '../src/data';
import { useAuth } from '../src/context/AuthContext';
import EmptyState from '../src/components/ui/EmptyState';
import ErrorState from '../src/components/ui/ErrorState';
import Badge from '../src/components/ui/Badge';
import ScreenHeader from '../src/components/ui/ScreenHeader';
import { formatCurrency } from '../src/utils/formatCurrency';
import { formatRelativeDate } from '../src/utils/formatDate';
import type { OrderWithDetails, OrderStatus } from '../src/types';

const STATUS_BADGE_VARIANT: Record<OrderStatus, 'popular' | 'nuevo' | 'remaining' | 'soldOut'> = {
  reserved:  'remaining',
  collected: 'popular',
  cancelled: 'soldOut',
};

export default function OrderHistoryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [orders, setOrders] = useState<OrderWithDetails[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    if (!user) { setLoading(false); return; }
    setLoading(true);
    setError(false);
    getOrderHistory(user.id)
      .then(setOrders)
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [user]);

  // Refetch on focus so a just-paid or just-collected order shows its current status.
  useFocusEffect(load);

  const renderOrder = ({ item }: { item: OrderWithDetails }) => (
    <TouchableOpacity style={styles.orderCard} activeOpacity={0.7}>
      <Image
        source={{ uri: item.business?.photo_url ?? 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?w=400&h=300&fit=crop' }}
        style={styles.orderImage}
        contentFit="cover"
        transition={200}
      />
      <View style={styles.orderInfo}>
        <Text style={styles.orderBusinessName}>{item.business?.name ?? strings.orderHistory.unavailableBusiness}</Text>
        <Text style={styles.orderBagTitle}>{item.bag?.title ?? strings.orderHistory.unavailableBag}</Text>
        <View style={styles.orderMeta}>
          <Text style={styles.orderDate}>{formatRelativeDate(item.created_at)}</Text>
          <Text style={styles.orderPrice}>{formatCurrency(item.total_price)}</Text>
        </View>
        <View style={styles.orderStatusRow}>
          <Badge
            text={strings.orderHistory.status[item.status]}
            variant={STATUS_BADGE_VARIANT[item.status]}
          />
          <Text style={styles.pickupCode}>#{item.pickup_code}</Text>
        </View>
      </View>
    </TouchableOpacity>
  );

  // Only blank the screen before the first data arrives; focus refetches keep the list visible.
  if (loading && orders.length === 0) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <ScreenHeader title={strings.orderHistory.title} />
        <View style={styles.centered}>
          <ActivityIndicator size="large" color={colors.primary[500]} />
        </View>
      </View>
    );
  }

  if (error && orders.length === 0) {
    return (
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <ScreenHeader title={strings.orderHistory.title} />
        <ErrorState onRetry={load} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <ScreenHeader title={strings.orderHistory.title} />

      <FlatList
        data={orders}
        renderItem={renderOrder}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContainer}
        showsVerticalScrollIndicator={false}
        ItemSeparatorComponent={() => <View style={styles.separator} />}
        ListEmptyComponent={
          <EmptyState
            icon="receipt-outline"
            title={strings.orderHistory.emptyTitle}
            subtitle={strings.orderHistory.emptySubtitle}
            actionLabel={strings.profile.startExploring}
            onAction={() => router.replace('/(tabs)/')}
          />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background.secondary,
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  listContainer: {
    padding: spacing.lg,
    flexGrow: 1,
  },
  separator: {
    height: spacing.md,
  },
  orderCard: {
    flexDirection: 'row',
    backgroundColor: colors.white,
    borderRadius: borderRadius.lg,
    overflow: 'hidden',
    ...shadows.sm,
  },
  orderImage: {
    width: 100,
    height: 120,
  },
  orderInfo: {
    flex: 1,
    padding: spacing.md,
    justifyContent: 'space-between',
  },
  orderBusinessName: {
    fontSize: typography.fontSize.base,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.primary,
  },
  orderBagTitle: {
    fontSize: typography.fontSize.sm,
    color: colors.text.secondary,
    marginTop: 2,
  },
  orderMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.xs,
  },
  orderDate: {
    fontSize: typography.fontSize.xs,
    color: colors.text.tertiary,
  },
  orderPrice: {
    fontSize: typography.fontSize.base,
    fontWeight: typography.fontWeight.bold,
    color: colors.primary[500],
  },
  orderStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
  },
  pickupCode: {
    fontSize: typography.fontSize.xs,
    color: colors.text.tertiary,
    fontWeight: typography.fontWeight.medium,
  },
});
