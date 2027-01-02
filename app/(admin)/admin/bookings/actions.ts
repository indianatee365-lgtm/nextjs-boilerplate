"use server"

import { messReminderFor } from "@/lib/bookings/mess-reminder"
import { revalidatePath } from "next/cache"
import { logEvent } from "@/lib/observability/notify"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { sendBookingConfirmation, sendBookingCancellationSms, sendBookingRescheduledSms, sendAdminBookingSms, sendBookingLinkSms, normalizePhone } from "@/lib/telnyx/sms"
import { easternWallToUtc } from "@/lib/events"
import { withSenderId } from "@/lib/telnyx/sender-id"
import { sendBookingConfirmationEmail, sendBookingCancellationEmail, sendBookingRescheduledEmail } from "@/lib/resend/email"
import Stripe from "stripe"
import { restoreHourCredits } from "@/lib/hour-credits"
import { createBooking } from "@/lib/bookings/create"
import { holdsBayFilter } from "@/lib/bookings/pending-hold"
import { bayLabel, cancelBookingGroup, getBookingGroup, groupChargeIds, refundAcrossCharges } from "@/lib/bookings/group"
import { cancelOneBayOfGroup, moveGroupByAdmin } from "@/lib/bookings/group-changes"
import { revokeBookingAccess, reissueBookingAccessForNewWindow, extendBookingAccessToCurrentEnd } from "@/lib/access-control/booking-access"

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
  })
}


export async function confirmBookingManually(bookingId: string) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const { data: booking } = await serviceClient
    .from("bookings")
    .select(`id, user_id, starts_at, ends_at, status, subtotal, tax, total, coupon_discount, membership_discount, gift_card_applied, bays(name), profiles!user_id(first_name, phone, sms_consent)`)
    .eq("id", bookingId)
    .single()

  const b = booking as {
    id: string; user_id: string; starts_at: string; ends_at: string; status: string
    subtotal: number; tax: number; total: number
    coupon_discount: number; membership_discount: number; gift_card_applied: number
    bays: { name: string } | null
    profiles: { first_name: string; phone: string | null; sms_consent: boolean } | null
  } | null
  if (!b) throw new Error("Booking not found")
  if (b.status === "confirmed") return

  await serviceClient
    .from("bookings")
    .update({
      status: "confirmed",
      paid_at: new Date().toISOString(),
    })
    .eq("id", bookingId)

  // The second bay of a two-bay booking rides on this one.
  await serviceClient
    .from("bookings")
    .update({ status: "confirmed", paid_at: new Date().toISOString() })
    .eq("parent_booking_id", bookingId)
    .eq("status", "pending")

  if (b.profiles?.phone && b.profiles.sms_consent && b.bays) {
    try {
      await sendBookingConfirmation({ messReminder: await messReminderFor(serviceClient, bookingId),
        to: b.profiles.phone,
        firstName: b.profiles.first_name,
        bayName: b.bays.name,
        startsAt: new Date(b.starts_at),
        endsAt: new Date(b.ends_at),
      })
    } catch (smsError) {
      console.error("SMS send failed", smsError)
    }
  }

  const { data: { user: authUser } } = await serviceClient.auth.admin.getUserById(b.user_id)
  if (authUser?.email && b.bays && b.profiles) {
    try {
      await sendBookingConfirmationEmail({ messReminder: await messReminderFor(serviceClient, bookingId),
        to: authUser.email,
        firstName: b.profiles.first_name,
        bayName: b.bays.name,
        startsAt: new Date(b.starts_at),
        endsAt: new Date(b.ends_at),
        subtotal: Number(b.subtotal ?? 0),
        membershipDiscount: Number(b.membership_discount ?? 0),
        couponDiscount: Number(b.coupon_discount ?? 0),
        tax: Number(b.tax ?? 0),
        giftCardApplied: Number(b.gift_card_applied ?? 0),
        total: Number(b.total ?? 0),
      })
    } catch (emailError) {
      console.error("Confirmation email failed", emailError)
    }
  }
}


