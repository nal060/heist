import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts'
import { TILOPAY_BASE, IS_MOCK, getTilopayToken, generateOrderNumber } from '../_shared/tilopay.ts'
import { performTilopayCharge } from '../_shared/tilopay-logic.ts'
import { handleChargeSaved, type ChargeDeps } from './handler.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

interface ChargeSavedBody {
  order_id: string
  payment_method_id: string
  idempotency_key: string
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const tilopayKey = Deno.env.get('TILOPAY_KEY')!
    const currency = Deno.env.get('TILOPAY_CURRENCY') ?? 'USD'

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json(401, { error: 'Unauthorized' })

    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const { data: { user }, error: authError } = await supabase.auth.getUser(
      authHeader.replace('Bearer ', ''),
    )
    if (authError || !user) return json(401, { error: 'Unauthorized' })

    const { order_id, payment_method_id, idempotency_key }: ChargeSavedBody = await req.json()
    if (!idempotency_key) return json(400, { error: 'Missing idempotency_key' })

    // ─── Mock fast-path ────────────────────────────────────────────────────────
    if (IS_MOCK) {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      const mockTilopayOrderId = `MOCK-${crypto.randomUUID().slice(0, 8)}`
      await supabase.from('payments').update({
        payment_status: 'completed',
        tilopay_order_id: mockTilopayOrderId,
        updated_at: new Date().toISOString(),
      }).eq('order_id', order_id)
      return json(200, { success: true, tilopay_order_id: mockTilopayOrderId })
    }

    // Wire the real Supabase / Tilopay IO into the injectable handler.
    const deps: ChargeDeps = {
      currency,
      generateOrderNumber,

      async getPaymentMethod(id) {
        const { data } = await supabase
          .from('payment_methods')
          .select('id, user_id, card_token, is_active')
          .eq('id', id)
          .eq('is_active', true)
          .single()
        return data ?? null
      },

      async getPaymentByOrder(orderId) {
        const { data } = await supabase
          .from('payments')
          .select('id, total, payment_status, tilopay_business_account_id')
          .eq('order_id', orderId)
          .single()
        return data ?? null
      },

      async getOrder(orderId) {
        const { data } = await supabase
          .from('orders')
          .select('surplus_bag_id, user_id, status')
          .eq('id', orderId)
          .single()
        return data ?? null
      },

      async getBusinessIdForBag(bagId) {
        const { data } = await supabase
          .from('surplus_bags')
          .select('business_id')
          .eq('id', bagId)
          .single()
        return data?.business_id ?? null
      },

      async getActiveTilopayAccountId(businessId) {
        const { data } = await supabase
          .from('tilopay_business_accounts')
          .select('id')
          .eq('business_id', businessId)
          .eq('account_status', 'active')
          .single()
        return data?.id ?? null
      },

      async charge(params) {
        const bearerToken = await getTilopayToken()
        return performTilopayCharge(fetch, { base: TILOPAY_BASE, bearerToken, key: tilopayKey, ...params })
      },

      async markPaymentCompleted(orderId, tilopayOrderId) {
        await supabase.from('payments').update({
          payment_status: 'completed',
          tilopay_order_id: tilopayOrderId,
          updated_at: new Date().toISOString(),
        }).eq('order_id', orderId)
      },

      async markPaymentFailed(orderId) {
        await supabase.from('payments').update({
          payment_status: 'failed',
          updated_at: new Date().toISOString(),
        }).eq('order_id', orderId)
      },

      async releaseOrder(orderId) {
        const { error } = await supabase.rpc('release_unpaid_order', { p_order_id: orderId })
        if (error) throw new Error(error.message)
      },

      async insertPaymentEvent(evt) {
        const { error } = await supabase.from('tilopay_payment_events').insert({
          payment_id: evt.payment_id,
          tilopay_order_id: evt.tilopay_order_id,
          event_type: 'process_recurrent_payment',
          parsed_status: evt.parsed_status,
          http_endpoint: '/api/v1/processRecurrentPayment',
          raw_payload: evt.raw_payload,
          source: 'edge_function',
        })
        if (error) console.error(`Failed to insert tilopay_payment_events (${evt.parsed_status}):`, error.message)
      },

      async claimIdempotency({ key, orderId, userId, paymentId }) {
        // Atomic claim: a unique insert wins the right to charge. Postgres rejects a
        // duplicate key (23505), at which point we read the existing row to decide.
        const { data: inserted, error: insertErr } = await supabase
          .from('payment_idempotency_keys')
          .insert({
            idempotency_key: key,
            order_id: orderId,
            user_id: userId,
            payment_id: paymentId,
            attempt_status: 'in_flight',
          })
          .select('id')
          .maybeSingle()

        if (!insertErr && inserted) return { status: 'claimed' }

        const { data: existing } = await supabase
          .from('payment_idempotency_keys')
          .select('attempt_status, tilopay_order_id')
          .eq('idempotency_key', key)
          .maybeSingle()

        // Insert failed for a reason other than an existing row — surface it.
        if (!existing) throw new Error(insertErr?.message ?? 'Failed to claim idempotency key')

        if (existing.attempt_status === 'succeeded') {
          return { status: 'succeeded', tilopayOrderId: existing.tilopay_order_id ?? null }
        }
        if (existing.attempt_status === 'failed') return { status: 'failed' }
        // in_flight / timed_out → a charge is (or was) already running for this key.
        // Phase 4 reconciliation resolves a timed_out key against Tilopay.
        return { status: 'in_flight' }
      },

      async resolveIdempotency({ key, status, tilopayOrderId }) {
        const { error } = await supabase
          .from('payment_idempotency_keys')
          .update({
            attempt_status: status,
            tilopay_order_id: tilopayOrderId,
            resolved_at: new Date().toISOString(),
          })
          .eq('idempotency_key', key)
        if (error) console.error(`Failed to resolve idempotency key (${status}):`, error.message)
      },
    }

    const result = await handleChargeSaved(deps, {
      userId: user.id,
      userEmail: user.email ?? null,
      orderId: order_id,
      paymentMethodId: payment_method_id,
      idempotencyKey: idempotency_key,
    })
    return json(result.status, result.body)
  } catch (err) {
    return json(500, { error: (err as Error).message })
  }
})
