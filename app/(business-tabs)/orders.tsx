import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from 'react-native';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useFocusEffect } from 'expo-router';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, typography, borderRadius, shadows } from '../../src/theme';
import { useAuth } from '../../src/context/AuthContext';
import type { OrderStatus } from '../../src/types';
import {
  getBusinessOrders,
  cancelOrder,
  collectOrder,
  type DashboardOrder,
} from '../../src/data/business';
import { strings } from '../../src/constants/strings';

// ─── Filter config ────────────────────────────────────────────────────────────

type FilterKey = 'all' | OrderStatus;

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all',       label: strings.businessOrders.filters.all },
  { key: 'reserved',  label: strings.businessOrders.filters.reserved },
  { key: 'collected', label: strings.businessOrders.filters.collected },
  { key: 'cancelled', label: strings.businessOrders.filters.cancelled },
];

const STATUS_CONFIG: Record<OrderStatus, { label: string; bg: string; text: string }> = {
  reserved:  { label: strings.businessOrders.statusLabels.reserved,  bg: '#FFF8E1', text: '#F57F17' },
  collected: { label: strings.businessOrders.statusLabels.collected, bg: '#E8F5E9', text: '#2E7D32' },
  cancelled: { label: strings.businessOrders.statusLabels.cancelled, bg: '#F5F5F5', text: '#9E9E9E' },
};

// ─── Order Card ───────────────────────────────────────────────────────────────

function OrderCard({
  order,
  onCancel,
  onCollect,
}: {
  order: DashboardOrder;
  onCancel: (id: string) => void;
  onCollect: (id: string) => void;
}) {
  const swipeableRef = useRef<SwipeableMethods>(null);
  const cfg = STATUS_CONFIG[order.status];

  const renderLeftActions = () => (
    <TouchableOpacity
      style={styles.cancelAction}
      onPress={() => {
        swipeableRef.current?.close();
        onCancel(order.id);
      }}
    >
      <Ionicons name="close-circle-outline" size={20} color={colors.white} />
      <Text style={styles.cancelActionText}>{strings.businessOrders.cancelAction}</Text>
    </TouchableOpacity>
  );

  const renderRightActions = () => (
    <TouchableOpacity
      style={styles.collectAction}
      onPress={() => {
        swipeableRef.current?.close();
        onCollect(order.id);
      }}
    >
      <Ionicons name="bag-check-outline" size={20} color={colors.white} />
      <Text style={styles.collectActionText}>{strings.businessOrders.collectAction}</Text>
    </TouchableOpacity>
  );

  const card = (
    <View style={[styles.card, shadows.sm]}>
      {/* Top row: code + status */}
      <View style={styles.cardTop}>
        <View style={styles.codeWrap}>
          <Text style={styles.codeLabel}>{strings.businessOrders.codeLabel}</Text>
          <Text style={styles.codeValue}>{order.pickupCode}</Text>
        </View>
        <View style={[styles.statusBadge, { backgroundColor: cfg.bg }]}>
          <Text style={[styles.statusText, { color: cfg.text }]}>{cfg.label}</Text>
        </View>
      </View>

      {/* Bag info */}
      <Text style={styles.bagTitle} numberOfLines={1}>
        {order.bagTitle}
        <Text style={styles.qty}> × {order.quantity}</Text>
      </Text>

      {/* Meta row */}
      <View style={styles.metaRow}>
        <View style={styles.metaItem}>
          <Ionicons name="cash-outline" size={13} color={colors.text.tertiary} />
          <Text style={styles.metaText}>${order.totalPrice.toFixed(2)}</Text>
        </View>
        <View style={styles.metaDot} />
        <View style={styles.metaItem}>
          <Ionicons name="calendar-outline" size={13} color={colors.text.tertiary} />
          <Text style={styles.metaText}>{order.pickupDate}</Text>
        </View>
        <View style={styles.metaDot} />
        <View style={styles.metaItem}>
          <Ionicons name="time-outline" size={13} color={colors.text.tertiary} />
          <Text style={styles.metaText}>{order.pickupWindow}</Text>
        </View>
      </View>
    </View>
  );

  if (order.status === 'reserved') {
    return (
      <ReanimatedSwipeable
        ref={swipeableRef}
        renderLeftActions={renderLeftActions}
        renderRightActions={renderRightActions}
      >
        {card}
      </ReanimatedSwipeable>
    );
  }

  return card;
}

