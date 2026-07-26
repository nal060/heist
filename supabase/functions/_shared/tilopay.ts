import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { computeExpiresAt, parseLoginResponse, tokenIsFresh } from './tilopay-logic.ts'

// Re-exported so existing callers keep importing it from here.
export { generateOrderNumber } from './tilopay-logic.ts'

export const TILOPAY_BASE = 'https://app.tilopay.com'

export const IS_MOCK = Deno.env.get('TILOPAY_MOCK') === 'true'

// Refresh the token this long before it actually expires so it never dies mid-request.
const EXPIRY_BUFFER_MS = 5 * 60 * 1000

// In-memory L1 cache (per isolate). The DB row is the shared source of truth.
let memoToken: { accessToken: string; expiresAt: number } | null = null

let serviceClient: SupabaseClient | null = null
function getServiceClient(): SupabaseClient {
  if (!serviceClient) {
    serviceClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )
  }
  return serviceClient
}

// expiresAt is already buffer-adjusted: it's the "safe to use until" instant.
async function loginAndStore(): Promise<{ accessToken: string; expiresAt: number }> {
  const apiuser = Deno.env.get('TILOPAY_API_USER')!
  const password = Deno.env.get('TILOPAY_API_PASSWORD')!
  const key = Deno.env.get('TILOPAY_KEY')!

  const res = await fetch(`${TILOPAY_BASE}/api/v1/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiuser, password, application: key }),
  })

  if (!res.ok) {
    throw new Error(`Tilopay login failed: ${res.status} ${res.statusText}`)
  }

  const json = await res.json()
  const { accessToken, tokenType, expiresIn } = parseLoginResponse(json)

  const expiresAt = computeExpiresAt(expiresIn, Date.now(), EXPIRY_BUFFER_MS)

  const { error } = await getServiceClient()
    .from('tilopay_auth_token')
    .upsert({
      id: true,
      access_token: accessToken,
      token_type: tokenType,
      expires_at: new Date(expiresAt).toISOString(),
      updated_at: new Date().toISOString(),
    })
  if (error) throw new Error(`Failed to store Tilopay token: ${error.message}`)

  return { accessToken, expiresAt }
}

// Returns a valid Tilopay bearer token, re-using the cached one until it nears expiry.
export async function getTilopayToken(): Promise<string> {
  if (IS_MOCK) return 'mock-token'

  const now = Date.now()

  if (memoToken && tokenIsFresh(memoToken.expiresAt, now)) {
    return memoToken.accessToken
  }

  const { data, error } = await getServiceClient()
    .from('tilopay_auth_token')
    .select('access_token, expires_at')
    .eq('id', true)
    .maybeSingle()
  if (error) throw new Error(`Failed to read Tilopay token: ${error.message}`)

  if (data) {
    const expiresAt = new Date(data.expires_at).getTime()
    if (tokenIsFresh(expiresAt, now)) {
      memoToken = { accessToken: data.access_token, expiresAt }
      return data.access_token
    }
  }

  const fresh = await loginAndStore()
  memoToken = fresh
  return fresh.accessToken
}
