import { NextRequest, NextResponse, after } from "next/server"
import { timingSafeEqual } from "crypto"
import { sendInfoSms, sendBookingLinkSms, sendBookingStartLinkSms } from "@/lib/telnyx/sms"
import { createServiceClient } from "@/lib/supabase/server"
import { notifyOwner, logEvent, logFailure, getAdminSetting, formatDuration } from "@/lib/observability/notify"
import { createBooking } from "@/lib/bookings/create"
import { holdsBayFilter } from "@/lib/bookings/pending-hold"
import { pickBestBay, buildBayUsage, buildAdjacencyGaps, wearWindowStart } from "@/lib/bookings/bay-selection"
import {
  isFoundersDaySession,
  hasFoundersDayCredit,
  isEarlyAccessEligibleSession,
  isPublicBookingOpen,
  isActiveFounder,
  PUBLIC_EARLIEST_BOOKABLE_START,
  FOUNDERS_DAY_START,
} from "@/lib/bookings/launch-gate"

import { parseReportedTime, findBookingAt, formatFacilityTime } from "@/lib/incidents"
import { describeCallerPaymentStatus } from "@/lib/bookings/payment-check"
import { getPricePerHour, getSeasonType, PREMIUM_START_HOUR, PREMIUM_END_HOUR } from "@/lib/pricing/engine"
import { getLiveSale } from "@/lib/campaigns/server"
import { bayDiscount, describeAudience, describeBay, endsWord } from "@/lib/campaigns/rules"

const OWNER_PHONE = "+15749990622"

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "")
  if (digits.length === 10) return "+1" + digits
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits
  return raw.startsWith("+") ? raw : "+" + raw
}

function parseArgs(raw: unknown): Record<string, string> {
  if (typeof raw === "string") {
    try { return JSON.parse(raw) } catch { return {} }
  }
  if (raw && typeof raw === "object") return raw as Record<string, string>
  return {}
}

async function handleLookupMembership(phone: string): Promise<string> {
  const supabase = await createServiceClient()
  const normalized = normalizePhone(phone)

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, first_name")
    .eq("phone", normalized)
    .single()

  if (!profile) {
    return "No account found for that phone number. They may be registered under a different number, or may not have a membership yet."
  }

  const { data: membership } = await supabase
    .from("memberships")
    .select("plan_type, founder_status_active, membership_paused, current_period_end")
    .eq("user_id", profile.id)
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(1)
    .single()

  if (!membership) {
    return `Found account for ${profile.first_name ?? "that number"} but no active membership.`
  }

  const parts: string[] = []
  parts.push(`Member: ${profile.first_name ?? "unknown"}`)
  parts.push(`Plan: ${membership.plan_type}`)
  if (membership.founder_status_active) parts.push("Founding member: yes")
  if (membership.membership_paused) parts.push("Status: PAUSED")
  else parts.push("Status: active")
  if (membership.current_period_end) {
    const nextCharge = new Date(membership.current_period_end)
    parts.push(`Next charge: ${nextCharge.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Indiana/Indianapolis" })}`)
  }

  return parts.join(". ")
}

async function handleLookupUpcomingBooking(phone: string): Promise<string> {
  const supabase = await createServiceClient()
  const normalized = normalizePhone(phone)

  const { data: profile } = await supabase
    .from("profiles")
    .select("id, first_name")
    .eq("phone", normalized)
    .single()

  if (!profile) {
    return "No account found for that phone number."
  }

  const now = new Date()
  const windowEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000)

  // 2027-01-01: this returned one row with no status check, so an unpaid
  // two-bay checkout came back as "you're all set, Bay 1" and the second bay
  // was "not found". Now: cancelled rows are skipped, every bay at the first
  // start time is listed, and an unpaid checkout is spelled out as NOT booked
  // so the agent cannot read it as confirmed.
  const { data: bookings } = await supabase
    .from("bookings")
    .select("id, starts_at, ends_at, access_code, status, created_at, bay_id, bays(number, name)")
    .eq("user_id", profile.id)
    .neq("status", "cancelled")
    .gte("ends_at", now.toISOString())
    .lte("starts_at", windowEnd.toISOString())
    .order("starts_at", { ascending: true })
    .limit(8)

  if (!bookings || bookings.length === 0) {
    return `No upcoming bookings found for ${profile.first_name ?? "that account"} in the next 24 hours.`
  }

  type Row = { starts_at: string; ends_at: string; access_code: string | null; status: string; created_at: string; bays?: { number: number; name: string } | null }
  const rows = bookings as Row[]
  const first = rows[0]
  const sameSlot = rows.filter((r) => r.starts_at === first.starts_at)
  const start = new Date(first.starts_at)
  const opts: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" }
  const startStr = start.toLocaleTimeString("en-US", opts)
  const dateStr = start.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "America/Indiana/Indianapolis" })
  const holdCutoff = Date.now() - 15 * 60 * 1000

  const confirmed = sameSlot.filter((r) => r.status === "confirmed")
  const unpaid = sameSlot.filter((r) => r.status === "pending")
  const bayList = (list: Row[]) => list.map((r) => {
    const end = new Date(r.ends_at).toLocaleTimeString("en-US", opts)
    return r.bays ? `Bay ${r.bays.number} until ${end}` : `a bay until ${end}`
  }).join(" and ")

  const parts: string[] = [`${profile.first_name ?? "Member"}, ${dateStr} at ${startStr}`]
  if (confirmed.length) {
    parts.push(`CONFIRMED and paid: ${bayList(confirmed)}`)
    const code = confirmed.find((r) => r.access_code)?.access_code
    parts.push(code ? `Access code: ${code}` : "No access code assigned yet, it is texted about 15 minutes before the start")
  }
  if (unpaid.length) {
    const inProgress = unpaid.some((r) => new Date(r.created_at).getTime() > holdCutoff)
    parts.push(
      `NOT PAID, NOT BOOKED: ${bayList(unpaid)}. ` +
      (inProgress
        ? "Their online checkout was started but payment has not gone through yet. The bay is only held for a few minutes. "
        : "Their online checkout was never finished, so the bay is NOT reserved. ") +
      "Do NOT tell them they are all set or confirmed for these bays. Tell them the payment did not go through and offer to text the booking link so they can finish booking."
    )
  }
  if (rows.length > sameSlot.length) parts.push(`They also have ${rows.length - sameSlot.length} more booking(s) later in the next 24 hours`)

  return parts.join(". ")
}