// ─── Summary Bar ──────────────────────────────────────────────────────────────

function SummaryBar({ orders }: { orders: DashboardOrder[] }) {
  const reserved = orders.filter((o) => o.status === 'reserved').length;
  const collected = orders.filter((o) => o.status === 'collected').length;
  const revenue = orders
    .filter((o) => o.status === 'collected')
    .reduce((sum, o) => sum + o.totalPrice, 0);

  return (
    <View style={styles.summaryBar}>
      <View style={styles.summaryItem}>
        <Text style={styles.summaryValue}>{reserved}</Text>
        <Text style={styles.summaryLabel}>{strings.businessOrders.summaryReserved}</Text>
      </View>
      <View style={styles.summaryDivider} />
      <View style={styles.summaryItem}>
        <Text style={[styles.summaryValue, collected > 0 && styles.summaryValueGreen]}>
          {collected}
        </Text>
        <Text style={styles.summaryLabel}>{strings.businessOrders.summaryCollected}</Text>
      </View>
      <View style={styles.summaryDivider} />
      <View style={styles.summaryItem}>
        <Text style={styles.summaryValue}>${revenue.toFixed(2)}</Text>
        <Text style={styles.summaryLabel}>{strings.businessOrders.summaryRevenue}</Text>
      </View>
    </View>
  );
}

// ─── Empty State ──────────────────────────────────────────────────────────────

