-- Which ad (if any) led to each sale (2026-12-28). One row per booking, hour
-- pack or gift card, written by the confirmation pages (lib/attribution.ts)
-- from the t365_src cookie set when a visitor arrives from an ad link. No
-- money here: /admin/ad-returns joins to stripe_payments for amounts.
-- Nothing in the booking or payment flow reads this table.
-- Undo: drop table public.sale_attribution;

create table if not exists public.sale_attribution (
  id bigserial primary key,
  kind text not null,              -- booking | hour_pack | gift_card
  ref text not null,               -- booking id, or Stripe PaymentIntent id
  user_id uuid,
  channel text not null,           -- google_ads | meta | tiktok | <utm_source> | none
  paid_signal boolean not null default false,
  gclid text, gbraid text, wbraid text, fbclid text, ttclid text,
  utm_source text, utm_medium text, utm_campaign text, utm_content text,
  landing_path text,
  referrer_host text,
  clicked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (kind, ref)
);

create index if not exists sale_attribution_created_idx on public.sale_attribution (created_at desc);
create index if not exists sale_attribution_channel_idx on public.sale_attribution (channel, created_at desc);

-- Service role only.
alter table public.sale_attribution enable row level security;
