-- Tilopay's tokenization redirect does not return card expiry, so a saved card may not
-- have month/year. Make these columns optional. The month range CHECK still applies to
-- non-null values.

ALTER TABLE public.payment_methods
  ALTER COLUMN card_expiry_month DROP NOT NULL,
  ALTER COLUMN card_expiry_year  DROP NOT NULL;