function OrdersEmptyState({ filter }: { filter: FilterKey }) {
  const messages: Record<FilterKey, string> = {
    all:       strings.businessOrders.emptyMessages.all,
    reserved:  strings.businessOrders.emptyMessages.reserved,
    collected: strings.businessOrders.emptyMessages.collected,
    cancelled: strings.businessOrders.emptyMessages.cancelled,
  };
  return (
    <View style={styles.emptyState}>
      <Ionicons name="receipt-outline" size={48} color={colors.gray[300]} />
      <Text style={styles.emptyText}>{messages[filter]}</Text>
    </View>
  );
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function OrdersScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { businessId } = useAuth();
  const [activeFilter, setActiveFilter] = useState<FilterKey>('all');
  const [dateFilter, setDateFilter] = useState<'today' | 'all'>('today');
  const dateFilterRef = useRef<'today' | 'all'>('today');
  const [allOrders, setAllOrders] = useState<DashboardOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filtered = allOrders.filter(
    (o) => activeFilter === 'all' || o.status === activeFilter
  );

  const load = useCallback(async (isRefresh = false) => {
    if (!businessId) return;
    isRefresh ? setRefreshing(true) : setLoading(true);
    setError(null);
    try {
      const data = await getBusinessOrders(businessId, dateFilterRef.current);
      setAllOrders(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      isRefresh ? setRefreshing(false) : setLoading(false);
    }
  }, [businessId]);

  const handleDateFilter = (f: 'today' | 'all') => {
    dateFilterRef.current = f;
    setDateFilter(f);
    load();
  };

  // Reload when navigating to this tab
  useFocusEffect(useCallback(() => { load(); }, [load]));

  // Reload when tapping the already-active tab
  useEffect(() => {
    return navigation.addListener('tabPress' as any, () => {
      if (navigation.isFocused()) load(true);
    });
  }, [navigation, load]);

  const handleCancel = async (id: string) => {
    try {
      await cancelOrder(id);
      setAllOrders((prev) =>
        prev.map((o) => (o.id === id ? { ...o, status: 'cancelled' as OrderStatus } : o))
      );
    } catch (e) {
      // Data-layer errors are already user-facing Spanish; reload so a stale card shows its real status.
      Alert.alert(strings.common.error, (e as Error).message);
      load(true);
    }
  };

  const handleCollect = async (id: string) => {
    try {
      await collectOrder(id);
      setAllOrders((prev) =>
        prev.map((o) => (o.id === id ? { ...o, status: 'collected' as OrderStatus } : o))
      );
    } catch (e) {
      // Data-layer errors are already user-facing Spanish; reload so a stale card shows its real status.
      Alert.alert(strings.common.error, (e as Error).message);
      load(true);
    }
  };

  if (loading) {
    return (
      <View style={[styles.centered, { paddingTop: insets.top }]}>
        <ActivityIndicator size="large" color={colors.primary[500]} />
      </View>
    );
  }

  if (error) {
    return (
      <View style={[styles.centered, { paddingTop: insets.top }]}>
        <Ionicons name="alert-circle-outline" size={40} color={colors.error} />
        <Text style={styles.errorText}>{error}</Text>
        <TouchableOpacity style={styles.retryBtn} onPress={() => load()}>
          <Text style={styles.retryText}>{strings.common.retry}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{strings.businessOrders.title}</Text>
        <View style={styles.dateToggle}>
          {(['today', 'all'] as const).map((f) => (
            <TouchableOpacity
              key={f}
              style={[styles.dateToggleBtn, dateFilter === f && styles.dateToggleBtnActive]}
              onPress={() => handleDateFilter(f)}
            >
              <Text style={[styles.dateToggleText, dateFilter === f && styles.dateToggleTextActive]}>
                {f === 'today' ? strings.businessOrders.dateFilterToday : strings.businessOrders.dateFilterAll}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* Summary bar */}
      <SummaryBar orders={allOrders} />

      {/* Filter bar */}
      <View style={styles.filterBar}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          {FILTERS.map((f) => {
            const count =
              f.key === 'all'
                ? allOrders.length
                : allOrders.filter((o) => o.status === f.key).length;
            const isActive = activeFilter === f.key;
            return (
              <TouchableOpacity
                key={f.key}
                style={[styles.filterPill, isActive && styles.filterPillActive]}
                onPress={() => setActiveFilter(f.key)}
              >
                <Text style={[styles.filterLabel, isActive && styles.filterLabelActive]}>
                  {f.label}
                </Text>
                <View style={[styles.filterCount, isActive && styles.filterCountActive]}>
                  <Text style={styles.filterCountText}>{count}</Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* Order list */}
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        renderItem={({ item }) => (
          <OrderCard order={item} onCancel={handleCancel} onCollect={handleCollect} />
        )}
        ListEmptyComponent={<OrdersEmptyState filter={activeFilter} />}
        ItemSeparatorComponent={() => <View style={{ height: spacing.md }} />}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => load(true)}
            tintColor={colors.primary[500]}
          />
        }
      />
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background.secondary,
  },

  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    backgroundColor: colors.background.secondary,
  },
  errorText: {
    fontSize: typography.fontSize.sm,
    color: colors.text.secondary,
    textAlign: 'center',
    paddingHorizontal: spacing.xl,
  },
  retryBtn: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.primary[500],
    borderRadius: borderRadius.full,
  },
  retryText: {
    fontSize: typography.fontSize.sm,
    fontWeight: typography.fontWeight.semibold,
    color: colors.white,
  },

  // Header
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    backgroundColor: colors.background.primary,
  },
  headerTitle: {
    fontSize: typography.fontSize.xxl,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.primary,
  },
  dateToggle: {
    flexDirection: 'row',
    backgroundColor: colors.background.tertiary,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: colors.gray[200],
    overflow: 'hidden',
  },
  dateToggleBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
  },
  dateToggleBtnActive: {
    backgroundColor: colors.primary[500],
  },
  dateToggleText: {
    fontSize: typography.fontSize.sm,
    fontWeight: typography.fontWeight.medium,
    color: colors.text.secondary,
  },
  dateToggleTextActive: {
    color: colors.white,
    fontWeight: typography.fontWeight.semibold,
  },

  // Summary bar
  summaryBar: {
    flexDirection: 'row',
    backgroundColor: colors.background.primary,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.sm,
  },
  summaryItem: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  summaryValue: {
    fontSize: typography.fontSize.xl,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.primary,
  },
  summaryValueGreen: {
    color: '#2E7D32',
  },
  summaryLabel: {
    fontSize: typography.fontSize.xs,
    color: colors.text.tertiary,
  },
  summaryDivider: {
    width: 1,
    backgroundColor: colors.gray[200],
    marginVertical: spacing.xs,
  },

  // Filter bar
  filterBar: {
    backgroundColor: colors.background.primary,
    borderBottomWidth: 1,
    borderBottomColor: colors.gray[200],
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.full,
    backgroundColor: colors.background.tertiary,
    borderWidth: 1,
    borderColor: colors.gray[200],
  },
  filterPillActive: {
    backgroundColor: colors.primary[50],
    borderColor: colors.primary[300],
  },
  filterLabel: {
    fontSize: typography.fontSize.sm,
    fontWeight: typography.fontWeight.medium,
    color: colors.text.secondary,
  },
  filterLabelActive: {
    color: colors.primary[700],
    fontWeight: typography.fontWeight.semibold,
  },
  filterCount: {
    backgroundColor: colors.gray[400],
    borderRadius: borderRadius.full,
    minWidth: 18,
    height: 18,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  filterCountActive: {
    backgroundColor: colors.primary[500],
  },
  filterCountText: {
    fontSize: 10,
    fontWeight: typography.fontWeight.bold,
    color: colors.white,
  },

  // List
  listContent: {
    padding: spacing.lg,
    paddingBottom: spacing.xxxxl,
  },

  // Order card
  card: {
    backgroundColor: colors.background.primary,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  codeWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  codeLabel: {
    fontSize: typography.fontSize.xs,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.tertiary,
    letterSpacing: 0.8,
  },
  codeValue: {
    fontSize: typography.fontSize.lg,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.primary,
    letterSpacing: 2,
  },
  statusBadge: {
    borderRadius: borderRadius.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
  },
  statusText: {
    fontSize: typography.fontSize.xs,
    fontWeight: typography.fontWeight.semibold,
  },
  bagTitle: {
    fontSize: typography.fontSize.base,
    fontWeight: typography.fontWeight.semibold,
    color: colors.text.primary,
  },
  qty: {
    fontWeight: typography.fontWeight.regular,
    color: colors.text.secondary,
  },

  // Meta row
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  metaText: {
    fontSize: typography.fontSize.xs,
    color: colors.text.tertiary,
  },
  metaDot: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: colors.gray[300],
  },

  // Swipe actions
  cancelAction: {
    backgroundColor: colors.error,
    borderRadius: borderRadius.lg,
    marginRight: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    gap: 4,
  },
  cancelActionText: {
    fontSize: typography.fontSize.xs,
    fontWeight: typography.fontWeight.semibold,
    color: colors.white,
  },
  collectAction: {
    backgroundColor: '#2E7D32',
    borderRadius: borderRadius.lg,
    marginLeft: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    gap: 4,
  },
  collectActionText: {
    fontSize: typography.fontSize.xs,
    fontWeight: typography.fontWeight.semibold,
    color: colors.white,
  },

  // Empty state
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xxxxl * 2,
    gap: spacing.md,
  },
  emptyText: {
    fontSize: typography.fontSize.base,
    color: colors.text.tertiary,
    textAlign: 'center',
  },
});
