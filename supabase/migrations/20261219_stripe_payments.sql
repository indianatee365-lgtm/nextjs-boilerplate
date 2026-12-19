-- Local copy of Stripe charges (2026-12-19), so payment questions can be
-- answered from the database without opening Stripe. Filled only by the
-- /api/cron/stripe-payments-sync job (reads Stripe, upserts here). Nothing in
-- the booking or payment flow reads or writes these tables. Stripe stays the
-- source of truth; this is a mirror, refreshed every 15 minutes.
-- Undo: drop table public.stripe_payments; drop table public.stripe_sync_state;

create table if not exists public.stripe_payments (
  charge_id text primary key,
  payment_intent_id text,
  invoice_id text,
  subscription_id text,
  billing_reason text,
  customer_id text,
  user_id uuid,
  booking_id uuid,
  kind text not null default 'other',
  status text not null,
  amount numeric(10,2) not null,
  amount_refunded numeric(10,2) not null default 0,
  refunded boolean not null default false,
  disputed boolean not null default false,
  currency text not null default 'usd',
  card_brand text,
  card_last4 text,
  failure_message text,
  description text,
  metadata jsonb not null default '{}'::jsonb,
  charged_at timestamptz not null,
  synced_at timestamptz not null default now()
);

create index if not exists stripe_payments_user_idx on public.stripe_payments (user_id, charged_at desc);
create index if not exists stripe_payments_pi_idx on public.stripe_payments (payment_intent_id);
create index if not exists stripe_payments_sub_idx on public.stripe_payments (subscription_id, charged_at desc);
create index if not exists stripe_payments_booking_idx on public.stripe_payments (booking_id);
create index if not exists stripe_payments_charged_idx on public.stripe_payments (charged_at desc);

create table if not exists public.stripe_sync_state (
  id text primary key,
  cursor_at timestamptz not null,
  last_success_at timestamptz,
  last_alert_at timestamptz,
  last_error text
);

-- Service role only (admin pages and the cron use the service client).
alter table public.stripe_payments enable row level security;
alter table public.stripe_sync_state enable row level security;
