-- Event thank-you email (2026-12-01): sent the morning after by events-daily.
-- Default on for every event, existing ones included (Jerrod: "I want it automatic").
alter table public.events add column if not exists followup_sent_at timestamptz;
alter table public.events add column if not exists followup_auto boolean not null default true;
