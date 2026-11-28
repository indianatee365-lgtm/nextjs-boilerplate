-- "Left a mess" flag (2026-11-28). An admin ticks it on a booking; the
-- customer's NEXT booking then carries a "leave the bay the way you found it"
-- note on its confirmation and its door-code message, once.
alter table public.bookings add column if not exists left_mess_at timestamptz;
alter table public.bookings add column if not exists mess_reminder boolean not null default false;
alter table public.profiles add column if not exists mess_reminder_pending_at timestamptz;
