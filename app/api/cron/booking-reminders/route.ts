import { NextRequest, NextResponse } from "next/server"
import { messReminderFor } from "@/lib/bookings/mess-reminder"
import { createServiceClient } from "@/lib/supabase/server"
import { sendAccessCodeReminder, sendHandoffHeadsUp } from "@/lib/telnyx/sms"
import { sendAccessCodeEmail } from "@/lib/resend/email"
import { grantBayAccess } from "@/lib/access-control"
import { logEvent, logFailure } from "@/lib/observability/notify"
import { DOOR_OPENS_EARLY_MINUTES } from "@/lib/access-control/constants"
import { nextGroupStartsAt, previousGroupEndsAt } from "@/lib/bookings/handoff"

export const runtime = "nodejs"
// Normally ~1 s; the access-code recheck can add up to 10 s per racing booking.
export const maxDuration = 60


export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET
  const authHeader = request.headers.get("authorization")
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const supabase = await createServiceClient()

  const now = new Date()
  // Backward tail catches last-minute bookings the cron previously missed
  const windowStart = new Date(now.getTime() - 10 * 60 * 1000)  // 10 min ago
  // Forward reach matches exactly when the door unlocks, rather than being a
  // separate hardcoded 20 minutes. It used to run ahead of the door, so a
  // customer could be holding a code that would not work for another five
  // minutes with nothing telling them so - Travis Branch, code sent 16:10 for
  // a 16:30 booking whose door opened at 16:15, found live 2026-09-12.
  //
  // A failed run is still covered. A booking stays eligible from
  // starts_at - DOOR_OPENS_EARLY_MINUTES through to starts_at + 10 (that is
  // windowStart's backward tail), so 25 minutes rather than the 30 a
  // twenty-minute reach gave. At a five-minute cadence that is 5 or 6
  // attempts depending on how the schedule lines up, against 6 or 7 before:
  // exactly one fewer retry. Losing a code entirely still takes every one of
  // those runs failing in a row.
  //
  // The half that actually protects a customer standing at the door is the
  // backward tail, and it is untouched: someone who has already arrived is
  // still issued a code up to 10 minutes AFTER their start time. The query
  // is also idempotent (reminder_sent_at and access_code must both be null),
  // so a retry after a partial failure cannot double-send or re-grant.
  const windowEnd = new Date(now.getTime() + DOOR_OPENS_EARLY_MINUTES * 60 * 1000)

  const { data: bookings, error } = await supabase
    .from("bookings")
    .select(`
      id, user_id, bay_id, starts_at, ends_at,
      bays(name),
      profiles!user_id(first_name, last_name, phone, sms_consent)
    `)
    .eq("status", "confirmed")
    // The second bay of a two-bay booking never gets a code of its own: the
    // first bay's code opens the one front door for the whole group.
    .is("parent_booking_id", null)
    // Private events get their own door code (30 min either side), sent by
    // lib/events runEventDoors; never a second, shorter per-booking code.
    .filter("event_id", "is", null)
    .is("reminder_sent_at", null)
    .is("access_code", null)
    .gte("starts_at", windowStart.toISOString())
    .lte("starts_at", windowEnd.toISOString())
    .gt("ends_at", now.toISOString())

  if (error) {
    console.error("[cron/booking-reminders] query error", error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  // Two-bay bookings: the reminder for the first bay names both bays.
  const childNamesByParent = new Map<string, string[]>()
  const parentIds = (bookings ?? []).map((b) => b.id)
  if (parentIds.length > 0) {
    const { data: kids } = await supabase
      .from("bookings")
      .select("parent_booking_id, bays(name)")
      .in("parent_booking_id", parentIds)
      .eq("status", "confirmed")
    for (const k of (kids ?? []) as { parent_booking_id: string; bays: { name: string } | null }[]) {
      if (!k.bays?.name) continue
      childNamesByParent.set(k.parent_booking_id, [...(childNamesByParent.get(k.parent_booking_id) ?? []), k.bays.name])
    }
  }

  const results: { id: string; sent: boolean; error?: string }[] = []

  for (const booking of bookings ?? []) {
    const profile = booking.profiles as { first_name: string; last_name: string | null; phone: string | null; sms_consent: boolean } | null
    const bay = booking.bays as { name: string } | null

    // grantBayAccess() never actually uses `phone` internally, so
    // generation only needs a bay to grant access to - it was gated on
    // sms_consent here purely by accident, which silently left anyone who
    // declined SMS with no door code through any channel, and no alert
    // telling anyone that happened. Only the delivery channel (SMS vs
    // email) depends on consent now.
    if (!bay) {
      results.push({ id: booking.id, sent: false, error: "missing bay" })
      continue
    }
    const smsEligible = !!(profile?.phone && profile.sms_consent)
    // Set once THIS run saved a code: after that, an error (e.g. the text
    // failing) is a real delivery failure and must alert, never be skipped.
    let codeSavedHere = false

    try {
      const { pinCode, userId, accessPolicyId, scheduleId } = await grantBayAccess({
        bookingId: booking.id,
        firstName: profile?.first_name ?? "Customer",
        lastName:  profile?.last_name ?? undefined,
        phone:     profile?.phone ?? "",
        bayName:   bay.name,
        startsAt:  new Date(booking.starts_at),
        endsAt:    new Date(booking.ends_at),
      })

      // Persist the access code
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase as any)
        .from("bookings")
        .update({
          access_code: pinCode,
          unifi_visitor_id: userId,
          unifi_access_policy_id: accessPolicyId,
          unifi_schedule_id: scheduleId,
        })
        .eq("id", booking.id)
      codeSavedHere = true

      // Someone else has the bay until their start: say so, and that they can
      // wait in the room (lib/bookings/handoff.ts).
      const previousGroupUntil = await previousGroupEndsAt(supabase, booking.bay_id, booking.user_id, new Date(booking.starts_at))

      let deliveredTo: string | null = null
      if (smsEligible) {
        await sendAccessCodeReminder({ messReminder: await messReminderFor(supabase, booking.id),
          to: profile!.phone!,
          firstName: profile!.first_name,
          bayName: [bay.name, ...(childNamesByParent.get(booking.id) ?? [])].join(" and "),
          accessCode: pinCode,
          startsAt: new Date(booking.starts_at),
          previousGroupUntil,
        })
        deliveredTo = profile!.phone!
      } else {
        const { data: authUserRes } = await supabase.auth.admin.getUserById(booking.user_id)
        const email = authUserRes?.user?.email
        if (email) {
          await sendAccessCodeEmail({ messReminder: await messReminderFor(supabase, booking.id),
            to: email,
            firstName: profile?.first_name ?? "there",
            bayName: [bay.name, ...(childNamesByParent.get(booking.id) ?? [])].join(" and "),
            accessCode: pinCode,
            startsAt: new Date(booking.starts_at),
            previousGroupUntil,
          })
          deliveredTo = email
        }
      }

      // Mark reminder sent
      await supabase
        .from("bookings")
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .update({ reminder_sent_at: new Date().toISOString(), access_sent_at: new Date().toISOString() } as any)
        .eq("id", booking.id)

      results.push({ id: booking.id, sent: !!deliveredTo })
      if (deliveredTo) {
        await logEvent(supabase, "access-code-sent-cron", `booking=${booking.id} channel=${smsEligible ? "sms" : "email"} to=${deliveredTo}`)
      } else {
        // Code was generated and saved (visible on the account page either
        // way) but there was no phone AND no email to push it to - genuinely
        // rare, worth a human looking at rather than dying silently.
        await logFailure(supabase, "access-code-NO-CHANNEL",
          `booking=${booking.id} - code generated but no phone/consent and no account email to deliver it to`,
          `ALERT booking=${booking.id} has an access code but no way to deliver it (no phone/consent, no account email). Customer may not know their code.`)
      }
    } catch (err) {
      // A booking made minutes before its start gets its code from the
      // payment path (lib/bookings/create.ts, "access-code-sent-immediate")
      // at the same moment this cron can pick it up. Both create the same
      // UniFi schedule; the loser gets CODE_ACCESS_POLICY_SCHEDULE_NAME_EXIST
      // and used to send a false "Customer may be locked out" alert
      // (2026-11-17, 7:00 PM booking: the customer had the code 3 s later).
      // Give the other path up to 10 s to finish, and only alert if the
      // booking still has no code. The payment path alerts on its own
      // delivery failures.
      const issuedElsewhere = !codeSavedHere && (await accessCodeIssuedElsewhere(supabase, booking.id))
      if (issuedElsewhere) {
        results.push({ id: booking.id, sent: true })
        await logEvent(supabase, "access-code-cron-skipped",
          `booking=${booking.id} code already issued by another path; cron error ignored: ${String(err).slice(0, 160)}`)
        continue
      }
      results.push({ id: booking.id, sent: false, error: String(err) })
      await logFailure(supabase, "access-code-CRON-FAILED",
        `booking=${booking.id} starts_at=${booking.starts_at} err=${String(err).slice(0, 200)}`,
        `ALERT Access code FAILED (cron), booking=${booking.id} session at ${new Date(booking.starts_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}. Customer may be locked out. CALL THEM.`)
    }
  }

  const failed = results.filter(r => !r.sent).length
  await logEvent(supabase, failed > 0 ? "booking-reminders-cron-PARTIAL" : "booking-reminders-cron-ok",
    `processed=${results.length} sent=${results.length - failed} failed=${failed}`)

  const headsUps = await sendHandoffHeadsUps(supabase, now)

  return NextResponse.json({ processed: results.length, results, headsUps })
}