async function handleSendInfoSms(callerPhone: string): Promise<string> {
  if (!callerPhone || callerPhone === "unknown") {
    return "I wasn't able to get your phone number from the call. Would you like me to read it instead?"
  }
  try {
    await sendInfoSms(callerPhone)
    return "Done. Sent the website and email to your phone."
  } catch (err) {
    console.error("[send_info_sms] failed", { callerPhone, err })
    return "Sorry, the text didn't go through. Would you like me to read it instead?"
  }
}

async function handleReportIssue(args: Record<string, string>, callerPhone: string): Promise<string> {
  const description = args.description?.trim() || "No details given"
  const bay = args.bay?.trim()

  try {
    const supabase = await createServiceClient()
    await logEvent(
      supabase,
      "phone-agent-customer-report",
      `caller=${callerPhone} bay=${bay || "unspecified"} report=${description}`,
    )
  } catch (err) {
    console.error("[report_issue] db log failed", err)
  }

  await notifyOwner(
    [
      "Tee365 customer report (phone):",
      bay ? `Bay: ${bay}` : null,
      `From: ${callerPhone}`,
      `Report: ${description}`,
    ].filter(Boolean).join("\n")
  )

  return "Thank you, I've passed that along to our team right away. We're always working to make this a world-class experience, and reports like yours are exactly how we get there."
}

async function handleCaptureEventLead(args: Record<string, string>, callerPhone: string): Promise<string> {
  const name = args.name?.trim() || "unknown"
  const eventType = args.event_type?.trim() || "unspecified"
  const eventDate = args.event_date?.trim() || "unspecified"
  const phone = args.phone?.trim() || callerPhone || "unknown"

  try {
    const supabase = await createServiceClient()
    await supabase.from("event_leads").insert({
      name,
      event_type: eventType,
      event_date: eventDate,
      phone,
      caller_phone: callerPhone || null,
    })
  } catch (err) {
    console.error("[capture_event_lead] db insert failed", err)
  }

  const smsText = [
    "Tee365 event lead:",
    `Name: ${name}`,
    `Type: ${eventType}`,
    `Date: ${eventDate}`,
    `Phone: ${phone}`,
  ].join("\n")

  try {
    await fetch("https://api.telnyx.com/v2/messages", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + process.env.TELNYX_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.TELNYX_PHONE_NUMBER,
        to: OWNER_PHONE,
        text: smsText,
      }),
    })
  } catch (err) {
    console.error("[capture_event_lead] sms failed", err)
  }

  return "Got it. I have sent your information to Jerrod and I will transfer you to him now."
}

// transferCall used to be Vapi's native predefined tool type, which dials the
// destination entirely inside Vapi/Telnyx with zero visibility to us. On
// 2026-07-26 a transfer silently failed - Telnyx accepted the transfer
// command but never placed the second call leg, so the owner's phone never
// rang and nobody found out. This custom function tool alerts the owner
// immediately, before attempting the live transfer, so a failure on Telnyx's
// side is no longer silent.
const TRANSFER_HEAD_START_MS = 8000

async function handleTransferToHuman(
  args: Record<string, string>,
  callerPhone: string,
  call: Record<string, unknown> | undefined
): Promise<string> {
  const reason = args.reason?.trim() || "needs help"
  const selfReportedName = args.caller_name?.trim()
  const profileName = await lookupCallerName(callerPhone)
  const displayName = selfReportedName || profileName || "unknown caller"
  const supabase = await createServiceClient()
  const who = `${displayName} (${callerPhone})`
  // Leads the alert with PAID / NOT PAID so the owner never has to work it
  // out under pressure. See lib/bookings/payment-check.ts for why.
  const callerId = await lookupCallerId(supabase, callerPhone).catch(() => null)
  const paymentStatus = await describeCallerPaymentStatus(supabase, callerId)
  // A banned caller is named at the very top (2026-12-01, Jerrod), so he
  // knows before he picks up. The ban itself is silent to the caller.
  let bannedLine = ""
  if (callerId) {
    const { data: ban } = await supabase.from("profiles").select("banned, banned_reason").eq("id", callerId).maybeSingle()
    const b = ban as { banned: boolean | null; banned_reason: string | null } | null
    if (b?.banned) bannedLine = `BANNED CALLER. ${b.banned_reason ? `Reason on file: ${b.banned_reason.slice(0, 220)}` : "No reason on file."}\n\n`
  }

  // The phone rings the moment this lands, so the notification banner is all
  // Jerrod sees (2026-12-02). One line says it all: paid or not, who, why.
  const verdict = bannedLine ? "\u26D4 BANNED"
    : paymentStatus.startsWith("PAID") ? "\u2705 PAID"
      : paymentStatus.startsWith("NOT PAID") ? "\u{1F534} NOT PAID"
        : "\u26A0\uFE0F CHECK PAYMENT"
  const shortReason = reason.length > 70 ? reason.slice(0, 67).trimEnd() + "..." : reason
  const headline = `${verdict} \u00B7 ${displayName} \u00B7 ${shortReason}\n\n`

  await Promise.allSettled([
    notifyOwner(`${headline}${bannedLine}${paymentStatus}\n\nTee365 call transfer: ${who} - ${reason}. Ringing you in about 8 seconds. If your phone doesn't ring in the next minute, reach them back - the transfer may have failed silently.`),
    logEvent(supabase, "call-transfer-initiated", `caller=${callerPhone} name=${displayName} (self-reported=${selfReportedName ?? "none"}, profile=${profileName ?? "none"}) reason=${reason}`),
  ])

  const controlUrl = (call?.monitor as Record<string, unknown> | undefined)?.controlUrl as string | undefined
  if (!controlUrl) {
    console.error("[transfer_to_human] no monitor.controlUrl on call object", { callId: call?.id })
    await logEvent(supabase, "call-transfer-control-FAILED", `no controlUrl, caller=${callerPhone}`)
    return "I'm having trouble connecting you right now. I've sent your number to our team and they'll call you back shortly."
  }

  // Head start (2026-12-02, Jerrod): the alert text lands the moment his
  // phone rings, so all he could read was "NOT PAID". The transfer now waits
  // TRANSFER_HEAD_START_MS after the alert so he has read it before it rings.
  // The wait runs after this tool has answered (after()), because the
  // transfer_to_human tool has a 15-second limit in Vapi and the caller would
  // otherwise hear "something went wrong" on a slow lookup. A spoken warm
  // transfer is not possible: our Vapi number is on Telnyx, and Vapi's warm
  // transfer modes only work on Twilio.
  after(async () => {
    await new Promise((r) => setTimeout(r, TRANSFER_HEAD_START_MS))
    let failure: string | null = null
    try {
      const res = await fetch(controlUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "transfer",
          // No spoken content: the tool's own hold line (set in Vapi) already
          // told the caller to stay on the line, in the agent's voice.
          destination: { type: "number", number: OWNER_PHONE },
        }),
      })
      if (!res.ok) {
        const bodyText = await res.text().catch(() => "")
        console.error("[transfer_to_human] control API call failed", { status: res.status, bodyText })
        failure = `status=${res.status} body=${bodyText.slice(0, 200)}`
      }
    } catch (err) {
      console.error("[transfer_to_human] control API threw", err)
      failure = String(err).slice(0, 200)
    }
    if (failure) {
      await logEvent(supabase, "call-transfer-control-FAILED", `${failure} caller=${callerPhone}`)
      await Promise.allSettled([
        notifyOwner(`Transfer FAILED for ${who}. They are still on with the phone agent or hung up. Text them back from Admin > SMS.`),
        fetch(controlUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "say",
            content: "I'm having trouble connecting you right now. I've sent your number to our team and they'll reach out to you shortly.",
          }),
        }),
      ])
    }
  })

  return "Please hold for just a moment while I get someone for you. Stay on the line."
}