// Booking someone who will not, or cannot, self-serve: the caller who does not
// text and will not use a website, and the walk-in at the door. Until this
// existed those people were simply turned away, because /admin could view,
// confirm and cancel bookings but had no way to create one.
//
// Two ways out (2026-12-01, Jerrod; Tee365 never takes payment in person):
//   "link": a normal 15-minute hold, and the customer is texted the same
//           /book/complete/<id> pay page the phone agent uses (card + waiver,
//           then it confirms). Pack hours are applied first, like phone.
//   "comp": confirmed at $0 right away, no link, noted as comped.
// Before this it confirmed every booking unpaid but stamped paid_at, and read
// the time as UTC on the server (7:00 PM was saved as 2:00 PM Eastern).
export async function createManualBooking(input: {
  firstName: string
  lastName: string
  phone: string
  email?: string
  date: string
  startTime: string
  durationMinutes: number
  bayId?: string | null
  mode: "link" | "comp"
}): Promise<{ ok: boolean; error?: string; bookingId?: string; bayName?: string; link?: string; texted?: boolean; coveredByPack?: boolean }> {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: "Not signed in." }
  const { data: actingProfile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((actingProfile as { role: string } | null)?.role !== "admin") {
    return { ok: false, error: "Admins only." }
  }

  const firstName = input.firstName.trim()
  const lastName = input.lastName.trim()
  if (!firstName || !lastName) return { ok: false, error: "First and last name are required." }

  const digits = input.phone.replace(/\D/g, "")
  const phone =
    digits.length === 10 ? "+1" + digits
      : digits.length === 11 && digits.startsWith("1") ? "+" + digits
        : ""
  if (!phone) return { ok: false, error: "Enter a 10-digit US phone number." }

  const duration = Number(input.durationMinutes)
  if (!duration || duration < 60 || duration > 240 || duration % 30 !== 0) {
    return { ok: false, error: "Duration must be 60 to 240 minutes, in 30-minute steps." }
  }

  // The form's date and time are Eastern wall-clock; the server runs in UTC.
  const [hh, mm] = input.startTime.split(":").map(Number)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(hh) || Number.isNaN(mm)) {
    return { ok: false, error: "That date or time did not parse." }
  }
  const startsAt = easternWallToUtc(input.date, hh * 60 + mm)
  if (Number.isNaN(startsAt.getTime())) return { ok: false, error: "That date or time did not parse." }
  if (startsAt.getTime() < Date.now() - 5 * 60000) return { ok: false, error: "That start time has already passed." }
  const endsAt = new Date(startsAt.getTime() + duration * 60000)

  // Reuse the customer's existing account when there is one, so a member keeps
  // their pricing and their history stays in one place instead of fragmenting
  // across a second account made by staff.
  const { data: existing } = await serviceClient
    .from("profiles").select("id").eq("phone", phone).maybeSingle()

  let userId: string
  if (existing) {
    userId = (existing as { id: string }).id
  } else {
    const email = input.email?.trim()
    const { data: created, error: createErr } = await serviceClient.auth.admin.createUser({
      ...(email ? { email, email_confirm: true } : {}),
      phone,
      phone_confirm: true,
      user_metadata: { first_name: firstName, last_name: lastName },
    })
    if (createErr || !created?.user) {
      return { ok: false, error: "Could not create the customer account: " + (createErr?.message ?? "unknown error") }
    }
    userId = created.user.id
    // A payment link goes out by text, so like the phone agent this records
    // their spoken OK to texts (it is how the door code reaches them too).
    // A comp records nothing.
    await serviceClient.from("profiles").update({
      phone,
      first_name: firstName,
      last_name: lastName,
      ...(input.mode === "link" ? { sms_consent: true } : {}),
    }).eq("id", userId)
  }

  // Bay choice: the explicit one if given, otherwise the lowest-numbered bay
  // that is genuinely free. Respects pending holds AND blocked_times, so this
  // can never be booked over maintenance downtime.
  const { data: bayRows } = await serviceClient
    .from("bays").select("id, name, number").eq("active", true).order("number")
  const allBays = (bayRows ?? []) as { id: string; name: string; number: number }[]

  const { data: clashing } = await serviceClient
    .from("bookings")
    .select("bay_id")
    .lt("starts_at", endsAt.toISOString())
    .gt("ends_at", startsAt.toISOString())
    .or(holdsBayFilter())
  const taken = new Set((clashing ?? []).map((b) => (b as { bay_id: string }).bay_id))

  const { data: blocks } = await serviceClient
    .from("blocked_times")
    .select("bay_id")
    .lt("starts_at", endsAt.toISOString())
    .gt("ends_at", startsAt.toISOString())
  for (const b of (blocks ?? []) as { bay_id: string | null }[]) {
    if (b.bay_id === null) return { ok: false, error: "Every bay is blocked at that time." }
    taken.add(b.bay_id)
  }

  let bayId = input.bayId || null
  let bayName = ""
  if (bayId) {
    if (taken.has(bayId)) return { ok: false, error: "That bay is not free at that time." }
    bayName = allBays.find((b) => b.id === bayId)?.name ?? ""
  } else {
    const free = allBays.find((b) => !taken.has(b.id))
    if (!free) return { ok: false, error: "Nothing is open at that time." }
    bayId = free.id
    bayName = free.name
  }

  const result = await createBooking({
    serviceClient,
    userId,
    bayId,
    startsAt: startsAt.toISOString(),
    durationMinutes: duration,
    source: "admin",
    // Pack hours count for a paid booking (same as the phone agent); a comp
    // must not burn them.
    applyHourCredits: input.mode === "link",
  })

  if (!result.ok) {
    // Surfaced verbatim rather than softened. createBooking reads isAdmin off
    // the person being booked, not the person doing the booking, so a customer
    // still gets their own advance-booking cap (7 days for a non-member). If
    // that is what rejected this, the admin needs to see it, not guess.
    return { ok: false, error: result.error ?? "The booking was rejected." }
  }

  // Pack hours covered all of it: createBooking already confirmed it.
  if (result.amountDue === 0) {
    await logEvent(serviceClient, "admin-booking-created", `booking=${result.bookingId} mode=${input.mode} covered=pack by=${user.id}`)
    return { ok: true, bookingId: result.bookingId, bayName, coveredByPack: true }
  }

  if (input.mode === "comp") {
    const { data: row } = await serviceClient.from("bookings").select("stripe_payment_intent_id").eq("id", result.bookingId).single()
    const pi = (row as { stripe_payment_intent_id: string | null } | null)?.stripe_payment_intent_id
    if (pi) await getStripe().paymentIntents.cancel(pi).catch(() => {})
    await serviceClient.from("bookings").update({
      subtotal: 0, tax: 0, total: 0, stripe_payment_intent_id: null,
      notes: "Comped by admin, no charge",
    }).eq("id", result.bookingId)
    await confirmBookingManually(result.bookingId)
    await logEvent(serviceClient, "admin-booking-created", `booking=${result.bookingId} mode=comp by=${user.id}`)
    return { ok: true, bookingId: result.bookingId, bayName }
  }

  // Payment link: the booking stays a normal 15-minute hold until they pay.
  const link = `https://tee365.org/book/complete/${result.bookingId}`
  let texted = false
  try {
    await sendBookingLinkSms({ to: phone, firstName, bayName, startsAt, link })
    texted = true
  } catch (e) {
    await logEvent(serviceClient, "admin-booking-link-sms-FAILED", `booking=${result.bookingId} err=${String(e).slice(0, 200)}`)
  }
  await logEvent(serviceClient, "admin-booking-created", `booking=${result.bookingId} mode=link texted=${texted} by=${user.id}`)
  return { ok: true, bookingId: result.bookingId, bayName, link, texted }
}

