import React, { useCallback, useRef, useState } from 'react';
import {
  View,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing, typography, borderRadius, shadows } from '../../src/theme';
import { useAuth } from '../../src/context/AuthContext';
import type { BagStatus } from '../../src/types';
import {
  getBusinessBags,
  cancelBag,
  type BusinessBag,
} from '../../src/data/business';
import { strings } from '../../src/constants/strings';
import { friendlyErrorMessage } from '../../src/utils/friendlyError';

// ─── Filter config ────────────────────────────────────────────────────────────

type FilterKey = 'all' | 'active' | 'draft' | 'sold_out' | 'expired' | 'cancelled';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all',       label: strings.businessBags.filters.all },
  { key: 'active',    label: strings.businessBags.filters.active },
  { key: 'draft',     label: strings.businessBags.filters.draft },
  { key: 'sold_out',  label: strings.businessBags.filters.sold_out },
  { key: 'expired',   label: strings.businessBags.filters.expired },
  { key: 'cancelled', label: strings.businessBags.filters.cancelled },
];

const STATUS_CONFIG: Record<BagStatus, { label: string; bg: string; text: string }> = {
  active:    { label: strings.businessBags.statusLabels.active,    bg: '#E8F5E9', text: '#2E7D32' },
  draft:     { label: strings.businessBags.statusLabels.draft,     bg: '#F5F5F5', text: '#757575' },
  sold_out:  { label: strings.businessBags.statusLabels.sold_out,  bg: '#FFF8E1', text: '#F57F17' },
  expired:   { label: strings.businessBags.statusLabels.expired,   bg: '#FFEBEE', text: '#C62828' },
  cancelled: { label: strings.businessBags.statusLabels.cancelled, bg: '#F5F5F5', text: '#9E9E9E' },
};

// ─── Bag Card ─────────────────────────────────────────────────────────────────

function BagCard({
  bag,
  onCancel,
  onRelist,
  onPress,
}: {
  bag: BusinessBag;
  onCancel: (id: string) => void;
  onRelist: (bag: BusinessBag) => void;
  onPress: () => void;
}) {
  const swipeableRef = useRef<SwipeableMethods>(null);
  const cfg = STATUS_CONFIG[bag.status];
  const discountPct = Math.round((1 - bag.discountedPrice / bag.originalPrice) * 100);
  const isAvailable = bag.quantityAvailable > 0;
  const isRelistable = bag.status === 'expired' || bag.status === 'cancelled' || bag.status === 'sold_out';

  const renderLeftActions = () => (
    <TouchableOpacity
      style={styles.cancelAction}
      onPress={() => {
        swipeableRef.current?.close();
        onCancel(bag.id);
      }}
    >
      <Ionicons name="close-circle-outline" size={20} color={colors.white} />
      <Text style={styles.cancelActionText}>{strings.businessBags.cancelAction}</Text>
    </TouchableOpacity>
  );

  const renderRightActions = () => (
    <TouchableOpacity
      style={styles.relistAction}
      onPress={() => {
        swipeableRef.current?.close();
        onRelist(bag);
      }}
    >
      <Ionicons name="refresh-outline" size={20} color={colors.white} />
      <Text style={styles.relistActionText}>{strings.businessBags.relistAction}</Text>
    </TouchableOpacity>
  );

  const card = (
    <TouchableOpacity activeOpacity={0.7} onPress={onPress}>
      <View style={[styles.bagCard, shadows.sm]}>
        {/* Title + status */}
        <View style={styles.cardTopRow}>
          <View style={styles.cardTitleWrap}>
            <Text style={styles.cardTitle} numberOfLines={1}>{bag.title}</Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: cfg.bg }]}>
            <Text style={[styles.statusText, { color: cfg.text }]}>{cfg.label}</Text>
          </View>
        </View>

        {/* Pricing + quantity */}
        <View style={styles.cardMidRow}>
          <View style={styles.priceGroup}>
            <Text style={styles.discountedPrice}>${bag.discountedPrice.toFixed(2)}</Text>
            <Text style={styles.originalPrice}>${bag.originalPrice.toFixed(2)}</Text>
            <View style={styles.discountBadge}>
              <Text style={styles.discountText}>-{discountPct}%</Text>
            </View>
          </View>
          <View style={styles.qtyGroup}>
            <Ionicons
              name="people-outline"
              size={14}
              color={isAvailable ? colors.text.secondary : colors.error}
            />
            <Text style={[styles.qtyText, !isAvailable && styles.qtyEmpty]}>
              {bag.quantityAvailable}/{bag.quantityTotal}
            </Text>
          </View>
        </View>

        {/* Pickup */}
        <View style={styles.cardBottomRow}>
          <View style={styles.pickupInfo}>
            <Ionicons name="time-outline" size={13} color={colors.text.tertiary} />
            <Text style={styles.pickupText}>
              {bag.date} · {bag.pickupStart}–{bag.pickupEnd}
            </Text>
          </View>
        </View>
      </View>
    </TouchableOpacity>
  );

  if (bag.status === 'active') {
    return (
      <ReanimatedSwipeable ref={swipeableRef} renderLeftActions={renderLeftActions}>
        {card}
      </ReanimatedSwipeable>
    );
  }

  if (bag.status === 'sold_out') {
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

  if (isRelistable) {
    return (
      <ReanimatedSwipeable ref={swipeableRef} renderRightActions={renderRightActions}>
        {card}
      </ReanimatedSwipeable>
    );
  }

  return card;
}