// Shared by handleCheckAvailability and handleCreatePhoneBooking - we never
// tell callers which bays exist or let them pick one (Jerrod: "we don't do
// that"), so both just need "is anything open" / "give me one open bay",
// never a list of names. Which bay it actually picks is pickBestBay()'s job
// (see lib/bookings/bay-selection.ts) - space it away from whoever's
// already booked nearby, don't always hand out bay 1.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findOpenBay(supabase: any, startDate: Date, endDate: Date): Promise<
  {
    openBay: { id: string; number: number; name: string } | null
    /** How many bays are free across the whole window, not just the one picked. */
    openCount: number
    facilityClosed: boolean
    noBaysConfigured: boolean
  }
> {
  const { data: bays } = await supabase.from("bays").select("id, number, name").eq("active", true).order("number")
  if (!bays || bays.length === 0) {
    return { openBay: null, openCount: 0, facilityClosed: false, noBaysConfigured: true }
  }

  const { data: conflicts } = await supabase
    .from("bookings")
    .select("bay_id")
    .or(holdsBayFilter())
    .lt("starts_at", endDate.toISOString())
    .gt("ends_at", startDate.toISOString())

  const { data: blocked } = await supabase
    .from("blocked_times")
    .select("bay_id")
    .lt("starts_at", endDate.toISOString())
    .gt("ends_at", startDate.toISOString())

  if ((blocked ?? []).some((b: { bay_id: string | null }) => b.bay_id === null)) {
    return { openBay: null, openCount: 0, facilityClosed: true, noBaysConfigured: false }
  }

  const busyBayIds = new Set([
    ...(conflicts ?? []).map((c: { bay_id: string }) => c.bay_id),
    ...(blocked ?? []).map((b: { bay_id: string }) => b.bay_id),
  ])
  const candidates: { id: string; number: number; name: string }[] =
    bays.filter((b: { id: string }) => !busyBayIds.has(b.id))
  const busyBayNumbers = bays
    .filter((b: { id: string }) => busyBayIds.has(b.id))
    .map((b: { number: number }) => b.number)

  // Recent wear per bay, which is what the fairness tiebreak runs on once
  // spacing ties. Counted in booked minutes over a rolling window rather
  // than "bookings started today": a daily count resets every midnight and
  // so can never pull back a standing imbalance, which is how bay 1 reached
  // 30 hours against bay 3's 12.3 by 2026-09-11. Every non-cancelled
  // booking counts, because the projector, launch monitor and sim all spin
  // up whether or not a ball is ever hit.
  const { data: recentBookings } = await supabase
    .from("bookings")
    .select("bay_id, starts_at, ends_at")
    .neq("status", "cancelled")
    .gte("starts_at", wearWindowStart().toISOString())
  const usageByBayId = buildBayUsage(recentBookings ?? [])

  // Same rows, asked a different question: how close is the nearest other
  // booking on each bay to this window. The query has no upper bound, so
  // future bookings either side of the request are already in hand.
  const adjacencyByBayId = buildAdjacencyGaps(recentBookings ?? [], startDate, endDate)

  const openBay = pickBestBay(candidates, busyBayNumbers, usageByBayId, adjacencyByBayId)
  return { openBay, openCount: candidates.length, facilityClosed: false, noBaysConfigured: false }
}

// The caller speaks Eastern wall-clock time ("ten in the morning") and the
// agent hands us a bare YYYY-MM-DD + HH:MM with no zone. `new Date("2026-09-11
// T10:00:00")` with no offset is parsed in the RUNTIME's zone, and Vercel runs
// in UTC - so every phone booking was silently landing 4-5 hours early.
//
// Found live 2026-09-11: a same-day call failed with "Booking start time must
// be in the future" (10am ET became 10:00 UTC = 6am ET, already past). The
// quieter half of the bug was worse - a request far enough ahead wouldn't
// error at all, it would just book the wrong slot, and check_availability was
// answering about that same wrong slot.
//
// Derive the zone's real offset for that calendar date so DST is handled
// (EDT -04:00 vs EST -05:00), then pin it explicitly. Same approach as
// easternDayBoundsUtc in app/(admin)/admin/bookings/page.tsx.
const BOOKING_TIMEZONE = "America/Indiana/Indianapolis"

