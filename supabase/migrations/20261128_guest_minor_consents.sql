-- Guest minor consent (2026-11-28): parental consent for a 16/17 year old who
-- plays as a guest on someone else's booking. Written only by the server
-- (service role) from /minor-consent; RLS on with no policies.
create table if not exists public.guest_minor_consents (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  parent_name text not null,
  parent_phone text not null,
  parent_email text,
  minor_name text not null,
  minor_age smallint not null check (minor_age in (16, 17)),
  booked_by text,
  visit_date date,
  waiver_snapshot text not null,
  ip_address text
);
alter table public.guest_minor_consents enable row level security;
