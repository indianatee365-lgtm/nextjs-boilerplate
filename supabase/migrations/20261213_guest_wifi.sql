-- Guest Wi-Fi password shown in door code texts and emails (2026-12-13).
-- One row. labserver's weekly rotation script (~/scripts/tee365-guest-wifi-rotate.py)
-- changes the password on the UniFi access point first, then writes it here.
-- Service role only: RLS on, no policies.
create table if not exists public.guest_wifi (
  id int primary key default 1 check (id = 1),
  ssid text not null,
  password text not null,
  rotated_at timestamptz not null default now()
);
alter table public.guest_wifi enable row level security;
insert into public.guest_wifi (id, ssid, password) values (1, 'Tee365 Guest', 'golf365guest')
  on conflict (id) do nothing;