export async function cancelBooking(bookingId: string, { onlyThisBay = false }: { onlyThisBay?: boolean } = {}) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const { data: booking } = await serviceClient
    .from("bookings")
    .select(`
      id, status, total, starts_at, ends_at, user_id, stripe_payment_intent_id, stripe_charge_id,
      bays(name), profiles!user_id(first_name, phone, sms_consent)
    `)
    .eq("id", bookingId)
    .single()

  const b = booking as {
    id: string; status: string; total: number; starts_at: string; ends_at: string; user_id: string
    stripe_payment_intent_id: string | null; stripe_charge_id: string | null
    bays: { name: string } | null
    profiles: { first_name: string; phone: string | null; sms_consent: boolean } | null
  } | null
  if (!b) throw new Error("Booking not found")
  if (b.status === "cancelled") return

  // A bay that belongs to a private event is changed from /admin/events, so
  // the event, its payments and its door code stay in step.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: evLink } = await (serviceClient as any).from("bookings").select("event_id").eq("id", bookingId).single()
  const isEventBay = Boolean((evLink as { event_id: string | null } | null)?.event_id)
  if (isEventBay) throw new Error("This bay is part of a private event. Cancel it from Events, where you can choose what to refund.")

  // Either bay of a two-bay booking: both cancel together with one refund of
  // the payment that covered them. Admin cancels always refund, as below.
  const group = await getBookingGroup(serviceClient, bookingId)
  if (group.length > 1) {
    // One bay only: refund that bay's share, the other stays booked.
    if (onlyThisBay && await cancelOneBayOfGroup(serviceClient, group, bookingId, { actorId: user.id, refundEligible: true })) {
      return
    }
    await cancelBookingGroup(serviceClient, group, { actorId: user.id, refundEligible: true })
    return
  }

  // A moved booking carries its original payment plus reschedule fee
  // payment(s) in extra_charge_ids (2026-11-24). A refund covers all of them.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: extraRow } = await (serviceClient as any)
    .from("bookings").select("extra_charge_ids").eq("id", bookingId).single()
  const chargeIds = groupChargeIds({
    stripe_charge_id: b.stripe_charge_id,
    extra_charge_ids: (extraRow as { extra_charge_ids: string[] | null } | null)?.extra_charge_ids ?? [],
  })

  if (b.status === "pending" && b.stripe_payment_intent_id) {
    // Cancel the PaymentIntent so the customer can't complete payment after cancellation
    try {
      await getStripe().paymentIntents.cancel(b.stripe_payment_intent_id)
    } catch {
      // Already cancelled or captured, ignore
    }
  } else if (chargeIds.length > 0 && Number(b.total) > 0) {
    // Issue Stripe refund for confirmed paid bookings: whatever is still
    // unrefunded on each payment, so a retry never refunds twice.
    await refundAcrossCharges(chargeIds, Number.MAX_SAFE_INTEGER)
  }

  // Only a paid, charged booking actually gets money back - a pending
  // booking's total was never captured, so telling that customer "refunded"
  // would be false even though b.total is nonzero.
  const refundIssued = chargeIds.length > 0 && Number(b.total) > 0

  await serviceClient
    .from("bookings")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancelled_by: user.id,
      refund_amount: b.total,
      refunded_at: chargeIds.length > 0 ? new Date().toISOString() : null,
    })
    .eq("id", bookingId)

  // Kill the door code now instead of waiting for the revoke-access cron.
  await revokeBookingAccess(serviceClient, bookingId)

  // Admin-initiated cancellations always return hour credits, unlike the customer
  // self-serve flow's 24h forfeit window: an operator cancelling on someone's
  // behalf is never the abuse case that window exists to prevent.
  const creditHoursRestored = await restoreHourCredits(serviceClient, bookingId)

  if (b.bays && b.profiles) {
    if (b.profiles.phone && b.profiles.sms_consent) {
      try {
        await sendBookingCancellationSms({
          to: b.profiles.phone,
          firstName: b.profiles.first_name,
          bayName: b.bays.name,
          startsAt: new Date(b.starts_at),
          endsAt: new Date(b.ends_at),
          refundAmount: refundIssued ? Number(b.total) : 0,
          creditHoursRestored,
        })
      } catch (smsError) {
        console.error("Cancellation SMS failed", smsError)
      }
    }

    const { data: { user: authUser } } = await serviceClient.auth.admin.getUserById(b.user_id)
    if (authUser?.email) {
      try {
        await sendBookingCancellationEmail({
          to: authUser.email,
          firstName: b.profiles.first_name,
          bayName: b.bays.name,
          startsAt: new Date(b.starts_at),
          endsAt: new Date(b.ends_at),
          refundAmount: refundIssued ? Number(b.total) : 0,
          creditHoursRestored,
        })
      } catch (emailError) {
        console.error("Cancellation email failed", emailError)
      }
    }
  }
}