// ─── Empty State ──────────────────────────────────────────────────────────────

function BagsEmptyState({ filter }: { filter: FilterKey }) {
  const messages: Record<FilterKey, string> = {
    all:       strings.businessBags.emptyMessages.all,
    active:    strings.businessBags.emptyMessages.active,
    draft:     strings.businessBags.emptyMessages.draft,
    sold_out:  strings.businessBags.emptyMessages.sold_out,
    expired:   strings.businessBags.emptyMessages.expired,
    cancelled: strings.businessBags.emptyMessages.cancelled,
  };
  return (
    <View style={styles.emptyState}>
      <Ionicons name="bag-outline" size={48} color={colors.gray[300]} />
      <Text style={styles.emptyText}>{messages[filter]}</Text>
    </View>
  );
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function BagsScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { businessId } = useAuth();
  const [activeFilter, setActiveFilter] = useState<FilterKey>('all');
  const [allBags, setAllBags] = useState<BusinessBag[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Derived — filter switching is instant, no extra network requests
  const filtered = allBags.filter(
    (b) => activeFilter === 'all' || b.status === activeFilter
  );

  const load = useCallback(async (isRefresh = false) => {
    if (!businessId) return;
    isRefresh ? setRefreshing(true) : setLoading(true);
    setError(null);
    try {
      const data = await getBusinessBags(businessId);
      setAllBags(data);
    } catch (e) {
      setError(friendlyErrorMessage(e));
    } finally {
      isRefresh ? setRefreshing(false) : setLoading(false);
    }
  }, [businessId]);

  // Reload each time the tab comes into focus
  useFocusEffect(
    useCallback(() => { load(); }, [load])
  );

  const handleCreate = () => router.push('/bag/create' as any);
  const handleCancel = async (id: string) => {
    try {
      await cancelBag(id);
      setAllBags((prev) =>
        prev.map((b) => (b.id === id ? { ...b, status: 'cancelled' as const } : b))
      );
    } catch (e) {
      // TODO: surface error to user
    }
  };
  const handleRelist = (bag: BusinessBag) =>
    router.push({
      pathname: '/bag/create',
      params: {
        title: bag.title,
        originalPrice: String(bag.originalPrice),
        discountedPrice: String(bag.discountedPrice),
        quantityTotal: String(bag.quantityTotal),
        pickupStartLabel: bag.pickupStart,
        pickupEndLabel: bag.pickupEnd,
      },
    } as any);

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
        <Text style={styles.headerTitle}>{strings.businessBags.headerTitle}</Text>
        <TouchableOpacity style={styles.addBtn} onPress={handleCreate}>
          <Ionicons name="add" size={20} color={colors.white} />
        </TouchableOpacity>
      </View>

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
                ? allBags.length
                : allBags.filter((b) => b.status === f.key).length;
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

      {/* Bag list */}
      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        renderItem={({ item }) => <BagCard bag={item} onCancel={handleCancel} onRelist={handleRelist} onPress={() => router.push(`/bag/edit/${item.id}`)} />}
        ListEmptyComponent={<BagsEmptyState filter={activeFilter} />}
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
  addBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary[500],
    borderRadius: borderRadius.full,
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

  // Bag card
  bagCard: {
    backgroundColor: colors.background.primary,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  cardTitleWrap: {
    flex: 1,
    marginRight: spacing.md,
  },
  cardTitle: {
    fontSize: typography.fontSize.base,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.primary,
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

  // Pricing
  cardMidRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  priceGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  discountedPrice: {
    fontSize: typography.fontSize.md,
    fontWeight: typography.fontWeight.bold,
    color: colors.text.primary,
  },
  originalPrice: {
    fontSize: typography.fontSize.sm,
    color: colors.text.tertiary,
    textDecorationLine: 'line-through',
  },
  discountBadge: {
    backgroundColor: colors.primary[50],
    borderRadius: borderRadius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  discountText: {
    fontSize: typography.fontSize.xs,
    fontWeight: typography.fontWeight.bold,
    color: colors.primary[600],
  },
  qtyGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  qtyText: {
    fontSize: typography.fontSize.sm,
    fontWeight: typography.fontWeight.medium,
    color: colors.text.secondary,
  },
  qtyEmpty: {
    color: colors.error,
  },

  // Bottom row
  cardBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.gray[100],
  },
  pickupInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pickupText: {
    fontSize: typography.fontSize.xs,
    color: colors.text.tertiary,
  },

  // Re-list swipe action
  relistAction: {
    backgroundColor: colors.primary[500],
    borderRadius: borderRadius.lg,
    marginLeft: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    gap: 4,
  },
  relistActionText: {
    fontSize: typography.fontSize.xs,
    fontWeight: typography.fontWeight.semibold,
    color: colors.white,
  },

  // Cancel swipe action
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
