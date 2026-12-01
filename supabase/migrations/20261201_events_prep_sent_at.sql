-- 2026-12-01: what-to-expect email sent marker
alter table public.events add column if not exists prep_sent_at timestamptz;
