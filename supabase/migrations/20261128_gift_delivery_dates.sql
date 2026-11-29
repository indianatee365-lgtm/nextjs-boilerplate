-- Dated gift delivery (2026-11-28). A gift card or gifted hour pack can be
-- emailed on a date the buyer picks. The card/hours are created at payment;
-- only the recipient's email waits here until /api/cron/gift-deliveries
-- sends it. Service role only (RLS on, no policies).
create table if not exists public.gift_deliveries (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('gift_card', 'hour_pack')),
  stripe_payment_id text not null unique, -- '<pi>-bonus' for a Black Friday bonus card
  send_at timestamptz not null,
  sent_at timestamptz,
  attempts int not null default 0,
  last_error text,
  recipient_email text not null,
  buyer_email text,
  payload jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.gift_deliveries enable row level security;
create index if not exists gift_deliveries_due_idx on public.gift_deliveries (send_at) where sent_at is null;