// Drag-and-drop move on the admin grid. Jerrod's call 2026-08-29: this is a
// staff convenience, not a customer-facing paid change - keeps the original
// price/credit/total exactly as they were, no repricing against the target
// slot's rate. Same-day only (the grid itself only ever renders one day, so
// there is no cross-date drop target); duration is preserved and computed
// server-side from duration_minutes rather than trusting a client-sent
// endsAt, so a drop can't accidentally shrink or stretch a booking.
export async function rescheduleBooking(bookingId: string, newBayId: string, newStartsAt: string) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const { data: booking } = await serviceClient
    .from("bookings")
    .select(`
      id, status, duration_minutes, user_id, starts_at, ends_at, parent_booking_id,
      subtotal, membership_discount, coupon_discount, tax, gift_card_applied, credit_discount, grounds_crew_discount, total,
      bays(name), profiles!user_id(first_name, phone, sms_consent)
    `)
    .eq("id", bookingId)
    .single()

  const b = booking as {
    id: string; status: string; duration_minutes: number; user_id: string
    starts_at: string; ends_at: string; parent_booking_id: string | null
    subtotal: number; membership_discount: number; coupon_discount: number; tax: number
    gift_card_applied: number; credit_discount: number; grounds_crew_discount: number; total: number
    bays: { name: string } | null
    profiles: { first_name: string; phone: string | null; sms_consent: boolean } | null
  } | null
  if (!b) throw new Error("Booking not found")
  if (b.status === "cancelled") throw new Error("Cannot reschedule a cancelled booking")

  // A bay that belongs to a private event is changed from /admin/events, so
  // the event, its payments and its door code stay in step.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: evLink } = await (serviceClient as any).from("bookings").select("event_id").eq("id", bookingId).single()
  const isEventBay = Boolean((evLink as { event_id: string | null } | null)?.event_id)
  if (isEventBay && new Date(newStartsAt).getTime() !== new Date(b.starts_at).getTime()) {
    throw new Error("This bay is part of a private event. You can swap it to another bay at the same time, but to change the time, cancel and recreate the event.")
  }

  // Two-bay booking: dragging either bay moves the pair. The dragged bay goes
  // where it was dropped and the other lands next to it (2026-11-20).
  const group = await getBookingGroup(serviceClient, bookingId)
  if (group.filter((g) => g.status !== "cancelled").length > 1) {
    const moved = await moveGroupByAdmin(serviceClient, group, bookingId, newBayId, newStartsAt)
    const names = bayLabel(moved.bayNames)
    const groupTotal = group.filter((g) => g.status !== "cancelled").reduce((s, g) => s + Number(g.total ?? 0), 0)
    if (b.profiles?.phone && b.profiles.sms_consent) {
      try {
        await sendBookingRescheduledSms({ to: b.profiles.phone, firstName: b.profiles.first_name, bayName: names, startsAt: moved.start, endsAt: moved.end })
      } catch (smsError) {
        console.error("Reschedule SMS failed", smsError)
      }
    }
    const { data: { user: groupUser } } = await serviceClient.auth.admin.getUserById(b.user_id)
    if (groupUser?.email && b.profiles) {
      try {
        await sendBookingRescheduledEmail({
          to: groupUser.email, firstName: b.profiles.first_name, bayName: names,
          startsAt: moved.start, endsAt: moved.end,
          subtotal: groupTotal, membershipDiscount: 0, couponDiscount: 0, tax: 0, giftCardApplied: 0,
          hourCreditDiscount: 0, total: groupTotal,
        })
      } catch (emailError) {
        console.error("Reschedule email failed", emailError)
      }
    }
    return
  }

  // Keep the booking's CURRENT length, not duration_minutes. duration_minutes
  // is the originally booked length and never includes extensions, so until
  // 2026-10-21 moving an extended booking silently threw away the time the
  // customer had paid to add (and its door window with it). Measured from the
  // row itself so it also covers any test booking shorter than the 60-min
  // duration_minutes floor. Falls back to duration_minutes for a row that
  // somehow has no usable span.
  const currentLengthMs = new Date(b.ends_at).getTime() - new Date(b.starts_at).getTime()
  const lengthMs = currentLengthMs > 0 ? currentLengthMs : b.duration_minutes * 60000
  const newStart = new Date(newStartsAt)
  const newEnd = new Date(newStart.getTime() + lengthMs)

  const { data: conflicts } = await serviceClient
    .from("bookings")
    .select("id")
    .eq("bay_id", newBayId)
    .in("status", ["pending", "confirmed"])
    .neq("id", bookingId)
    .lt("starts_at", newEnd.toISOString())
    .gt("ends_at", newStart.toISOString())

  if (conflicts?.length) {
    throw new Error("That time slot is already booked in the target bay.")
  }

  await serviceClient
    .from("bookings")
    .update({
      bay_id: newBayId,
      starts_at: newStart.toISOString(),
      ends_at: newEnd.toISOString(),
    })
    .eq("id", bookingId)

  // The old door code was minted against the OLD bay and time window, so it has
  // to be torn down and reminted, or the customer ends up with a code that
  // opens nothing at the new time and still works at the old one.
  // The second bay of a two-bay booking has no code of its own (the first bay's
  // opens the door for the group), so a bay swap must not mint one.
  if (!b.parent_booking_id) await reissueBookingAccessForNewWindow(serviceClient, bookingId)

  const { data: newBay } = await serviceClient.from("bays").select("name").eq("id", newBayId).single()
  const bayName = (newBay as { name: string } | null)?.name ?? b.bays?.name ?? "your bay"

  if (b.profiles) {
    if (b.profiles.phone && b.profiles.sms_consent) {
      try {
        await sendBookingRescheduledSms({
          to: b.profiles.phone,
          firstName: b.profiles.first_name,
          bayName,
          startsAt: newStart,
          endsAt: newEnd,
        })
      } catch (smsError) {
        console.error("Reschedule SMS failed", smsError)
      }
    }

    const { data: { user: authUser } } = await serviceClient.auth.admin.getUserById(b.user_id)
    if (authUser?.email) {
      try {
        await sendBookingRescheduledEmail({
          to: authUser.email,
          firstName: b.profiles.first_name,
          bayName,
          startsAt: newStart,
          endsAt: newEnd,
          subtotal: Number(b.subtotal ?? 0),
          membershipDiscount: Number(b.membership_discount ?? 0),
          couponDiscount: Number(b.coupon_discount ?? 0),
          tax: Number(b.tax ?? 0),
          giftCardApplied: Number(b.gift_card_applied ?? 0),
          hourCreditDiscount: Number(b.credit_discount ?? 0) + Number(b.grounds_crew_discount ?? 0),
          total: Number(b.total ?? 0),
        })
      } catch (emailError) {
        console.error("Reschedule email failed", emailError)
      }
    }
  }
}