// True once the booking has an access code from any path. Polls for up to
// 10 s because the other path may still be talking to UniFi.
async function accessCodeIssuedElsewhere(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  bookingId: string,
): Promise<boolean> {
  for (let i = 0; i < 6; i++) {
    const { data } = await supabase.from("bookings").select("access_code").eq("id", bookingId).maybeSingle()
    if (data?.access_code) return true
    if (i < 5) await new Promise((r) => setTimeout(r, 2000))
  }
  return false
}

// Texts the current customer about ten minutes before the end when another
// customer has the bay right after them (lib/bookings/handoff.ts). This cron
// runs every 5 minutes, so a 7-minute window catches every booking at least
// once; the admin_logs check keeps a second hit from texting twice. Kept out
// of the access-code loop above so a failure here can never touch door codes.
const HEADS_UP_LATEST_MINUTES = 12
const HEADS_UP_EARLIEST_MINUTES = 5

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function sendHandoffHeadsUps(supabase: any, now: Date): Promise<number> {
  try {
    const { data: ending } = await supabase
      .from("bookings")
      .select("id, user_id, bay_id, ends_at, bays(name), profiles!user_id(first_name, phone, sms_consent)")
      .eq("status", "confirmed")
      // One text per group: the second bay of a two-bay booking is checked
      // along with its first bay below, and private events run on their own.
      .is("parent_booking_id", null)
      .filter("event_id", "is", null)
      .gt("ends_at", new Date(now.getTime() + HEADS_UP_EARLIEST_MINUTES * 60 * 1000).toISOString())
      .lte("ends_at", new Date(now.getTime() + HEADS_UP_LATEST_MINUTES * 60 * 1000).toISOString())

    let sent = 0
    for (const booking of ending ?? []) {
      const profile = booking.profiles as { first_name: string; phone: string | null; sms_consent: boolean } | null
      if (!profile?.phone || !profile.sms_consent) continue

      const { data: already } = await supabase
        .from("admin_logs")
        .select("id")
        .eq("event", "handoff-heads-up-sent")
        .eq("detail", `booking=${booking.id}`)
        .limit(1)
      if (already?.length) continue

      const { data: kids } = await supabase
        .from("bookings")
        .select("bay_id, bays(name)")
        .eq("parent_booking_id", booking.id)
        .eq("status", "confirmed")
      const bays = [
        { id: booking.bay_id as string, name: (booking.bays as { name: string } | null)?.name ?? "your bay" },
        ...((kids ?? []) as { bay_id: string; bays: { name: string } | null }[]).map((k) => ({ id: k.bay_id, name: k.bays?.name ?? "your bay" })),
      ]

      for (const bay of bays) {
        const nextGroupAt = await nextGroupStartsAt(supabase, bay.id, booking.user_id, new Date(booking.ends_at))
        if (!nextGroupAt) continue
        await sendHandoffHeadsUp({ to: profile.phone, firstName: profile.first_name, bayName: bay.name, nextGroupAt })
        await logEvent(supabase, "handoff-heads-up-sent", `booking=${booking.id}`)
        sent++
        break
      }
    }
    return sent
  } catch (err) {
    await logFailure(supabase, "handoff-heads-up-FAILED", `err=${String(err).slice(0, 200)}`)
    return 0
  }
}
