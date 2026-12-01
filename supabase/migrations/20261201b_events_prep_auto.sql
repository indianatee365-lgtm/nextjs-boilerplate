-- 2026-12-01: what-to-expect email sends itself 7 days out unless turned off
alter table public.events add column if not exists prep_auto boolean not null default true;
update public.events set prep_auto = false where created_at < now();