export async function blockTime({
  bayId,
  startsAt,
  endsAt,
  reason,
}: {
  bayId: string | null
  startsAt: string
  endsAt: string
  reason: string
}) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  await serviceClient.from("blocked_times").insert({
    bay_id: bayId,
    starts_at: startsAt,
    ends_at: endsAt,
    reason: reason || null,
    created_by: user.id,
  })
}

export async function removeBlockedTime(id: string) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  await serviceClient.from("blocked_times").delete().eq("id", id)
}

// Used by BookingsManager's drag-to-move (bayId set) and drag-edge-to-resize
// (bayId omitted, same bay) interactions - no conflict checking against
// existing bookings, same as blockTime() above, since a block is staff-only
// and never customer-facing.
export async function updateBlockedTime(
  id: string,
  updates: { bayId?: string | null; startsAt: string; endsAt: string }
) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")

  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const updateData: { starts_at: string; ends_at: string; bay_id?: string | null } = {
    starts_at: updates.startsAt,
    ends_at: updates.endsAt,
  }
  if (updates.bayId !== undefined) updateData.bay_id = updates.bayId

  await serviceClient.from("blocked_times").update(updateData).eq("id", id)
}

// Free-text message to whoever booked, sent from the booking itself rather
// than making staff copy a number into /admin/sms. Writes the same
// sms_messages row that page does, so the thread there stays complete and a
// reply lands in the conversation it belongs to.
//
// Deliberately not gated on sms_consent. This is an operational reply to a
// customer about a booking they made, the same class of message as the
// confirmation and access code they already get, not marketing. The panel
// shows their consent state so the decision is at least visible.
export async function sendBookingSms(bookingId: string, body: string) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")
  const { data: profile } = await serviceClient
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const message = (body ?? "").trim()
  if (!message) throw new Error("Message is empty")

  const { data: booking } = await serviceClient
    .from("bookings")
    .select("id, profiles!user_id(phone)")
    .eq("id", bookingId)
    .single()

  const phone = (booking?.profiles as unknown as { phone: string | null } | null)?.phone
  if (!phone) throw new Error("No phone number on file for this customer")

  // SMS policy: after STOP, nothing but the one confirmation text. Checked here
  // too, not just in the panel, so a stale page can't slip one through.
  const { data: optOut } = await serviceClient
    .from("sms_opt_outs")
    .select("opted_out_at")
    .eq("phone_number", normalizePhone(phone))
    .maybeSingle()
  if (optOut) {
    const when = new Date(optOut.opted_out_at).toLocaleDateString("en-US", { timeZone: "America/Indiana/Indianapolis", month: "short", day: "numeric", year: "numeric" })
    throw new Error(`They texted STOP on ${when}, so texting them is blocked. Call or email instead.`)
  }

  const finalMessage = withSenderId(message)
  await sendAdminBookingSms(phone, finalMessage)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (serviceClient as any).from("sms_messages").insert({
    phone_number: phone,
    direction: "outbound",
    body: finalMessage,
  })
}

