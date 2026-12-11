-- One disclosure acknowledgment per booking (2026-12-10).
-- Before this, rows were unique per (user, disclosure), so every new booking
-- overwrote the previous row: booking_id and body_snapshot moved to the newest
-- booking while acknowledged_at kept the first-ever date, and league signups
-- set booking_id to null. Old rows are left as they are (not rewritten).
--
-- Step 1 (before the code deploy): add the per-booking key.
CREATE UNIQUE INDEX IF NOT EXISTS disclosure_acknowledgments_booking_disclosure_key
  ON public.disclosure_acknowledgments (booking_id, disclosure_id);

-- Step 2 (right after the code deploy): drop the per-user key so a customer's
-- second booking gets its own rows.
ALTER TABLE public.disclosure_acknowledgments
  DROP CONSTRAINT IF EXISTS disclosure_acknowledgments_user_id_disclosure_id_key;
DROP INDEX IF EXISTS public.disclosure_acknowledgments_user_id_disclosure_id_key;
