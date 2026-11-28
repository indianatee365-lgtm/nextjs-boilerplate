-- Read-only cleaning-staff schedule links (2026-11-28). Only a SHA-256 hash of
-- each secret token is stored. RLS on with no policies: service role only.
create table if not exists public.staff_calendar_links (
  id uuid primary key default gen_random_uuid(),
  label text,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.staff_calendar_links enable row level security;
