-- Gift card emails go out exactly once, whoever created the card (2026-11-28).
-- The webhook claims this (null -> now) before emailing the recipient.
-- Existing cards were backfilled so nothing old is ever resent.
alter table public.gift_cards add column if not exists recipient_emailed_at timestamptz;
update public.gift_cards set recipient_emailed_at = created_at where recipient_emailed_at is null;
