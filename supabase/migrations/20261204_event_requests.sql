-- Event request form (2026-12-04). Public form on /events and at /events/request
-- (a link Jerrod can text a customer) so the customer answers the event questions
-- in one go instead of a day of back-and-forth texts. Service role only.
create table if not exists public.event_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  phone text not null,
  email text not null,
  reach_by text not null default 'text',      -- text | call | email
  occasion text not null,
  event_name text,
  event_date date not null,
  start_time text not null,                   -- "19:00"
  hours numeric not null,
  bays text not null,                         -- "1".."4" | "not_sure"
  host text not null,                         -- yes | no | maybe
  tables text not null,                       -- yes | no
  notes text,
  handled_at timestamptz
);

alter table public.event_requests enable row level security;