// Comped extension, Jerrod's call 2026-09-26: this adds time without taking
// money, unlike the customer-facing extend at /api/bookings/extend. It still
// records extension_minutes and extension_count so the day view and the
// detail panel show it, and leaves extension_revenue alone so a comp never
// reads as revenue.
//
// Conflict checking mirrors extendActiveBooking in bays/actions.ts: an
// extension that runs into the next booking or into a blocked window is
// refused rather than silently overlapping.
// Returns the reason instead of throwing it (2027-01-01): Next.js hides a
// thrown server-action message in production, so a refused extend showed
// Jerrod only "An error occurred in the Server Components render".
export async function extendBookingComp(bookingId: string, minutes: number): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await extendBookingCompInner(bookingId, minutes)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not extend" }
  }
}

async function extendBookingCompInner(bookingId: string, minutes: number) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")
  const { data: profile } = await serviceClient
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  if (!Number.isFinite(minutes) || minutes <= 0) throw new Error("Invalid extension length")

  const { data: booking } = await serviceClient
    .from("bookings")
    .select("id, bay_id, ends_at, status, extension_minutes, extension_count, admin_extension_minutes")
    .eq("id", bookingId)
    .single()

  if (!booking) throw new Error("Booking not found")
  if (booking.status === "cancelled") throw new Error("That booking is cancelled")

  const currentEnd = new Date(booking.ends_at)
  const newEnd = new Date(currentEnd.getTime() + minutes * 60000)

  const [{ data: conflicts }, { data: blocked }] = await Promise.all([
    serviceClient.from("bookings").select("id")
      .eq("bay_id", booking.bay_id)
      // An unpaid checkout past its 15-minute hold no longer holds the bay
      // (2027-01-01: one blocked a Bay 3 extend until the cron cleared it).
      .or(holdsBayFilter())
      .neq("id", booking.id)
      .lt("starts_at", newEnd.toISOString())
      .gt("ends_at", currentEnd.toISOString()),
    serviceClient.from("blocked_times").select("id")
      .or(`bay_id.eq.${booking.bay_id},bay_id.is.null`)
      .lt("starts_at", newEnd.toISOString())
      .gt("ends_at", currentEnd.toISOString()),
  ])

  if (conflicts?.length) throw new Error("Can't extend, the next booking on this bay doesn't leave room")
  if (blocked?.length) throw new Error("Can't extend, a blocked window on this bay doesn't leave room")

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (serviceClient as any)
    .from("bookings")
    .update({
      ends_at: newEnd.toISOString(),
      extension_minutes: (booking.extension_minutes ?? 0) + minutes,
      extension_count: (booking.extension_count ?? 0) + 1,
      admin_extension_minutes: (booking.admin_extension_minutes ?? 0) + minutes,
      last_extended_at: new Date().toISOString(),
    })
    .eq("id", bookingId)
  if (error) throw new Error("Failed to extend booking")

  // Without this the door code still stopped at the original end time.
  await extendBookingAccessToCurrentEnd(serviceClient, bookingId)
}