function parseSlotDate(date: string, startTime: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  // Tolerate "9:00" as well as "09:00" - the schema asks for HH:MM but a model
  // can drop the leading zero, and that shouldn't fail a real caller's booking.
  const timeMatch = startTime?.match(/^(\d{1,2}):(\d{2})$/)
  if (!timeMatch) return null
  const hours = Number(timeMatch[1])
  const minutes = Number(timeMatch[2])
  if (hours > 23 || minutes > 59) return null
  const hhmm = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`

  const noonUtc = new Date(`${date}T12:00:00Z`)
  if (isNaN(noonUtc.getTime())) return null
  const offsetPart = new Intl.DateTimeFormat("en-US", {
    timeZone: BOOKING_TIMEZONE,
    timeZoneName: "shortOffset",
  }).formatToParts(noonUtc).find((p) => p.type === "timeZoneName")?.value ?? "GMT-5"
  const offsetHours = parseInt(offsetPart.replace("GMT", ""), 10) || -5
  const offsetStr = `${offsetHours >= 0 ? "+" : "-"}${String(Math.abs(offsetHours)).padStart(2, "0")}:00`

  const d = new Date(`${date}T${hhmm}:00${offsetStr}`)
  return isNaN(d.getTime()) ? null : d
}

function validDuration(raw: string): number | null {
  const n = parseInt(raw, 10)
  if (!n || n < 60 || n > 240 || n % 30 !== 0) return null
  return n
}

// Same pre-launch gate as actual booking creation (lib/bookings/create.ts),
// reimplemented here (not imported) rather than reusing createBooking's own
// gate, because createBooking() has its own admin bypass for the admin
// dashboard's legitimate manual-booking use case - this is a customer-facing
// phone line, not an internal admin tool, so it must never inherit that
// bypass. Jerrod testing from his own admin-tied number needs to hear
// exactly what a real caller would hear; an admin who genuinely needs to
// book outside the gate has the actual admin dashboard for that. Shared by
// both handleCheckAvailability and handleCreatePhoneBooking so the phone
// experience is consistent end to end - if check_availability says no, a
// caller who somehow talked her into calling create_phone_booking anyway
// gets the same no, never a bypass.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function checkLaunchGateEligible(supabase: any, callerId: string | null, startDate: Date): Promise<string | null> {
  // Mirrors lib/bookings/create.ts's real eligibility check exactly (same
  // launch-gate functions) - this used to be a narrower, hand-rolled check
  // that only covered the Founders Day credit path, so it kept telling
  // real callers "not open" even after the founder early-access window
  // (8/19) and the public advance-booking window (8/23) had already
  // opened. Any caller this now rejects is genuinely not eligible yet.
  let eligible = false
  if (callerId) {
    const eligibleForFoundersCredit =
      isFoundersDaySession(startDate) && await hasFoundersDayCredit(supabase, callerId)
    const eligibleForEarlyAccess =
      isEarlyAccessEligibleSession(startDate) && await isActiveFounder(supabase, callerId)
    eligible = eligibleForFoundersCredit || eligibleForEarlyAccess
  }
  if (!eligible) {
    eligible = isPublicBookingOpen(startDate)
  }
  if (eligible) return null

  const earliestPublic = PUBLIC_EARLIEST_BOOKABLE_START.toLocaleDateString("en-US", {
    month: "long", day: "numeric", timeZone: "America/Indiana/Indianapolis",
  })
  if (startDate.getTime() < FOUNDERS_DAY_START.getTime() || startDate.getTime() >= PUBLIC_EARLIEST_BOOKABLE_START.getTime()) {
    // Requested date is before public opens, or is a legitimate future
    // date but this caller isn't an eligible founder for early access.
    return `I can't book that date yet - we open to the public on ${earliestPublic}. I can check availability for ${earliestPublic} or later, or take your info so our team can follow up.`
  }
  return `That date is reserved for our Founders Day launch window. General public booking opens ${earliestPublic}. Want me to check a date on or after that?`
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function lookupCallerId(supabase: any, callerPhone: string): Promise<string | null> {
  if (!callerPhone || callerPhone === "unknown") return null
  const { data: profile } = await supabase
    .from("profiles")
    .select("id")
    .eq("phone", normalizePhone(callerPhone))
    .single()
  return profile?.id ?? null
}

// A caller asking for more than one bay is asking a different question, and
// until 2026-09-19 the tool could not hear it: it answered "is at least one bay
// open" no matter how many were wanted. Anything unparseable or out of range
// falls back to 1, which is what the overwhelming majority of callers mean.
function requestedBayCount(raw: string | undefined): number {
  const n = parseInt(raw ?? "", 10)
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(n, 4)
}

// The phone line no longer quotes availability or creates bookings. Both were
// taken off the assistant on 2026-09-20: every phone booking ever attempted
// (4 of 4) ended up cancelled, and in one afternoon two callers were lost to
// dead air while the model sat deciding whether to call check_availability -
// one of them 48 seconds of silence while the caller said "Hello? Hello?".
//
// She now collects what the caller wants and texts a link that lands on the
// real tee sheet with the date and duration preselected. Availability comes
// from the booking page, which cannot be wrong, and nothing holds a bay while
// the caller makes up their mind.
//
// handleCheckAvailability and handleCreatePhoneBooking below are deliberately
// left in place but are no longer reachable: neither tool is on the assistant.
async function handleSendBookingLink(args: Record<string, string>, callerPhone: string): Promise<string> {
  if (!callerPhone || callerPhone === "unknown") {
    return "I could not get your number from this call, so I cannot text you. Offer to put them through to someone."
  }

  const params = new URLSearchParams()

  let dateLabel: string | null = null
  const rawDate = args.date?.trim()
  if (rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    const [y, m, d] = rawDate.split("-").map(Number)
    const asked = new Date(y, m - 1, d)
    if (!Number.isNaN(asked.getTime())) {
      params.set("date", rawDate)
      dateLabel = asked.toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
      })
    }
  }

  let durationLabel: string | null = null
  const duration = args.duration_minutes ? validDuration(args.duration_minutes) : null
  if (duration) {
    params.set("duration", String(duration))
    const hours = duration / 60
    durationLabel = hours === 1 ? "1 hour" : hours + " hours"
  }

  const query = params.toString()
  const link = "https://tee365.org/book" + (query ? "?" + query : "")

  try {
    await sendBookingStartLinkSms({
      to: normalizePhone(callerPhone),
      dateLabel,
      durationLabel,
      link,
    })
  } catch (err) {
    console.error("[send_booking_link] failed", { callerPhone, err })
    return "The text did not send. Offer to put them through to someone who can help."
  }

  const forWhat = dateLabel ? " for " + dateLabel : ""
  return "Sent the booking link" + forWhat + ". Tell them it is on its way and they pick their time on the page."
}

// Read-only bay price lookup for the phone agent (2026-12-03, testing on a
// copy of the assistant first). Reads the same pricing_rules table and the
// same site-wide sale switch as checkout (lib/bookings/create.ts), so what she
// quotes is what the booking page charges. Member, veteran and coupon
// discounts are per-account and are NOT included; the result says so.
function hourLabel(h: number): string {
  const hr = h % 12 === 0 ? 12 : h % 12
  return `${hr} ${h < 12 || h === 24 ? "AM" : "PM"}`
}

