-- Allow 'process_recurrent_payment' as a tilopay_payment_events.event_type.
-- Saved-card charges now use Tilopay's /api/v1/processRecurrentPayment endpoint
-- (the non-existent process_cof endpoint was replaced). The old 'process_cof' value
-- is kept for backward compatibility with any historical rows.

ALTER TABLE public.tilopay_payment_events
  DROP CONSTRAINT tilopay_payment_events_event_type_check,
  ADD CONSTRAINT tilopay_payment_events_event_type_check CHECK (
    event_type = ANY (ARRAY[
      'order_created',
      'process_cof',
      'process_recurrent_payment',
      'callback_received',
      'status_poll',
      'split_liquidation',
      'token_obtained',
      'refund_initiated'
    ])
  );
