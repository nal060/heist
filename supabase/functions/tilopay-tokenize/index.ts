import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts'
import { TILOPAY_BASE, IS_MOCK, getTilopayToken } from '../_shared/tilopay.ts'
import { parseTokenizeResponse } from '../_shared/tilopay-logic.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// HTTPS sentinel the TilopayWebView intercepts; must match EXPO_PUBLIC_TILOPAY_REDIRECT_BASE.
const TILOPAY_REDIRECT_URL =
  Deno.env.get('TILOPAY_REDIRECT_URL') ?? 'https://xuqzaozukhhuzukagrlp.supabase.co/payment-callback'

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey)
    const { data: { user }, error: authError } = await supabase.auth.getUser(
      authHeader.replace('Bearer ', '')
    )
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    if (IS_MOCK) {
      return new Response(JSON.stringify({ url: 'mock://tokenize' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const key = Deno.env.get('TILOPAY_KEY')!
    const userEmail = user.email!
    const bearerToken = await getTilopayToken()

    // Tilopay requires first/last name for the cardholder. Pull from the consumer profile,
    // falling back to the email local part so neither field is ever empty.
    const { data: profile } = await supabase
      .from('consumer_profiles')
      .select('first_name, last_name')
      .eq('user_id', user.id)
      .maybeSingle()
    const firstName = profile?.first_name?.trim() || userEmail.split('@')[0]
    const lastName = profile?.last_name?.trim() || firstName

    const res = await fetch(`${TILOPAY_BASE}/api/v1/processTokenize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({
        key,
        email: userEmail,
        firstName,
        lastName,
        redirect: TILOPAY_REDIRECT_URL,
        language: 'es',
        token_version: 'v2',
      }),
    })

    if (!res.ok) {
      throw new Error(`Tilopay processTokenize failed: ${res.status} ${res.statusText}`)
    }

    const json = await res.json()
    const { url } = parseTokenizeResponse(json)

    return new Response(JSON.stringify({ url }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