function dollars(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`
}

async function handleGetBayPrice(args: Record<string, string>): Promise<string> {
  const supabase = await createServiceClient()
  const { data } = await supabase.from("pricing_rules").select("season_type, day_type, time_type, price_per_hour")
  const rules: Record<string, number> = {}
  for (const r of (data ?? []) as { season_type: string; day_type: string; time_type: string; price_per_hour: number | string }[]) {
    rules[`${r.season_type}|${r.day_type}|${r.time_type}`] = Number(r.price_per_hour)
  }
  if (!Object.keys(rules).length) return "Prices are not available right now. Current rates are on the website."
  const tail = " Prices are per bay, per hour, for up to 4 players. Member and veteran discounts come off at checkout."
  const window = `Prime time is ${hourLabel(PREMIUM_START_HOUR)} to ${hourLabel(PREMIUM_END_HOUR)}.`

  // Campaign sale (Admin > Campaigns). Checkout applies it; here we only say it.
  const live = await getLiveSale()
  const bay = live?.sale.bay?.on ? live.sale.bay : undefined
  const who = live ? describeAudience(live.sale) : ""
  const saleFor = (start: Date, minutes: number, rate: number): string => {
    if (!live || !bay) return ""
    const d = bayDiscount(bay, start, minutes, rate)
    if (!d) return ` The ${live.campaign.name} sale does not cover this time.`
    const total = Math.max(0, rate * (minutes / 60) * (1 - d.percent / 100) - d.fixed)
    const each = d.salePricePerHour != null ? `${dollars(d.salePricePerHour)} an hour, ` : ""
    return ` SALE: with the ${live.campaign.name} sale (${describeBay(bay)}${who ? `, ${who}` : ""}) it is ${each}${dollars(Math.round(total * 100) / 100)} for ${minutes / 60} hours. The sale ends ${endsWord(live.campaign.ends_at)}.`
  }

  if (args.date && args.start_time) {
    const start = parseSlotDate(args.date, args.start_time)
    if (!start) return "I need the date as YYYY-MM-DD and the start time as HH:MM in 24-hour time."
    const { pricePerHour, context } = getPricePerHour(rules, start)
    const label = new Intl.DateTimeFormat("en-US", {
      timeZone: BOOKING_TIMEZONE, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
    }).format(start)
    const kind = `${context.dayType === "weekend" ? "weekend" : "weekday"} ${context.timeType === "premium" ? "prime time" : "off-peak"}`
    const mins = validDuration(args.duration_minutes)
    const total = mins ? ` For ${mins / 60} hours that is ${dollars(pricePerHour * (mins / 60))}.` : ""
    return `${label} is ${kind}: ${dollars(pricePerHour)} an hour regular price.${total}${saleFor(start, mins ?? 60, pricePerHour)}${tail}`
  }

  // The prompt only carries today's date, not the clock, so callers saying
  // "right now" got "depends if it's before or after 4" (test 2026-12-03).
  // Always state the price for a session starting now.
  const now = new Date()
  const nowPrice = getPricePerHour(rules, now)
  const nowLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: BOOKING_TIMEZONE, weekday: "long", hour: "numeric", minute: "2-digit",
  }).format(now)
  const nowKind = `${nowPrice.context.dayType === "weekend" ? "weekend" : "weekday"} ${nowPrice.context.timeType === "premium" ? "prime time" : "off-peak"}`
  const nowLine = ` It is ${nowLabel} now, so a session starting now is ${nowKind}: ${dollars(nowPrice.pricePerHour)} an hour.`
  const saleLine = live && bay
    ? ` SALE running now: ${live.campaign.name}, ${describeBay(bay)}${who ? ` (${who})` : ""}, ends ${endsWord(live.campaign.ends_at)}. For an exact sale price, call this tool with the day and time.`
    : ""

  const season = getSeasonType(now)
  const r = (d: string, t: string) => dollars(rules[`${season}|${d}|${t}`] ?? 0)
  return `Current ${season === "on" ? "winter" : "summer"} regular rates: weekdays ${r("weekday", "non_premium")} an hour off-peak and ${r("weekday", "premium")} prime time; ` +
    `weekends ${r("weekend", "non_premium")} off-peak and ${r("weekend", "premium")} prime time. ${window}${nowLine}${saleLine}${tail}`
}

async function handleCheckAvailability(args: Record<string, string>, callerPhone: string): Promise<string> {
  const startDate = parseSlotDate(args.date, args.start_time)
  const duration = validDuration(args.duration_minutes)
  const wantedBays = requestedBayCount(args.bay_count)
  if (!startDate || !duration) {
    return "I need a valid date, start time, and a duration between 1 and 4 hours in 30-minute increments."
  }
  // A start more than 10 minutes in the past is gone; say so instead of
  // reporting the bay as "open" (found testing 2026-12-03: "today at 8 AM"
  // asked in the afternoon).
  if (startDate.getTime() < Date.now() - 10 * 60000) {
    return "That time has already passed. Would you like a later time today, or a different day?"
  }
  const endDate = new Date(startDate.getTime() + duration * 60000)

  const supabase = await createServiceClient()
  const callerId = await lookupCallerId(supabase, callerPhone)

  const gateMessage = await checkLaunchGateEligible(supabase, callerId, startDate)
  if (gateMessage) return gateMessage

  const { openBay, openCount, facilityClosed, noBaysConfigured } = await findOpenBay(supabase, startDate, endDate)
  if (noBaysConfigured) {
    return "I'm not able to check availability right now. Let me transfer you to someone who can help."
  }
  if (facilityClosed) {
    return "We're closed facility-wide during that window. Would you like to try a different time?"
  }
  if (!openBay || openCount === 0) {
    return "Nothing is open at that time. Would you like to try a different time?"
  }

  // Asked for more than exist. Naming the shortfall is answering the question
  // they asked, not volunteering inventory - a caller who only ever asked about
  // one bay still gets the vague line below, per Jerrod's "we don't do that".
  if (wantedBays > openCount) {
    if (openCount === 1) {
      return `I can only do one bay at that time, not ${wantedBays}. Would you like the one bay, or shall I look for a time with ${wantedBays} open?`
    }
    return `I can only do ${openCount} bays at that time, not ${wantedBays}. Would you like those ${openCount}, or shall I look for a time with ${wantedBays} open?`
  }

  // Deliberately does not name which bay or offer a choice - Jerrod: "we don't
  // do that." Bay assignment is automatic.
  if (wantedBays > 1) {
    return `Yes, we have ${wantedBays} bays open at that time.`
  }
  return "Yes, we have a bay open at that time."
}

async function handleCreatePhoneBooking(args: Record<string, string>, callerPhone: string): Promise<string> {
  const firstName = args.first_name?.trim()
  const lastName = args.last_name?.trim()
  const email = args.email?.trim()
  const startDate = parseSlotDate(args.date, args.start_time)
  const duration = validDuration(args.duration_minutes)

  if (!firstName || !lastName || !email || !startDate || !duration) {
    return "I'm missing some details - I need your first and last name, an email, and the date, time, and duration."
  }
  if (!callerPhone || callerPhone === "unknown") {
    return "I wasn't able to get your phone number to text you a booking link. Let me transfer you to someone who can help."
  }

  const supabase = await createServiceClient()
  const normalizedPhone = normalizePhone(callerPhone)

  // Reuse an existing account (so a real member gets their real discount)
  // rather than always creating a new one.
  let userId: string
  const { data: existingProfile } = await supabase
    .from("profiles")
    .select("id")
    .eq("phone", normalizedPhone)
    .single()

  // Same launch-gate check as handleCheckAvailability, run again here (not
  // just trusted from an earlier check_availability call) so a caller can
  // never talk her past the gate by skipping straight to booking - and
  // deliberately does NOT call createBooking() to find this out, since
  // createBooking() has its own admin bypass for the dashboard's legitimate
  // use case that this phone line must never inherit. Checked before
  // creating an account too, so a rejected caller doesn't get a real
  // account made for nothing.
  const gateMessage = await checkLaunchGateEligible(supabase, existingProfile?.id ?? null, startDate)
  if (gateMessage) return gateMessage

  if (existingProfile) {
    userId = existingProfile.id
  } else {
    const { data: created, error: createErr } = await supabase.auth.admin.createUser({
      email,
      phone: normalizedPhone,
      email_confirm: true,
      user_metadata: { first_name: firstName, last_name: lastName },
    })
    if (createErr || !created?.user) {
      console.error("[create_phone_booking] account creation failed", createErr)
      await logEvent(supabase, "phone-booking-account-FAILED", `caller=${normalizedPhone} err=${String(createErr).slice(0, 200)}`)
      return "I wasn't able to set up your account right now. I'll have our team call you back to finish this."
    }
    userId = created.user.id
    // sms_consent is set true here on the strength of real-time verbal
    // consent on this call - the caller is actively asking to be texted a
    // booking link, same bar the rest of the SMS system uses.
    await supabase.from("profiles").update({
      phone: normalizedPhone,
      first_name: firstName,
      last_name: lastName,
      sms_consent: true,
    }).eq("id", userId)
  }

  const endDate = new Date(startDate.getTime() + duration * 60000)
  const { openBay: bay } = await findOpenBay(supabase, startDate, endDate)
  if (!bay) {
    // Caller passed check_availability earlier but the slot got taken (or
    // this is the first real check) before create_phone_booking ran -
    // same "nothing open" framing as check_availability, no bay talk.
    return "Sorry, nothing's open at that time anymore. Want to try a different time?"
  }

  const result = await createBooking({
    serviceClient: supabase,
    userId,
    bayId: bay.id,
    startsAt: startDate.toISOString(),
    durationMinutes: duration,
    source: "phone",
    // Matches the website's own default (hour credits auto-applied unless
    // the customer opts out) - without this, a founder's free Founders Day
    // hours wouldn't actually reduce what they're charged.
    applyHourCredits: true,
  })

  if (!result.ok) {
    if (result.status === 403) {
      if (result.error === "Bookings not yet available") {
        const earliestPublic = PUBLIC_EARLIEST_BOOKABLE_START.toLocaleDateString("en-US", {
          month: "long", day: "numeric", timeZone: "America/Indiana/Indianapolis",
        })
        return `I can't finalize that date yet - we open to the public on ${earliestPublic}. I've got your information and can have our team follow up, or try a date on or after ${earliestPublic}.`
      }
      // "Bookings can only be made up to N days in advance" - a different
      // rejection reason than the launch gate above, needs its own message.
      return `${result.error}. Want to try a closer date, or should I have our team follow up with you?`
    }
    console.error("[create_phone_booking] createBooking failed", result)
    await logEvent(supabase, "phone-booking-create-FAILED", `caller=${normalizedPhone} bay=${bay.name} status=${result.status} err=${result.error}`)
    return "Something went wrong setting up that reservation. I'll have our team follow up with you directly."
  }

  const link = `https://tee365.org/book/complete/${result.bookingId}`
  try {
    await sendBookingLinkSms({ to: normalizedPhone, firstName, bayName: bay.name, startsAt: startDate, link })
  } catch (e) {
    console.error("[create_phone_booking] sms failed", e)
  }

  const notifyEnabled = await getAdminSetting(supabase, "notify_new_bookings")
  await Promise.allSettled([
    notifyEnabled
      ? notifyOwner(`Tee365 phone booking: ${firstName} ${lastName} (${normalizedPhone}) booked ${bay.name} on ${startDate.toLocaleString("en-US", { timeZone: "America/Indiana/Indianapolis" })}, ${formatDuration(duration)}. Payment link texted, awaiting completion.`)
      : Promise.resolve(),
    logEvent(supabase, "phone-booking-created", `booking=${result.bookingId} caller=${normalizedPhone} bay=${bay.name}`),
  ])

  // Doesn't name the bay to the caller (Jerrod: "we don't do that") - the
  // texted link itself and its SMS both correctly show the real bay, this
  // is just what she says out loud.
  return "I've texted you a link to finish your reservation. It'll hold for 15 minutes - just tap the link and complete payment to confirm."
}

