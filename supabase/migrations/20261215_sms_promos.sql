-- Promo-text consent, separate from booking-text consent (2026-12-15).
-- Signup's text choice says "plus the occasional exclusive offer", so web
-- signups that turned texts on count as promo consent. Accounts made by admin
-- phone booking, the phone agent, or events never saw that wording (they have
-- no password), so they get booking texts only.
-- Undo: alter table public.profiles drop column sms_promos;
alter table public.profiles add column if not exists sms_promos boolean not null default false;

update public.profiles p
set sms_promos = true
from auth.users u
where u.id = p.id
  and p.sms_consent = true
  and coalesce(u.encrypted_password, '') <> '';