// "End now" for a session the customer walked away from (2026-12-21: Jerrod
// comped a Bay 2 customer an extra hour, they left, and Cancel was the only
// button, which refunds and messages them). Moves ends_at to now and nothing
// else: the bay ends the session on its next sync (it follows ends_at), no
// money moves, no text or email goes out. The door code is left for the
// revoke-access cron (ends_at + 75 min, same as every booking), because a
// two-bay booking shares one code and undo (comp extend) should keep working.
// Ends only this bay of a two-bay booking. Old end time goes to the event log
// so it can be put back exactly.
export async function endBookingNow(bookingId: string) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")
  const { data: profile } = await serviceClient
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: booking } = await (serviceClient as any)
    .from("bookings")
    .select("id, status, starts_at, ends_at, event_id, bays(name)")
    .eq("id", bookingId)
    .single()

  if (!booking) throw new Error("Booking not found")
  if (booking.status !== "confirmed") throw new Error("Only a confirmed booking can be ended")
  if (booking.event_id) throw new Error("This is a private event booking; end it from the event page")

  const now = new Date()
  if (new Date(booking.starts_at) > now) throw new Error("This booking hasn't started yet")
  if (new Date(booking.ends_at) <= now) throw new Error("This booking has already ended")

  // Guarded on the old ends_at so a comp extend landing at the same moment
  // can't be silently overwritten.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: updated, error } = await (serviceClient as any)
    .from("bookings")
    .update({ ends_at: now.toISOString() })
    .eq("id", bookingId)
    .eq("status", "confirmed")
    .eq("ends_at", booking.ends_at)
    .select("id")
  if (error) throw new Error("Failed to end booking")
  if (!updated?.length) throw new Error("The booking changed while you were looking at it. Refresh and try again.")

  await logEvent(
    serviceClient,
    "booking-ended-early",
    `booking=${bookingId} bay=${booking.bays?.name ?? "?"} old_ends_at=${booking.ends_at} new_ends_at=${now.toISOString()} by=${user.id}`,
  )

  revalidatePath("/admin/bookings")
  revalidatePath("/admin/bays")
}

// Refund money kept on a booking that is already cancelled. Until 2026-10-26
// the only refund in admin was the one built into Cancel, so a booking that
// was cancelled without one (a customer's late cancel forfeited by the rules,
// or a cancel made outside that button) could only be refunded in the Stripe
// dashboard, and the site kept calling it forfeited.
//
// Stripe is checked first, because a refund made in the Stripe dashboard never
// reaches this site. If the charge is already fully refunded there, the
// booking is just marked to match and no new refund is sent.
export async function refundCancelledBooking(bookingId: string, amount: number) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")
  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const { data: booking } = await serviceClient
    .from("bookings")
    .select("id, status, total, refund_amount, stripe_charge_id, event_id")
    .eq("id", bookingId)
    .single()
  const b = booking as {
    id: string; status: string; total: number; refund_amount: number | null
    stripe_charge_id: string | null; event_id: string | null
  } | null
  if (!b) throw new Error("Booking not found")
  if (b.status !== "cancelled") throw new Error("Only cancelled bookings are refunded here. Cancelling a booking refunds it.")
  if (b.event_id) throw new Error("This bay is part of a private event. Refund it from Events.")
  if (!b.stripe_charge_id) throw new Error("This booking was never charged, so there is nothing to refund")
  // One payment covers both bays of a two-bay booking, so a per-bay refund
  // here could not be matched to the right share of it.
  if ((await getBookingGroup(serviceClient, bookingId)).length > 1) {
    throw new Error("This is a two-bay booking on one payment. Refund it from the Stripe dashboard and tell Claude to mark it.")
  }

  const alreadyCents = Math.round(Number(b.refund_amount ?? 0) * 100)
  const remainingCents = Math.round(Number(b.total) * 100) - alreadyCents
  const amountCents = Math.round(Number(amount) * 100)
  if (!Number.isFinite(amountCents) || amountCents <= 0) throw new Error("Enter an amount to refund")
  if (amountCents > remainingCents) {
    throw new Error(`At most $${(Math.max(0, remainingCents) / 100).toFixed(2)} of this booking can still be refunded`)
  }

  const stripe = getStripe()
  const charge = await stripe.charges.retrieve(b.stripe_charge_id)
  const stripeLeftCents = charge.amount - charge.amount_refunded

  if (stripeLeftCents <= 0) {
    await serviceClient
      .from("bookings")
      .update({ refund_amount: Number(b.total), refunded_at: new Date().toISOString() })
      .eq("id", bookingId)
    await serviceClient.from("admin_logs").insert({
      event: "admin-refund-synced",
      detail: `booking=${bookingId} charge=${b.stripe_charge_id} already fully refunded in Stripe, marked here by=${user.id}`,
    })
    return { refunded: 0, message: "This was already refunded in Stripe. Marked as refunded here." }
  }
  if (amountCents > stripeLeftCents) {
    throw new Error(`Stripe shows only $${(stripeLeftCents / 100).toFixed(2)} left to refund on this payment. Part of it was refunded in the Stripe dashboard.`)
  }

  await stripe.refunds.create(
    { charge: b.stripe_charge_id, amount: amountCents },
    // A double click or a retried request must never refund twice.
    { idempotencyKey: `admin_refund_${bookingId}_${alreadyCents}_${amountCents}` },
  )

  const newRefund = (alreadyCents + amountCents) / 100
  await serviceClient
    .from("bookings")
    .update({ refund_amount: newRefund, refunded_at: new Date().toISOString() })
    .eq("id", bookingId)
  await serviceClient.from("admin_logs").insert({
    event: "admin-refund",
    detail: `booking=${bookingId} charge=${b.stripe_charge_id} amount=${(amountCents / 100).toFixed(2)} total_refunded=${newRefund.toFixed(2)} by=${user.id}`,
  })

  return { refunded: amountCents / 100, message: `Refunded $${(amountCents / 100).toFixed(2)}. It shows on their card in 5 to 10 business days.` }
}