async function lookupCallerName(phone: string): Promise<string | null> {
  if (!phone || phone === "unknown") return null
  const supabase = await createServiceClient()
  const { data } = await supabase
    .from("profiles")
    .select("first_name, last_name")
    .eq("phone", normalizePhone(phone))
    .single()
  if (!data) return null
  return [data.first_name, data.last_name].filter(Boolean).join(" ") || null
}

// The end-of-call-report webhook's call object omits startedAt/endedAt in
// practice (despite Vapi's own docs listing them), so duration always came
// through as unknown. Vapi's REST API returns them reliably, so fall back
// to a direct fetch when the webhook didn't include them.
async function fetchVapiCallTimes(callId: string): Promise<{ startedAt?: string; endedAt?: string }> {
  const apiKey = process.env.VAPI_API_KEY
  if (!apiKey) return {}
  try {
    const res = await fetch(`https://api.vapi.ai/call/${callId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    if (!res.ok) return {}
    const data = await res.json()
    return { startedAt: data.startedAt, endedAt: data.endedAt }
  } catch {
    return {}
  }
}

async function resolveCallTimes(
  msg: Record<string, unknown>
): Promise<{ startedAt?: string; endedAt?: string; durationSeconds: number | null }> {
  const call = msg.call as Record<string, unknown> | undefined
  // The report also carries the times at its top level, where call.startedAt is often missing.
  let startedAt = (call?.startedAt ?? msg.startedAt) as string | undefined
  let endedAt = (call?.endedAt ?? msg.endedAt) as string | undefined

  if ((!startedAt || !endedAt) && call?.id) {
    const fetched = await fetchVapiCallTimes(call.id as string)
    startedAt = startedAt ?? fetched.startedAt
    endedAt = endedAt ?? fetched.endedAt
  }
  // Last resort, so the call still sorts and shows a time on /admin/phone.
  startedAt = startedAt ?? (call?.createdAt as string | undefined)

  const durationSeconds = startedAt && endedAt
    ? Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 1000)
    : null

  if (durationSeconds === null) {
    console.warn("[voice/webhook] duration unavailable", { callId: call?.id, startedAt, endedAt })
  }

  return { startedAt, endedAt, durationSeconds }
}

async function persistCallLog(
  msg: Record<string, unknown>,
  times: { startedAt?: string; endedAt?: string; durationSeconds: number | null }
): Promise<void> {
  try {
    const supabase = await createServiceClient()
    const call = msg.call as Record<string, unknown> | undefined
    const artifact = msg.artifact as Record<string, unknown> | undefined
    const callerPhone = (call?.customer as Record<string, unknown> | undefined)?.number as string ?? "unknown"
    const callerName = await lookupCallerName(callerPhone)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from("call_logs").insert({
      vapi_call_id: call?.id as string ?? null,
      caller_phone: callerPhone !== "unknown" ? normalizePhone(callerPhone) : null,
      caller_name: callerName,
      started_at: times.startedAt ?? null,
      ended_at: times.endedAt ?? null,
      duration_seconds: times.durationSeconds,
      ended_reason: msg.endedReason as string ?? null,
      summary: msg.summary as string ?? null,
      transcript: artifact?.transcript as string ?? null,
      recording_url: artifact?.recordingUrl as string ?? null,
    })

    if (error) {
      console.error("[voice/webhook] call_logs insert error", { callId: call?.id, error })
    }
  } catch (err) {
    console.error("[voice/webhook] failed to persist call log", err)
  }
}

// Vapi's raw recordingUrl requires an authenticated request as of July 2026
// and can't be opened directly from a Telegram notification. Point the
// recap at our own proxy instead, authenticated with a shared secret since
// there's no logged-in admin session when this link gets clicked from Telegram.
function buildRecordingLink(callId?: string): string | null {
  if (!callId) return null
  const secret = process.env.VAPI_RECORDING_LINK_SECRET
  if (!secret) return null
  return `https://tee365.org/api/admin/vapi-recording/${callId}?token=${secret}`
}

async function forwardToN8n(payload: unknown): Promise<void> {
  const url = process.env.N8N_VOICE_WEBHOOK_URL
  if (!url) return
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
  } catch {
    // non-blocking
  }
}

// Vapi sends this header on every server message when a Server Secret is set
// on the assistant/org (Vapi dashboard -> Server URL Secret). Verified with a
// length-safe constant-time compare so the check itself can't leak the secret.
function vapiRequestIsAuthentic(request: NextRequest): boolean {
  const expected = process.env.VAPI_WEBHOOK_SECRET
  // Fail CLOSED when unset. This route can look up customers by phone number,
  // create accounts and bookings, and send SMS, so an unset secret must not
  // silently mean "allow everyone" - that was the state until 2026-09-11,
  // when the env var existed in Vercel but nothing in the code ever read it.
  if (!expected) return false
  const provided = request.headers.get("x-vapi-secret") ?? request.headers.get("x-vapi-signature") ?? ""
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

// Two very different events cause a rejection here, and they are tracked
// separately so one cannot mask the other.
//
// A request carrying NO secret header is an internet scanner hitting a
// predictable path. /api/voice/webhook gets found by the same crawlers that
// try /wp-login.php. Worth a log line, never worth waking Jerrod.
//
// A request carrying a header that does not MATCH is the one that matters,
// because that is exactly what Vapi looks like when its Server URL Secret has
// drifted from VAPI_WEBHOOK_SECRET, which means the phone agent is down.
//
// Both shared a single alert-once flag until 2026-09-13, which had it
// backwards twice over: a scanner sent the "your agent may be down" SMS at
// 2am, and having sent it, that same flag would then silently swallow the
// alert for a genuine outage on the same warm instance.
let mismatchAlerted = false
let probeLogged = false

const BAY_WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4,
  five: 5, six: 6, seven: 7, eight: 8,
}

function parseBayNumber(raw: string | undefined): number | null {
  if (!raw) return null
  const digits = raw.match(/\d+/)?.[0]
  if (digits) return Number(digits)
  const word = raw.toLowerCase().match(/\b(one|two|three|four|five|six|seven|eight)\b/)?.[1]
  return word ? BAY_WORD_NUMBERS[word] : null
}

// Damage, injuries and conduct reported over the phone. Distinct from
// report_issue, which is for "the projector is flickering" and only pings the
// owner. This one writes a durable record, because the time the caller gives us
// is the only thing that makes the camera footage findable later.
async function handleLogIncident(args: Record<string, string>, callerPhone: string): Promise<string> {
  const description = args.description?.trim()
  if (!description) {
    return "I did not catch what happened. Could you describe it again?"
  }

  const supabase = await createServiceClient()

  // "Bay 3", "bay three", "3" and "three" all arrive here. A caller saying the
  // word rather than the digit is common on the phone, and losing the bay costs
  // the shot lookup, the booking match, and the camera to point at.
  let bayId: string | null = null
  let bayNumber: number | null = null
  const parsedBay = parseBayNumber(args.bay)
  if (parsedBay !== null) {
    const { data: bay } = await supabase
      .from("bays")
      .select("id, number")
      .eq("number", parsedBay)
      .maybeSingle()
    bayId = bay?.id ?? null
    bayNumber = bay?.number ?? null
  }

  // The loaner clubs are not tagged yet, so we ask what club and which set
  // instead of a label that does not exist. "A seven iron from the mens right
  // handed set" is enough to walk out and find it.
  const reportedClub = args.club?.trim() || null
  const reportedSet = args.club_set?.trim() || null

  // Best-effort link if the inventory happens to describe the same thing.
  let equipmentId: string | null = null
  if (reportedClub && reportedSet) {
    const { data: match } = await supabase
      .from("equipment")
      .select("id")
      .ilike("club_type", reportedClub)
      .ilike("set_name", reportedSet)
      .eq("status", "in_service")
      .limit(2)
    if (match && match.length === 1) equipmentId = match[0].id
  }

  const occurredAt = parseReportedTime(args.occurred_at)
  const occurredText = args.occurred_at_text?.trim() || args.occurred_at?.trim() || null

  const timeConfidence = occurredAt
    ? (args.time_confidence === "exact" ? "exact" : "approximate")
    : "unknown"

  const booking = await findBookingAt(supabase, bayId, occurredAt?.toISOString() ?? null)

  let userId: string | null = null
  if (callerPhone && callerPhone !== "unknown") {
    const { data: profile } = await supabase
      .from("profiles")
      .select("id")
      .eq("phone", normalizePhone(callerPhone))
      .maybeSingle()
    userId = profile?.id ?? null
  }

  const category = ["equipment_damage", "facility_damage", "injury", "conduct", "other"].includes(args.category)
    ? args.category
    : "equipment_damage"
  const severity = category === "injury" ? "major" : "minor"

  const { data: inserted, error } = await supabase
    .from("incidents")
    .insert({
      occurred_at: occurredAt?.toISOString() ?? null,
      occurred_at_text: occurredText,
      time_confidence: timeConfidence,
      reported_via: "phone_agent",
      reporter_name: args.reporter_name?.trim() || null,
      reporter_phone: callerPhone !== "unknown" ? callerPhone : null,
      category,
      severity,
      description,
      bay_id: bayId,
      booking_id: booking?.id ?? null,
      user_id: userId,
      equipment_id: equipmentId,
      reported_club: reportedClub,
      reported_set: reportedSet,
    })
    .select("id")
    .single()

  if (error) {
    console.error("[log_incident] insert failed", error)
    await notifyOwner(
      ["Tee365 INCIDENT (failed to save, phone):", `From: ${callerPhone}`, description].join("\n")
    )
    return "Thank you for letting us know. I have flagged it for Jerrod directly."
  }

  await notifyOwner(
    [
      severity === "major" ? "Tee365 INCIDENT (major):" : "Tee365 incident logged:",
      bayNumber ? `Bay: ${bayNumber}` : null,
      reportedClub || reportedSet
        ? `Club: ${[reportedClub, reportedSet].filter(Boolean).join(", ")}`
        : null,
      occurredAt ? `When: ${formatFacilityTime(occurredAt)} (${timeConfidence})` : "When: not given",
      `From: ${callerPhone}`,
      description,
      `https://tee365.org/admin/incidents/${inserted.id}`,
    ].filter(Boolean).join("\n")
  )

  if (!occurredAt) {
    return "Thank you, I have logged that and passed it to our team. One more thing if you remember, roughly what time did it happen? It helps us pull the right camera footage."
  }

  return "Thank you for reporting that, I have logged it with the time and passed it to our team. We would much rather know, so we appreciate you calling."
}

export async function POST(request: NextRequest) {
  if (!vapiRequestIsAuthentic(request)) {
    // Same two header names vapiRequestIsAuthentic accepts, so "did they even
    // try to authenticate" is judged on the same basis the check itself uses.
    const hasHeader = Boolean(
      request.headers.get("x-vapi-secret") ?? request.headers.get("x-vapi-signature")
    )
    try {
      const sc = await createServiceClient()
      if (hasHeader) {
        if (!mismatchAlerted) {
          mismatchAlerted = true
          await logFailure(sc, "voice-webhook-SECRET-MISMATCH",
            `secret_configured=${Boolean(process.env.VAPI_WEBHOOK_SECRET)} has_header=true`,
            "ALERT Phone agent is probably DOWN. /api/voice/webhook got a request carrying the WRONG secret, " +
            "which is what Vapi looks like when its Server URL Secret no longer matches VAPI_WEBHOOK_SECRET in Vercel. " +
            "Call (574) 444-9365 to confirm, then re-set the secret in Vapi.")
        }
      } else if (!probeLogged) {
        probeLogged = true
        await logEvent(sc, "voice-webhook-probe-rejected",
          "request arrived with no vapi secret header, treated as an internet scanner, no alert sent")
      }
    } catch { /* best-effort */ }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await request.json()
  const msg = body?.message

  if (!msg) {
    return NextResponse.json({ ok: true })
  }

  if (msg.type === "tool-calls") {
    const results: { toolCallId: string; result: string }[] = []
    const callerPhone: string = msg.call?.customer?.number ?? "unknown"

    for (const toolCall of msg.toolCallList ?? []) {
      const name: string = toolCall.function?.name
      const args = parseArgs(toolCall.function?.arguments)
      let result = "Tool not found"

      if (name === "lookup_membership") {
        result = await handleLookupMembership(args.phone || callerPhone)
      } else if (name === "lookup_upcoming_booking") {
        result = await handleLookupUpcomingBooking(args.phone || callerPhone)
      } else if (name === "send_info_sms") {
        result = await handleSendInfoSms(callerPhone)
      } else if (name === "report_issue") {
        result = await handleReportIssue(args, callerPhone)
      } else if (name === "log_incident") {
        result = await handleLogIncident(args, callerPhone)
      } else if (name === "capture_event_lead") {
        result = await handleCaptureEventLead(args, callerPhone)
      } else if (name === "transfer_to_human") {
        result = await handleTransferToHuman(args, callerPhone, msg.call)
      } else if (name === "send_booking_link") {
        result = await handleSendBookingLink(args, callerPhone)
      } else if (name === "get_bay_price") {
        result = await handleGetBayPrice(args)
      } else if (name === "check_availability") {
        result = await handleCheckAvailability(args, callerPhone)
      } else if (name === "create_phone_booking") {
        result = await handleCreatePhoneBooking(args, callerPhone)
      }

      results.push({ toolCallId: toolCall.id, result })
    }

    return NextResponse.json({ results })
  }

  if (msg.type === "end-of-call-report") {
    const callerPhone = msg.call?.customer?.number ?? "unknown"
    const times = await resolveCallTimes(msg)
    await persistCallLog(msg, times)
    await forwardToN8n({
      type: "vapi-call-ended",
      callId: msg.call?.id,
      caller: callerPhone,
      callerName: await lookupCallerName(callerPhone),
      durationSeconds: times.durationSeconds,
      summary: msg.summary ?? null,
      transcript: msg.artifact?.transcript ?? null,
      recordingUrl: buildRecordingLink(msg.call?.id),
      endedReason: msg.endedReason ?? null,
    })
  }

  return NextResponse.json({ ok: true })
}
