// "Left a mess" follow-up (Jerrod 2026-11-28). An admin ticks "Left a mess"
// on a booking (bookings.left_mess_at, profiles.mess_reminder_pending_at).
// The customer's NEXT booking, meaning the first one created after the flag,
// gets a short note on its confirmation and on its door-code message. Once a
// booking claims the note (bookings.mess_reminder = true) the profile flag is
// cleared, so it goes out for exactly one booking.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export const MESS_REMINDER_SMS =
  "\n\n🧹 Quick ask: please leave the bay the way you found it. We're a 24/7 self-serve facility " +
  "with no staff on site, and keeping it clean is what keeps our costs, and your prices, down. Thanks!"

export const MESS_REMINDER_HTML =
  `<p style="margin:16px 0 0;padding:14px 16px;border-radius:6px;background:#fff7e6;border:1px solid #f5d18a;color:#5c4400;font-size:14px;line-height:1.5;">` +
  `&#129529; <strong>Quick ask:</strong> please leave the bay the way you found it. We&rsquo;re a 24/7 self-serve facility ` +
  `with no staff on site, and keeping it clean is what keeps our costs, and your prices, down. Thanks!</p>`

/**
 * Should this booking's confirmation / door-code message carry the note?
 * Claims the pending flag for this booking the first time it is asked.
 * Never throws: a lookup problem must never block a confirmation or a code.
 */
export async function messReminderFor(db: Db, bookingId: string): Promise<boolean> {
  try {
    const { data: booking } = await db
      .from("bookings")
      .select("id, user_id, created_at, mess_reminder")
      .eq("id", bookingId)
      .maybeSingle()
    if (!booking) return false
    if (booking.mess_reminder) return true

    const { data: profile } = await db
      .from("profiles")
      .select("mess_reminder_pending_at")
      .eq("id", booking.user_id)
      .maybeSingle()
    const pendingAt = profile?.mess_reminder_pending_at as string | null | undefined
    if (!pendingAt) return false
    // Only a booking made after the flag: never the flagged booking itself.
    if (new Date(booking.created_at).getTime() <= new Date(pendingAt).getTime()) return false

    // Claim it for this booking first (so its door-code message carries it
    // too), then clear the profile flag only if it is still the same flag.
    await db.from("bookings").update({ mess_reminder: true }).eq("id", bookingId)
    await db
      .from("profiles")
      .update({ mess_reminder_pending_at: null })
      .eq("id", booking.user_id)
      .eq("mess_reminder_pending_at", pendingAt)
    return true
  } catch {
    return false
  }
}