// "Left a mess" (Jerrod 2026-11-28). Ticking it flags the booking and makes
// the customer's next booking carry a "leave the bay the way you found it"
// note on its confirmation and door code (lib/bookings/mess-reminder.ts).
// Unticking clears the flag; if the note has not gone out yet it is cancelled.
export async function setLeftMess(bookingId: string, leftMess: boolean) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")
  const { data: profile } = await serviceClient
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const { data: booking } = await serviceClient
    .from("bookings").select("id, user_id, left_mess_at").eq("id", bookingId).single()
  if (!booking) throw new Error("Booking not found")
  const b = booking as { id: string; user_id: string; left_mess_at: string | null }

  if (leftMess) {
    const now = new Date().toISOString()
    await serviceClient.from("bookings").update({ left_mess_at: now }).eq("id", bookingId)
    await serviceClient.from("profiles").update({ mess_reminder_pending_at: now }).eq("id", b.user_id)
  } else {
    await serviceClient.from("bookings").update({ left_mess_at: null }).eq("id", bookingId)
    if (b.left_mess_at) {
      await serviceClient.from("profiles").update({ mess_reminder_pending_at: null })
        .eq("id", b.user_id).eq("mess_reminder_pending_at", b.left_mess_at)
    }
  }
  await logEvent(serviceClient, leftMess ? "booking-left-mess-flagged" : "booking-left-mess-cleared",
    `booking=${bookingId} user=${b.user_id} by=${user.id}`)
  revalidatePath("/admin/bookings")
}

// "Send door code now" in the booking popup: mint the door code for a booking
// that is about to start or already running and has none, and text it to the
// customer, without moving the booking. Added 2026-12-19 after a Bay 4
// customer on site got no code (the booking had been moved by hand outside
// the reminders cron window) and Jerrod had to unlock the door for him.
// Uses the same mint path as an admin move (reissueBookingAccessForNewWindow),
// which only mints inside 15 minutes of the start and texts the customer.
export async function issueDoorCodeNow(bookingId: string): Promise<string> {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Unauthorized")
  const { data: profile } = await serviceClient
    .from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") throw new Error("Forbidden")

  const { data } = await serviceClient
    .from("bookings")
    .select("id, status, starts_at, ends_at, parent_booking_id, event_id, access_code")
    .eq("id", bookingId)
    .single()
  const b = data as {
    id: string; status: string; starts_at: string; ends_at: string
    parent_booking_id: string | null; event_id: string | null; access_code: string | null
  } | null
  if (!b) throw new Error("Booking not found")
  if (b.access_code) return b.access_code
  if (b.status !== "confirmed") throw new Error("Only a confirmed booking can get a door code.")
  if (b.event_id) throw new Error("This bay is part of a private event; its door code comes from the event.")
  if (b.parent_booking_id) throw new Error("This is the second bay of a two-bay booking. Send the code from the first bay.")
  if (new Date(b.ends_at).getTime() <= Date.now()) throw new Error("This booking has already ended.")
  if (new Date(b.starts_at).getTime() - Date.now() > 15 * 60000) {
    throw new Error("The code goes out on its own 15 minutes before the start. Try again inside that window.")
  }

  await reissueBookingAccessForNewWindow(serviceClient, bookingId)

  const { data: after } = await serviceClient.from("bookings").select("access_code").eq("id", bookingId).single()
  const code = (after as { access_code: string | null } | null)?.access_code ?? null
  await logEvent(serviceClient, "booking-door-code-admin-issue",
    `booking=${bookingId} by=${user.id} result=${code ? "issued" : "none"}`)
  revalidatePath("/admin/bookings")
  if (!code) throw new Error("No code was issued. The customer may have texts turned off or no phone on file. Check UniFi Access.")
  return code
}
