-- ─── tilopay_auth_token ──────────────────────────────────────────────────────
-- Single-row cache for Heist's platform-wide Tilopay API bearer token (from /login).
-- Shared across all edge-function isolates so we only re-login when the token nears
-- expiry, instead of on every Tilopay call. The id column is a singleton guard — there
-- is only ever one row. expires_at is buffer-adjusted by the edge function (refresh a
-- few minutes early), so it represents "safe to use until".

CREATE TABLE public.tilopay_auth_token (
  id            boolean     PRIMARY KEY DEFAULT true,
  access_token  text        NOT NULL,
  token_type    text        NOT NULL DEFAULT 'bearer',
  expires_at    timestamptz NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tilopay_auth_token_singleton CHECK (id)
);

-- RLS on with no policies: clients can never read or write this token. Only edge
-- functions using the service role (which bypasses RLS) touch this row.
ALTER TABLE public.tilopay_auth_token ENABLE ROW LEVEL SECURITY;
