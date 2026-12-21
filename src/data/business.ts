import { supabase } from '../lib/supabase';
import { strings } from '../constants/strings';
import { formatPickupWindow, formatTime } from '../utils/formatTime';
import type { OrderStatus, BagStatus, MerchantMonthlySettlement } from '../types';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface DashboardOrder {
  id: string;
  pickupCode: string;
  bagTitle: string;
  quantity: number;
  totalPrice: number;
  pickupDate?: string;
  pickupWindow: string;
  status: OrderStatus;
  reservedAt: string;
  isOutsideWindow?: boolean;
}

export interface DashboardBag {
  id: string;
  title: string;
  available: number;
  total: number;
  price: number;
  status: BagStatus;
  photoUrl: string | null;
  scheduleDays: string;
  scheduleTime: string;
}

export interface BusinessDashboard {
  businessName: string;
  stats: {
    activeBags: number;
    ordersToday: number;
    revenueToday: number;
  };
  recentOrders: DashboardOrder[];
  activeBags: DashboardBag[];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function outsidePickupWindow(pickupDate: string, startTime: string, endTime: string): boolean {
  const now = new Date();
  const start = new Date(`${pickupDate}T${startTime}`);
  const end = new Date(`${pickupDate}T${endTime}`);
  return now < start || now > end;
}

function relativeTime(isoString: string): string {
  const diffMin = Math.floor((Date.now() - new Date(isoString).getTime()) / 60000);
  if (diffMin < 1) return 'ahora mismo';
  if (diffMin < 60) return `hace ${diffMin} min`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `hace ${h} h`;
  return `hace ${Math.floor(h / 24)} d`;
}

// ─── Queries ──────────────────────────────────────────────────────────────────

/**
 * Fetches all dashboard data for a business in two parallel round-trips.
 */
const DAY_ABBREVS = ['dom.', 'lun.', 'mar.', 'mié.', 'jue.', 'vie.', 'sáb.'];

function formatScheduleSummary(
  scheduleRows: { day_of_week: number; start_time: string; end_time: string }[]
): { days: string; time: string } {
  if (scheduleRows.length === 0) return { days: '', time: '' };
  const sorted = [...scheduleRows].sort((a, b) => a.day_of_week - b.day_of_week);
  const days = sorted.map((s) => DAY_ABBREVS[s.day_of_week] ?? '').join(', ');
  const time = formatPickupWindow(sorted[0].start_time, sorted[0].end_time);
  return { days, time };
}

export async function getBusinessDashboard(businessId: string): Promise<BusinessDashboard> {
  const today = new Date().toISOString().split('T')[0];

  // Round-trip 1: profile + visible bags (active + draft)
  const [{ data: business, error: bizError }, { data: visibleBagsData, error: bagsError }] =
    await Promise.all([
      supabase.from('businesses').select('name, photo_url').eq('id', businessId).single(),
      supabase
        .from('surplus_bags')
        .select('id, title, quantity_available, quantity_total, discounted_price, status, pickup_start_time, pickup_end_time')
        .eq('business_id', businessId)
        .in('status', ['active', 'draft']),
    ]);

  if (bizError) throw new Error('No se pudo cargar el negocio: ' + bizError.message);
  if (bagsError) throw new Error('No se pudieron cargar las bolsas: ' + bagsError.message);

  const bags = visibleBagsData ?? [];
  const bagIds = bags.map((b) => b.id);

  // Round-trip 2: today's stats + recent orders + bag schedules
  const [todayRes, recentOrders, scheduleRes] = await Promise.all([
    supabase
      .from('orders')
      .select('total_price, status, surplus_bags!inner(business_id)')
      .eq('surplus_bags.business_id', businessId)
      .eq('pickup_date', today)
      .neq('status', 'cancelled'),
    getBusinessOrders(businessId, 'all'),
    bagIds.length > 0
      ? supabase
          .from('bag_pickup_schedule')
          .select('bag_id, day_of_week, start_time, end_time')
          .in('bag_id', bagIds)
          .eq('is_active', true)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (todayRes.error) throw new Error('No se pudieron cargar los pedidos: ' + todayRes.error.message);

  const todayOrders = todayRes.data ?? [];
  const schedules = (scheduleRes.data ?? []) as { bag_id: string; day_of_week: number; start_time: string; end_time: string }[];
  const businessPhoto = business?.photo_url ?? null;

  // Group schedules by bag_id
  const scheduleByBag = new Map<string, typeof schedules>();
  for (const s of schedules) {
    const arr = scheduleByBag.get(s.bag_id) ?? [];
    arr.push(s);
    scheduleByBag.set(s.bag_id, arr);
  }

  const activeBagsCount = bags.filter((b) => b.status === 'active').length;

  return {
    businessName: business?.name ?? 'Mi Negocio',
    stats: {
      activeBags: activeBagsCount,
      ordersToday: todayOrders.length,
      revenueToday: todayOrders
        .filter((o) => o.status === 'collected')
        .reduce((sum, o) => sum + Number(o.total_price), 0),
    },
    recentOrders: recentOrders.slice(0, 10),
    activeBags: bags.map((b) => {
      const bagSchedule = scheduleByBag.get(b.id) ?? [];
      const { days, time } = formatScheduleSummary(bagSchedule);
      return {
        id: b.id,
        title: b.title,
        available: b.quantity_available,
        total: b.quantity_total,
        price: Number(b.discounted_price),
        status: b.status as BagStatus,
        photoUrl: businessPhoto,
        scheduleDays: days,
        scheduleTime: time,
      };
    }),
  };
}

// ─── Bags tab ─────────────────────────────────────────────────────────────────

export interface BusinessBag {
  id: string;
  title: string;
  originalPrice: number;
  discountedPrice: number;
  quantityTotal: number;
  quantityAvailable: number;
  pickupStart: string;
  pickupEnd: string;
  date: string;
  status: BagStatus;
}

function formatBagDate(dateStr: string): string {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (dateStr === today.toISOString().split('T')[0]) return 'Hoy';
  if (dateStr === yesterday.toISOString().split('T')[0]) return 'Ayer';
  if (dateStr === tomorrow.toISOString().split('T')[0]) return 'Mañana';
  return dateStr;
}

/**
 * Fetches bags for a business, ordered by date DESC.
 * Pass a status to query server-side using the (date, status) index.
 * Pass nothing to retrieve all bags.
 */
export async function getBusinessBags(
  businessId: string,
  status?: BagStatus
): Promise<BusinessBag[]> {
  let query = supabase
    .from('surplus_bags')
    .select(
      'id, title, original_price, discounted_price, quantity_total, quantity_available, pickup_start_time, pickup_end_time, date, status'
    )
    .eq('business_id', businessId)
    .order('date', { ascending: false })
    .order('created_at', { ascending: false });

  if (status) {
    query = query.eq('status', status);
  }

  const { data, error } = await query;
  if (error) throw new Error('No se pudieron cargar las bolsas: ' + error.message);

  return (data ?? []).map((b) => ({
    id: b.id,
    title: b.title,
    originalPrice: Number(b.original_price),
    discountedPrice: Number(b.discounted_price),
    quantityTotal: b.quantity_total,
    quantityAvailable: b.quantity_available,
    pickupStart: formatTime(b.pickup_start_time),
    pickupEnd: formatTime(b.pickup_end_time),
    date: formatBagDate(b.date),
    status: b.status as BagStatus,
  }));
}

// ─── Create bag ───────────────────────────────────────────────────────────────

export interface CreateBagPayload {
  title: string;
  description: string | null;
  originalPrice: number;
  discountedPrice: number;
  date: string;
  pickupStartTime: string;
  pickupEndTime: string;
  quantityTotal: number;
}

/**
 * Inserts a new active surplus bag for the given business.
 * Returns the created bag's id.
 */
export async function createBag(
  businessId: string,
  payload: CreateBagPayload
): Promise<string> {
  const { data, error } = await supabase
    .from('surplus_bags')
    .insert({
      business_id: businessId,
      title: payload.title,
      description: payload.description,
      original_price: payload.originalPrice,
      discounted_price: payload.discountedPrice,
      date: payload.date,
      pickup_start_time: payload.pickupStartTime,
      pickup_end_time: payload.pickupEndTime,
      quantity_total: payload.quantityTotal,
      quantity_available: payload.quantityTotal,
      status: 'active',
    })
    .select('id')
    .single();
  if (error) throw new Error('No se pudo crear la bolsa: ' + error.message);
  return data.id;
}

// ─── Orders tab ───────────────────────────────────────────────────────────────

/**
 * Looks up a single order by pickup code for a given business.
 * Returns null if the code doesn't exist for this business.
 */
export async function getOrderByCode(
  businessId: string,
  pickupCode: string
): Promise<DashboardOrder | null> {
  const { data, error } = await supabase
    .from('orders')
    .select(
      'id, pickup_code, quantity, total_price, pickup_date, pickup_start_time, pickup_end_time, status, reserved_at, surplus_bags!inner(title, business_id)'
    )
    .eq('surplus_bags.business_id', businessId)
    .eq('pickup_code', pickupCode)
    .maybeSingle();

  if (error) throw new Error('Error al buscar el pedido: ' + error.message);
  if (!data) return null;

  const pickupDate = (data as any).pickup_date ?? '';
  return {
    id: data.id,
    pickupCode: data.pickup_code,
    bagTitle: (data.surplus_bags as unknown as { title: string } | null)?.title ?? '—',
    quantity: data.quantity,
    totalPrice: Number(data.total_price),
    pickupDate: formatBagDate(pickupDate),
    pickupWindow: formatPickupWindow(data.pickup_start_time, data.pickup_end_time),
    status: data.status as OrderStatus,
    reservedAt: relativeTime(data.reserved_at),
    isOutsideWindow: outsidePickupWindow(pickupDate, data.pickup_start_time, data.pickup_end_time),
  };
}

/**
 * Fetches orders for a business, ordered by reserved_at DESC.
 * Pass dateFilter='today' to scope to today only, 'all' for all orders.
 */
export async function getBusinessOrders(
  businessId: string,
  dateFilter: 'today' | 'all' = 'today'
): Promise<DashboardOrder[]> {
  let query = supabase
    .from('orders')
    .select(
      'id, pickup_code, quantity, total_price, pickup_date, pickup_start_time, pickup_end_time, status, reserved_at, surplus_bags!inner(title, business_id)'
    )
    .eq('surplus_bags.business_id', businessId)
    .order('reserved_at', { ascending: false });

  if (dateFilter === 'today') {
    const today = new Date().toISOString().split('T')[0];
    query = query.eq('pickup_date', today);
  }

  const { data, error } = await query;
  if (error) throw new Error('No se pudieron cargar los pedidos: ' + error.message);

  return (data ?? []).map((o) => ({
    id: o.id,
    pickupCode: o.pickup_code,
    bagTitle: (o.surplus_bags as unknown as { title: string } | null)?.title ?? '—',
    quantity: o.quantity,
    totalPrice: Number(o.total_price),
    pickupDate: formatBagDate(o.pickup_date ?? ''),
    pickupWindow: formatPickupWindow(o.pickup_start_time, o.pickup_end_time),
    status: o.status as OrderStatus,
    reservedAt: relativeTime(o.reserved_at),
  }));
}

export async function cancelOrder(orderId: string): Promise<void> {
  // Cancel only if still reserved — this both prevents cancelling a collected order and
  // guards against restoring stock twice on a repeated cancel.
  const { data, error } = await supabase
    .from('orders')
    .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
    .eq('id', orderId)
    .eq('status', 'reserved')
    .select('surplus_bag_id, quantity')
    .maybeSingle();
  if (error) throw new Error(strings.businessOrders.cancelFailed);
  // No row means it was already collected or cancelled elsewhere — the caller must not show it as cancelled.
  if (!data) throw new Error(strings.businessOrders.notReserved);
  if (!data.surplus_bag_id) return;

  const { error: restoreError } = await supabase.rpc('restore_bag_quantity', {
    bag_id: data.surplus_bag_id,
    amount: data.quantity,
  });
  if (restoreError) throw new Error(strings.businessOrders.cancelFailed);
}

export async function collectOrder(orderId: string): Promise<void> {
  // Only reserved → collected: a stale list must not hand over a cancelled order.
  const { data, error } = await supabase
    .from('orders')
    .update({ status: 'collected', collected_at: new Date().toISOString() })
    .eq('id', orderId)
    .eq('status', 'reserved')
    .select('id')
    .maybeSingle();
  if (error) throw new Error(strings.businessOrders.collectFailed);
  if (!data) throw new Error(strings.businessOrders.notReserved);
}

// ─── Cancel bag ───────────────────────────────────────────────────────────────

/**
 * Cancels a surplus bag and all of its reserved orders in parallel.
 */
export async function cancelBag(bagId: string): Promise<void> {
  // Cancel the still-reserved orders first so we can reclaim their held stock, then cancel
  // the bag. Sequential (not parallel) because the restore total depends on what was cancelled.
  const { data: cancelledOrders, error: ordersError } = await supabase
    .from('orders')
    .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
    .eq('surplus_bag_id', bagId)
    .eq('status', 'reserved')
    .select('quantity');
  if (ordersError) throw new Error('No se pudieron cancelar los pedidos: ' + ordersError.message);

  const { error: bagError } = await supabase
    .from('surplus_bags')
    .update({ status: 'cancelled' })
    .eq('id', bagId);
  if (bagError) throw new Error('No se pudo cancelar la bolsa: ' + bagError.message);

  const restoreTotal = (cancelledOrders ?? []).reduce((sum, o) => sum + o.quantity, 0);
  if (restoreTotal > 0) {
    const { error: restoreError } = await supabase.rpc('restore_bag_quantity', {
      bag_id: bagId,
      amount: restoreTotal,
    });
    if (restoreError) throw new Error(strings.businessBags.cancelFailed);
  }
}

// ─── Business bag detail ──────────────────────────────────────────────────────

export async function getBusinessBagById(bagId: string): Promise<{
  bag: import('../types').SurplusBag;
  schedule: import('../types').BagPickupSchedule[];
  photos: import('../types').BagPhoto[];
} | null> {
  const { data: bag, error: bagError } = await supabase
    .from('surplus_bags')
    .select('*')
    .eq('id', bagId)
    .single();

  if (bagError || !bag) return null;

  const [scheduleRes, photosRes] = await Promise.all([
    supabase
      .from('bag_pickup_schedule')
      .select('*')
      .eq('bag_id', bagId)
      .eq('is_active', true)
      .order('day_of_week'),
    supabase
      .from('bag_photos')
      .select('*')
      .eq('bag_id', bagId)
      .order('display_order'),
  ]);

  return {
    bag: bag as import('../types').SurplusBag,
    schedule: (scheduleRes.data ?? []) as import('../types').BagPickupSchedule[],
    photos: (photosRes.data ?? []) as import('../types').BagPhoto[],
  };
}

export async function updateBagStatus(bagId: string, status: BagStatus): Promise<void> {
  const { error } = await supabase
    .from('surplus_bags')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', bagId);
  if (error) throw new Error('No se pudo actualizar el estado: ' + error.message);
}

// ─── Payout settlements (Phase 1c) ──────────────────────────────────────────────

const MONTHLY_SETTLEMENT_COLUMNS = [
  'id', 'business_id', 'period_year', 'period_month',
  'gross_total', 'merchant_net_total', 'monch_total', 'tax_total', 'order_count',
  'status', 'tilopay_split_reference', 'liquidated_at', 'created_at', 'updated_at',
].join(', ');

export interface BusinessPayoutSummary {
  // Merchant net accrued for the running month — the amount owed, liquidated at month end.
  currentMonthNet: number;
  currentMonthOrders: number;
  // Closed months, newest first (each carries its own liquidation status).
  history: MerchantMonthlySettlement[];
}

export async function getBusinessPayoutSummary(businessId: string): Promise<BusinessPayoutSummary> {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;

  const { data, error } = await supabase
    .from('merchant_monthly_settlements')
    .select(MONTHLY_SETTLEMENT_COLUMNS)
    .eq('business_id', businessId)
    .order('period_year', { ascending: false })
    .order('period_month', { ascending: false });

  if (error) throw new Error('No se pudo obtener el resumen de pagos: ' + error.message);

  const rows = (data ?? []) as unknown as MerchantMonthlySettlement[];
  const isCurrent = (r: MerchantMonthlySettlement) => r.period_year === year && r.period_month === month;
  const current = rows.find(isCurrent);

  return {
    currentMonthNet: Number(current?.merchant_net_total ?? 0),
    currentMonthOrders: current?.order_count ?? 0,
    history: rows.filter((r) => !isCurrent(r)),
  };
}
