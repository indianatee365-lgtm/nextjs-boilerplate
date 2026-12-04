-- Campaigns (Jerrod 2026-12-03): sales, notices and league seasons as one unit.
-- Decide, switch on, it runs between starts_at and ends_at everywhere at once
-- (site, checkout, phone agent), then turns itself off. Live =
-- armed AND ended_early_at IS NULL AND starts_at <= now() < ends_at.
create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('sale', 'notice', 'league')),
  name text not null,
  armed boolean not null default false,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  ended_early_at timestamptz,
  settings jsonb not null default '{}'::jsonb,
  banner_text text,
  band_title text,
  band_body text,
  phone_text text,
  link_path text,
  is_template boolean not null default false,
  announce_email_id uuid,
  reminder_email_id uuid,
  announce_sms_text text,
  announce_sms_sent_at timestamptz,
  reminder_sms_text text,
  reminder_sms_sent_at timestamptz,
  wrapup jsonb,
  wrapup_sent_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint campaigns_dates check (ends_at > starts_at)
);
create index if not exists campaigns_live_idx on public.campaigns (armed, starts_at, ends_at) where armed;
alter table public.campaigns enable row level security;
-- Server-side only (service role). No public policies on purpose.

alter table public.bookings add column if not exists campaign_id uuid;
alter table public.gift_cards add column if not exists campaign_id uuid;
alter table public.hour_credits add column if not exists campaign_id uuid;
create index if not exists bookings_campaign_idx on public.bookings (campaign_id) where campaign_id is not null;
