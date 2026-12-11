import { bayPromoFor, getLiveSale } from "@/lib/campaigns/server"
import { messReminderFor } from "@/lib/bookings/mess-reminder"
import { holdsBayFilter, pendingHoldCutoff } from "@/lib/bookings/pending-hold"
import { calculateBookingPrice, getPricingContext } from "@/lib/pricing/engine"
import { getVeteranDiscountPercent } from "@/lib/pricing/veteran"
import {
  GROUNDS_CREW_MAX_BAYS,
  groundsCrewDateKey,
  groundsCrewErrorMessage,
  groundsCrewFreeMinutes,
  minutesInGroundsCrewWindow,
} from "@/lib/membership/grounds-crew"
import {
  NON_MEMBER_RESERVATION_LIMIT,
  checkReservationLimit,
  reservationLimitErrorMessage,
} from "@/lib/bookings/reservation-limit"
import { addDaysToDateKey, easternDateKey } from "@/lib/time/eastern"
import { isTwoBayBookingOn } from "@/lib/bookings/group"
import Stripe from "stripe"
import { sendBookingConfirmation, sendAccessCodeReminder } from "@/lib/telnyx/sms"
import { sendBookingConfirmationEmail } from "@/lib/resend/email"
import { grantBayAccess } from "@/lib/access-control"
import { isInFirstYear } from "@/lib/membership/first-year"
import { logEvent, logFailure, notifyOwner, getAdminSetting, formatDuration } from "@/lib/observability/notify"
import { getAvailableHourCredits, sumCreditHours, consumeHourCredits } from "@/lib/hour-credits"
import { isFoundersDaySession, hasFoundersDayCredit, isEarlyAccessEligibleSession, isPublicBookingOpen, FRIENDS_DAY_COUPON_CODE } from "@/lib/bookings/launch-gate"
import { pickBestBay, buildBayUsage, buildAdjacencyGaps, wearWindowStart } from "@/lib/bookings/bay-selection"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseClient = any

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
  })
}

// A customer starting a new website checkout gets their own earlier unpaid
// website hold released first. The hold only lived in the browser page, so a
// reload, a back button, or a phone dropping the tab lost the checkout but left
// the hold blocking the bay for up to 15 minutes. Found live 2026-10-16: a new
// customer's page reset twice, their own orphaned Bay 1 hold bumped the retry
// to Bay 3, and they had to cancel both from My Bookings before rebooking.
//
// Only holds whose payment has not started are touched. A PaymentIntent that is
// mid-authentication or processing is left alone, so this can never release a
// booking that is about to be paid for. Never throws: failing to tidy up an old
// hold must not stop the new booking.
async function releaseOwnWebHolds(serviceClient: SupabaseClient, userId: string): Promise<void> {
  try {
    const { data: holds } = await serviceClient
      .from("bookings")
      .select("id, stripe_payment_intent_id")
      .eq("user_id", userId)
      .eq("status", "pending")
      .eq("source", "web")
      .is("parent_booking_id", null)
      .gt("created_at", pendingHoldCutoff().toISOString())

    for (const hold of (holds ?? []) as { id: string; stripe_payment_intent_id: string | null }[]) {
      try {
        if (hold.stripe_payment_intent_id) {
          const pi = await getStripe().paymentIntents.retrieve(hold.stripe_payment_intent_id)
          if (pi.status !== "requires_payment_method" && pi.status !== "requires_confirmation") {
            await logEvent(serviceClient, "booking-hold-release-skipped",
              `booking=${hold.id} user=${userId} pi_status=${pi.status}`)
            continue
          }
          await getStripe().paymentIntents.cancel(pi.id)
        }
        const cancelledAt = new Date().toISOString()
        await serviceClient
          .from("bookings")
          .update({ status: "cancelled", cancelled_at: cancelledAt, cancelled_by: userId })
          .eq("id", hold.id)
          .eq("status", "pending")
        // A two-bay hold's second bay rides on the same payment: release it too.
        await serviceClient
          .from("bookings")
          .update({ status: "cancelled", cancelled_at: cancelledAt, cancelled_by: userId })
          .eq("parent_booking_id", hold.id)
          .eq("status", "pending")
        await logEvent(serviceClient, "booking-hold-replaced", `booking=${hold.id} user=${userId}`)
      } catch (e) {
        await logFailure(serviceClient, "booking-hold-release-FAILED",
          `booking=${hold.id} user=${userId} err=${String(e).slice(0, 200)}`)
      }
    }
  } catch (e) {
    await logFailure(serviceClient, "booking-hold-release-FAILED", `user=${userId} err=${String(e).slice(0, 200)}`)
  }
}

export interface CreateBookingInput {
  serviceClient: SupabaseClient
  userId: string
  bayId: string
  startsAt: string
  durationMinutes: number
  couponCode?: string
  giftCardCode?: string
  disclosureIds?: string[]
  applyHourCredits?: boolean
  // "web" bookings go through the site's session-authenticated flow; "phone"
  // bookings are created by the voice agent on the caller's behalf. Both go
  // through the same pre-launch gate below (admin, a founder's day-of
  // exception, or general founder early access), so it can't be bypassed by
  // adding a new channel later.
  source?: "web" | "phone" | "admin"
  // Two-bay booking (lib/bookings/group.ts): a second bay at the same time,
  // next to the first when one is free, paid for on the same payment.
  secondBay?: boolean
}

export type CreateBookingResult =
  | {
      ok: true
      bookingId: string
      clientSecret: string | null
      // What the customer is actually charged, every bay, coupon and gift
      // card included. The booking page shows this once the slot is held.
      amountDue: number
      pricing: ReturnType<typeof calculateBookingPrice>
      bay: { id: string; number: number; name: string }
      secondBay?: { id: string; number: number; name: string }
      startsAt: string
      endsAt: string
    }
  | { ok: false; status: number; error: string }

// Moved out of app/api/bookings/route.ts so both the website's session-based
// flow and the phone agent's webhook (which has no session cookie to hit
// that route with) can create a real booking through the exact same
// pricing/conflict/payment logic. The pre-launch admin-only gate lives here
// now instead of just the HTTP route, so it can't be bypassed by adding a
// new caller that skips the route.
export async function createBooking(input: CreateBookingInput): Promise<CreateBookingResult> {
  const {
    serviceClient,
    userId,
    bayId,
    startsAt,
    durationMinutes,
    couponCode,
    giftCardCode,
    disclosureIds,
    applyHourCredits,
    source = "web",
    secondBay = false,
  } = input

  const { data: callerProfile } = await serviceClient
    .from("profiles")
    .select("role, banned")
    .eq("id", userId)
    .single()
  const isAdmin = (callerProfile as { role: string } | null)?.role === "admin"

  // Barred from the facility. Checked here rather than in the HTTP route
  // because this function is the one chokepoint both the website flow and the
  // phone agent go through, so a banned customer cannot get in by calling
  // instead of clicking. First thing after the profile load, before any
  // pricing, hold, or Stripe work.
  //
  // The message deliberately says nothing about why. That conversation
  // happens with a person, not an error string.
  if ((callerProfile as { banned?: boolean } | null)?.banned) {
    await logEvent(serviceClient, "booking-blocked-banned",
      `user=${userId} attempted booking bay=${bayId} starts=${startsAt} source=${source}`)
    return {
      ok: false,
      status: 403,
      error: "We're not able to take this booking. Please contact us at info@tee365.org.",
    }
  }

  // Fetch the caller's active membership once - reused below for the
  // founder early-access gate, the tier-based advance-booking cap, and
  // pricing further down. advance_booking_days comes straight from
  // membership_plans (birdie 10 / eagle 14 / founder 21), not a hardcoded
  // copy, so a plan change only ever needs a DB update.
  const { data: membership } = await serviceClient
    .from("memberships")
    .select("id, plan_id, started_at, year_one_discount_expires_at, membership_plans(slug, display_name, name, discount_percent, first_year_discount, advance_booking_days, max_active_reservations, grounds_crew_daily_hours)")
    .eq("user_id", userId)
    .eq("status", "active")
    .single()
  const membershipPlan = membership?.membership_plans as
    {
      slug: string; display_name: string | null; name: string; discount_percent: number; first_year_discount: number | null
      advance_booking_days: number; max_active_reservations: number | null; grounds_crew_daily_hours: number | null
    } | null

  // Booking window gate: admin only pre-launch, with four carve-outs -
  // (1) a founder can reserve specifically their Friends & Founders Day
  // (8/29) slot starting 8/18, using the real hour_credits their membership
  // grants, (2) starting 8/19 00:01 EDT (Founder's Club sales close), any
  // active founder can book any session from 8/29 onward (Founders Day
  // itself, including ordinary paid time beyond any free-hour credit),
  // (3) starting 8/23 (7 days ahead of the 8/30 public opening), anyone can
  // book any session from 8/30 onward, and (4) a non-founder guest applying
  // the shared Friends Day coupon can book specifically on 8/29 - just the
  // string match here; the coupon's real active/expired/already-used
  // enforcement happens in the coupon-validation block below like any
  // other coupon, so this carve-out alone can't grant a discount or let a
  // stale/invalid code through checkout.
  // Hoisted out of the gate block below since the tier-based advance-
  // booking cap further down needs this too - a guest coupon holder is
  // exempt from both checks for the same reason, not just the first one.
  const eligibleAsFriendsDayGuest =
    isFoundersDaySession(startsAt) && couponCode?.toUpperCase() === FRIENDS_DAY_COUPON_CODE

  if (!isAdmin) {
    const eligibleForFoundersDay =
      isFoundersDaySession(startsAt) && (await hasFoundersDayCredit(serviceClient, userId))
    const eligibleForEarlyAccess =
      isEarlyAccessEligibleSession(startsAt) && membershipPlan?.slug === "founder"
    const eligibleForPublicOpening = isPublicBookingOpen(startsAt)
    if (!eligibleForFoundersDay && !eligibleForEarlyAccess && !eligibleForPublicOpening && !eligibleAsFriendsDayGuest) {
      return { ok: false, status: 403, error: "Bookings not yet available" }
    }
  }

  if (!bayId || !startsAt || !durationMinutes) {
    return { ok: false, status: 400, error: "Missing required fields" }
  }

  if (durationMinutes < 60 || durationMinutes > 240 || durationMinutes % 30 !== 0) {
    return { ok: false, status: 400, error: "Invalid duration" }
  }

  const startDate = new Date(startsAt)
  if (startDate.getTime() < Date.now() - 60000) {
    return { ok: false, status: 400, error: "Booking start time must be in the future" }
  }
  const endDate = new Date(startDate.getTime() + durationMinutes * 60 * 1000)

  // Tier-based advance-booking cap: how far ahead THIS user is allowed to
  // book, independent of the launch-gate eligibility above. Non-members get
  // the same 7-day default as the general public early-access window. A
  // Friends Day guest is exempt the same way they're exempt from the gate
  // above - this cap would otherwise silently block the one date the
  // coupon exists for once 8/29 is more than a week out (caught by
  // actually testing the flow with a disposable non-member account, not
  // just the gate change in isolation).
  if (!isAdmin && !eligibleAsFriendsDayGuest) {
    const advanceBookingDays = membershipPlan?.advance_booking_days ?? 7
    // Compared as Eastern calendar dates. Until 2026-10-07 this was
    // setHours(23, 59) on the server's clock, which on Vercel is UTC, so the
    // last bookable day ended at 7:59pm Eastern and its evening slots, the
    // busiest of the day, were refused while the calendar offered them.
    const lastBookableDay = addDaysToDateKey(easternDateKey(new Date()), advanceBookingDays)
    if (easternDateKey(startDate) > lastBookableDay) {
      return { ok: false, status: 403, error: `Bookings can only be made up to ${advanceBookingDays} days in advance` }
    }
  }

  // Which bay this booking actually lands in is decided here, fresh, off a
  // live query - the incoming `bayId` is never trusted for the assignment
  // itself (only used above for the has-a-bay-at-all gate checks). The
  // client's own pick (BookingFlow.tsx's findBayForSlot) runs off an
  // `/api/availability` snapshot fetched whenever the customer entered the
  // time step, which can be minutes stale by the time they hit Reserve. A
  // stale pick can't create an actual double-booking (the conflict check
  // below still catches that), but it silently defeats bay spacing -
  // confirmed live 2026-09-07: two customers landed in adjacent bays 1 and
  // 2 within three minutes of each other while bays 3 and 4 sat completely
  // open the whole time, because the second customer's snapshot predated
  // the first customer's booking and so never saw bay 1 as busy. Mirrors
  // findOpenBay's already-correct fresh-query pattern in the voice webhook.
  const { data: allBays } = await serviceClient
    .from("bays")
    .select("id, number, name")
    .eq("active", true)
    .order("number")

  if (!allBays || allBays.length === 0) {
    return { ok: false, status: 404, error: "No bays configured" }
  }

  // Before looking for a free bay, so the customer's own abandoned hold can't
  // push them to a different bay or count against their reservation limit.
  if (source === "web") await releaseOwnWebHolds(serviceClient, userId)

  const { data: conflicts } = await serviceClient
    .from("bookings")
    .select("bay_id")
    .or(holdsBayFilter())
    .lt("starts_at", endDate.toISOString())
    .gt("ends_at", startDate.toISOString())

  const { data: blocked } = await serviceClient
    .from("blocked_times")
    .select("bay_id")
    .lt("starts_at", endDate.toISOString())
    .gt("ends_at", startDate.toISOString())

  if ((blocked ?? []).some((b: { bay_id: string | null }) => b.bay_id === null)) {
    return { ok: false, status: 409, error: "Bay is blocked during this time" }
  }

  const unavailableBayIds = new Set<string>([
    ...(conflicts ?? []).map((c: { bay_id: string }) => c.bay_id),
    ...(blocked ?? []).map((b: { bay_id: string }) => b.bay_id as string),
  ])

  type BayRow = { id: string; number: number; name: string }
  const candidates = (allBays as BayRow[]).filter((b) => !unavailableBayIds.has(b.id))
  const busyBayNumbers = (allBays as BayRow[])
    .filter((b) => unavailableBayIds.has(b.id))
    .map((b) => b.number)

  if (candidates.length === 0) {
    return { ok: false, status: 409, error: "Bay is not available for this time" }
  }

  // Recent wear per bay, which is what the fairness tiebreak runs on once
  // spacing ties. Counted in booked minutes over a rolling window rather
  // than "bookings started today": a daily count resets every midnight and
  // so can never pull back a standing imbalance, which is how bay 1 reached
  // 30 hours against bay 3's 12.3 by 2026-09-11. Every non-cancelled
  // booking counts, because the projector, launch monitor and sim all spin
  // up whether or not a ball is ever hit.
  const { data: recentBookings } = await serviceClient
    .from("bookings")
    .select("bay_id, starts_at, ends_at")
    .neq("status", "cancelled")
    .gte("starts_at", wearWindowStart().toISOString())
  const usageByBayId = buildBayUsage(recentBookings ?? [])

  // Same rows, asked a different question: how close is the nearest other
  // booking on each bay to this window. The query has no upper bound, so
  // future bookings either side of the request are already in hand.
  const adjacencyByBayId = buildAdjacencyGaps(recentBookings ?? [], startDate, endDate)

  // Two-bay booking: only while the switch on /admin/settings is on (admins
  // can always, which is how it gets previewed). The first bay is picked the
  // usual way but only from bays that have a free neighbour, when any do, and
  // the second is the closest free bay to it.
  if (secondBay && !isAdmin && !(await isTwoBayBookingOn(serviceClient))) {
    return { ok: false, status: 400, error: "Booking a second bay online isn't available yet." }
  }
  if (secondBay && candidates.length < 2) {
    return { ok: false, status: 409, error: "Only one bay is open at that time. Pick another time for two bays, or book one." }
  }
  const pairable = secondBay
    ? candidates.filter((c) => candidates.some((o) => Math.abs(o.number - c.number) === 1))
    : []
  const bay = pickBestBay(pairable.length > 0 ? pairable : candidates, busyBayNumbers, usageByBayId, adjacencyByBayId)
  if (!bay) {
    return { ok: false, status: 409, error: "Bay is not available for this time" }
  }
  const secondBayRow = secondBay
    ? candidates
        .filter((c) => c.id !== bay.id)
        .sort((a, b) => Math.abs(a.number - bay.number) - Math.abs(b.number - bay.number))[0] ?? null
    : null

  // Get pricing rules
  const { data: pricingRules } = await serviceClient
    .from("pricing_rules")
    .select("season_type, day_type, time_type, price_per_hour")

  const rulesMap: Record<string, number> = {}
  for (const rule of pricingRules ?? []) {
    rulesMap[`${rule.season_type}|${rule.day_type}|${rule.time_type}`] = Number(rule.price_per_hour)
  }

  const context = getPricingContext(startDate)
  const key = `${context.seasonType}|${context.dayType}|${context.timeType}`
  const pricePerHour = rulesMap[key] ?? 0

  let membershipDiscountPercent = 0
  let membershipId: string | null = null

  if (membership) {
    membershipId = membership.id
    if (membershipPlan) {
      const isFirstYear = isInFirstYear(membership as { started_at: string; year_one_discount_expires_at?: string | null })
      membershipDiscountPercent =
        isFirstYear && membershipPlan.first_year_discount != null
          ? membershipPlan.first_year_discount
          : membershipPlan.discount_percent
    }
  }

  const veteranDiscountPercent = await getVeteranDiscountPercent(serviceClient, userId)

  // Validate coupon
  let couponId: string | null = null
  let couponDiscountType: "percent" | "fixed" | undefined
  let couponDiscountValue = 0

  const salePromo = await bayPromoFor(serviceClient, {
    userId, startsAt: startDate, durationMinutes, pricePerHour, code: couponCode ?? null, includePreview: isAdmin,
  })
  const liveSaleCode = (await getLiveSale({ includePreview: isAdmin }))?.sale.code?.trim().toUpperCase() ?? null
  const couponIsSaleCode = Boolean(couponCode && liveSaleCode && couponCode.trim().toUpperCase() === liveSaleCode)
  if (couponIsSaleCode && !salePromo.promo) {
    const why = salePromo.miss === "limit" ? "This sale has reached its limit."
      : salePromo.miss === "not_eligible" ? "This sale code isn't available on your account."
      : "This sale code doesn't cover that time."
    return { ok: false, status: 400, error: why }
  }

  if (couponCode && !couponIsSaleCode) {
    const { data: coupon } = await serviceClient
      .from("coupons")
      .select("id, discount_type, discount_value, max_uses, uses_count, expires_at, max_uses_per_user")
      .eq("code", couponCode.toUpperCase())
      .eq("active", true)
      .single()

    if (!coupon) return { ok: false, status: 400, error: "Invalid coupon code" }
    if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
      return { ok: false, status: 400, error: "Coupon has expired" }
    }
    if (coupon.max_uses !== null && coupon.uses_count >= coupon.max_uses) {
      return { ok: false, status: 400, error: "Coupon has reached its usage limit" }
    }

    const c = coupon as typeof coupon & { max_uses_per_user: number | null }
    if (c.max_uses_per_user !== null) {
      const { count } = await serviceClient
        .from("coupon_uses")
        .select("id", { count: "exact", head: true })
        .eq("coupon_id", coupon.id)
        .eq("user_id", userId)
      if ((count ?? 0) >= c.max_uses_per_user) {
        return { ok: false, status: 400, error: "You have already used this coupon" }
      }
    }
    couponId = coupon.id
    couponDiscountType = coupon.discount_type as "percent" | "fixed"
    couponDiscountValue = Number(coupon.discount_value)
  }

  // Validate gift card
  let giftCardId: string | null = null
  let giftCardBalance = 0

  if (giftCardCode) {
    const { data: giftCard } = await serviceClient
      .from("gift_cards")
      .select("id, balance, expires_at")
      .eq("code", giftCardCode.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/(.{4})(?=.)/g, "$1-"))
      .eq("active", true)
      .single()

    if (!giftCard) return { ok: false, status: 400, error: "Invalid gift card code" }
    if (giftCard.expires_at && new Date(giftCard.expires_at) < new Date()) {
      return { ok: false, status: 400, error: "Gift card has expired" }
    }
    if (Number(giftCard.balance) <= 0) {
      return { ok: false, status: 400, error: "Gift card has no remaining balance" }
    }

    // Bonus cards (sale bonus cards, Admin > Sales) only cover sessions in a
    // date range and on some weekdays. Plain gift cards have neither set.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: gcRules } = await (serviceClient as any).from("gift_cards")
      .select("valid_from, expires_at, days_allowed").eq("id", giftCard.id).single()
    const rules = gcRules as { valid_from: string | null; expires_at: string | null; days_allowed: number[] | null } | null
    const dayLabel = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Indiana/Indianapolis" })
    if (rules?.valid_from && startDate < new Date(rules.valid_from)) {
      return { ok: false, status: 400, error: `This gift card is good for sessions starting ${dayLabel(new Date(rules.valid_from))}.` }
    }
    if (rules?.expires_at && startDate >= new Date(rules.expires_at)) {
      return { ok: false, status: 400, error: `This gift card is good for sessions through ${dayLabel(new Date(new Date(rules.expires_at).getTime() - 1))}.` }
    }
    if (rules?.days_allowed?.length) {
      const dow = new Date(`${easternDateKey(startDate)}T12:00:00Z`).getUTCDay()
      if (!rules.days_allowed.includes(dow)) {
        const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
        return { ok: false, status: 400, error: `This gift card works on ${rules.days_allowed.map((d) => names[d]).join(", ")} sessions only.` }
      }
    }

    giftCardId = giftCard.id
    giftCardBalance = Number(giftCard.balance)
  }

  // Hour credits: applied automatically when the client opts in (default in the UI)
  let creditHours = 0
  if (applyHourCredits === true) {
    const credits = await getAvailableHourCredits(serviceClient, userId)
    creditHours = Math.min(sumCreditHours(credits), durationMinutes / 60)
  }

  // Grounds Crew hours (Albatross only). How much of this booking is free is
  // worked out here; the 2-bay and per-morning limits are checked here too so
  // the customer hears about it before any payment starts, but the database
  // trigger bookings_grounds_crew_limits is what actually holds the line when
  // two requests arrive together. See lib/membership/grounds-crew.ts.
  let groundsCrewMinutes = 0
  const groundsCrewAllowanceMinutes = Math.round(Number(membershipPlan?.grounds_crew_daily_hours ?? 0) * 60)
  if (groundsCrewAllowanceMinutes > 0 && minutesInGroundsCrewWindow(startDate, durationMinutes) > 0) {
    const dayKey = groundsCrewDateKey(startDate)
    const { data: ownFree } = await serviceClient
      .from("bookings")
      .select("starts_at, grounds_crew_minutes")
      .eq("user_id", userId)
      .gt("grounds_crew_minutes", 0)
      .or(holdsBayFilter())
      .gte("starts_at", new Date(startDate.getTime() - 24 * 3600 * 1000).toISOString())
      .lte("starts_at", new Date(startDate.getTime() + 24 * 3600 * 1000).toISOString())
    const usedMinutesThatMorning = ((ownFree ?? []) as { starts_at: string; grounds_crew_minutes: number }[])
      .filter((b) => groundsCrewDateKey(new Date(b.starts_at)) === dayKey)
      .reduce((sum, b) => sum + Number(b.grounds_crew_minutes), 0)

    groundsCrewMinutes = groundsCrewFreeMinutes({
      startsAt: startDate,
      durationMinutes,
      now: new Date(),
      dailyAllowanceMinutes: groundsCrewAllowanceMinutes,
      usedMinutesThatMorning,
    })

    if (groundsCrewMinutes > 0) {
      const { count: freeInUse } = await serviceClient
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .gt("grounds_crew_minutes", 0)
        .or(holdsBayFilter())
        .lt("starts_at", endDate.toISOString())
        .gt("ends_at", startDate.toISOString())
      if ((freeInUse ?? 0) >= GROUNDS_CREW_MAX_BAYS) {
        return { ok: false, status: 409, error: groundsCrewErrorMessage("GROUNDS_CREW_FULL")! }
      }
    }
  }

  // Upcoming-reservation limit, by time slot. See lib/bookings/reservation-limit.ts.
  if (source !== "admin" && !isAdmin && groundsCrewMinutes === 0) {
    const limitError = await checkReservationLimit(serviceClient, {
      userId,
      startsAt: startDate,
      slotLimit: membershipPlan?.max_active_reservations ?? NON_MEMBER_RESERVATION_LIMIT,
      planName: membershipPlan ? (membershipPlan.display_name ?? membershipPlan.name) : null,
      bays: secondBayRow ? 2 : 1,
    })
    if (limitError) return { ok: false, status: 409, error: limitError }
  }

  // Site-wide sale, if one is running (see /admin/discounts). Read here rather
  // than passed in by the caller so every booking path gets the same price:
  // the web flow, the phone agent, and admin-created bookings all land here.
  // Campaign sale (lib/campaigns, Admin > Campaigns), if one is live and this
  // booking qualifies. Worked out above, before coupons, so a sale code typed
  // in the coupon box is recognised.
  const promoDiscountPercent = salePromo.promo?.percent ?? 0
  const promoDiscountFixed = salePromo.promo?.fixed ?? 0
  const campaignId = salePromo.promo?.campaignId ?? null

  // Calculate price
  const pricing = calculateBookingPrice({
    pricePerHour,
    durationMinutes,
    membershipDiscountPercent,
    veteranDiscountPercent,
    promoDiscountPercent,
    promoDiscountFixed,
    couponDiscountType,
    couponDiscountValue,
    giftCardBalance,
    creditHours,
    groundsCrewHours: groundsCrewMinutes / 60,
    context,
  })

  // Guard against zero/sub-minimum amounts
  // The second bay is priced like the first at its member, veteran and
  // site-sale rates. A percent coupon covers it too (Jerrod 2026-11-20: a
  // "50% off" code that only halved one bay would feel like a bait and
  // switch); fixed-amount coupons, gift cards, hour credits and Grounds Crew
  // time apply to the first bay only.
  const secondBayPricing = secondBayRow
    ? calculateBookingPrice({
        pricePerHour,
        durationMinutes,
        membershipDiscountPercent,
        veteranDiscountPercent,
        promoDiscountPercent,
        // "$X off a booking" is once per booking, so the second bay doesn't get it again.
        promoDiscountFixed: salePromo.promo?.mode === "per_booking" ? 0 : promoDiscountFixed,
        ...(couponDiscountType === "percent" ? { couponDiscountType, couponDiscountValue } : {}),
        context,
      })
    : null

  const amountCents = Math.round((pricing.total + (secondBayPricing?.total ?? 0)) * 100)

  // The free path below confirms a single row with no payment. A group always
  // goes through a payment, so a group that would cost nothing is turned away
  // here rather than taught to that path.
  if (secondBayRow && amountCents === 0) {
    return { ok: false, status: 400, error: "A second bay can't be added to a free booking online. Text us and we'll set it up." }
  }

  // $0 booking: gift card covers the full amount; skip Stripe entirely
  if (amountCents === 0) {
    const { data: booking, error: bookingError } = await serviceClient
      .from("bookings")
      .insert({
        user_id: userId,
        bay_id: bay.id,
        starts_at: startDate.toISOString(),
        ends_at: endDate.toISOString(),
        duration_minutes: durationMinutes,
        status: "confirmed",
        price_per_hour: pricePerHour,
        grounds_crew_minutes: groundsCrewMinutes,
        grounds_crew_discount: pricing.groundsCrewDiscount,
        subtotal: pricing.subtotal,
        promo_discount: pricing.promoDiscount,
        campaign_id: campaignId,
        membership_discount: pricing.membershipDiscount,
        veteran_discount: pricing.veteranDiscount,
        coupon_discount: pricing.couponDiscount,
        tax: pricing.tax,
        gift_card_applied: pricing.giftCardApplied,
        credit_hours_applied: pricing.creditHoursApplied,
        credit_discount: pricing.creditDiscount,
        total: pricing.total,
        membership_id: membershipId,
        coupon_id: couponId,
        gift_card_id: giftCardId,
        stripe_payment_intent_id: null,
        paid_at: new Date().toISOString(),
        source,
      })
      .select()
      .single()

    if (bookingError || !booking) {
      const groundsCrewError = groundsCrewErrorMessage(bookingError?.message) ?? reservationLimitErrorMessage(bookingError?.message)
      if (groundsCrewError) return { ok: false, status: 409, error: groundsCrewError }
      return { ok: false, status: 500, error: "Failed to create booking" }
    }

    // Disclosures
    if (Array.isArray(disclosureIds) && disclosureIds.length > 0) {
      const { data: disclosureBodies } = await serviceClient
        .from("disclosures").select("id, body").in("id", disclosureIds)
      const bodyMap = Object.fromEntries((disclosureBodies ?? []).map((d: { id: string; body: string }) => [d.id, d.body]))
      await serviceClient.from("disclosure_acknowledgments").upsert(
        disclosureIds.map((id: string) => ({
          user_id: userId, disclosure_id: id, booking_id: booking.id,
          body_snapshot: bodyMap[id] ?? null, acknowledged_at: new Date().toISOString(),
        })),
        { onConflict: "booking_id,disclosure_id" }
      )
    }

    // Record coupon use
    if (couponId) {
      await serviceClient.from("coupon_uses").insert({
        coupon_id: couponId, user_id: userId, booking_id: booking.id,
      })
    }

    // Deduct hour credits (paid bookings do this in the Stripe webhook instead)
    if (pricing.creditHoursApplied > 0) {
      await consumeHourCredits(serviceClient, userId, booking.id, pricing.creditHoursApplied)
    }

    // Deduct gift card balance
    if (giftCardId && pricing.giftCardApplied > 0) {
      const { data: gc } = await serviceClient
        .from("gift_cards").select("balance").eq("id", giftCardId).single()
      if (gc) {
        const newBalance = Number(gc.balance) - pricing.giftCardApplied
        await serviceClient.from("gift_cards")
          .update({ balance: newBalance, active: newBalance > 0 }).eq("id", giftCardId)
        await serviceClient.from("gift_card_transactions").insert({
          gift_card_id: giftCardId, booking_id: booking.id,
          amount: -pricing.giftCardApplied, balance_after: newBalance,
        })
      }
    }

    // Fetch profile for notifications
    const { data: profile } = await serviceClient
      .from("profiles")
      .select("first_name, last_name, phone, sms_consent")
      .eq("id", userId)
      .single()
    const p = profile as { first_name: string; last_name: string; phone: string | null; sms_consent: boolean } | null

    if (p?.phone && p.sms_consent) {
      try {
        await sendBookingConfirmation({ messReminder: await messReminderFor(serviceClient, booking.id),
          to: p.phone, firstName: p.first_name, bayName: bay.name,
          startsAt: startDate, endsAt: endDate,
        })
        await logEvent(serviceClient, "booking-confirmation-sms-sent", `booking=${booking.id} to=${p.phone} path=free source=${source}`)
      } catch (e) {
        await logFailure(serviceClient, "booking-confirmation-sms-FAILED",
          `booking=${booking.id} to=${p.phone} path=free source=${source} err=${String(e).slice(0, 200)}`)
      }
    }

    const { data: { user: authUser } } = await serviceClient.auth.admin.getUserById(userId)
    if (authUser?.email && p) {
      try {
        await sendBookingConfirmationEmail({ messReminder: await messReminderFor(serviceClient, booking.id),
          to: authUser.email, firstName: p.first_name, bayName: bay.name,
          startsAt: startDate, endsAt: endDate,
          subtotal: pricing.subtotal, membershipDiscount: pricing.membershipDiscount,
          couponDiscount: pricing.couponDiscount, tax: pricing.tax,
          giftCardApplied: pricing.giftCardApplied, total: pricing.total,
          hourCreditDiscount: pricing.creditDiscount + pricing.groundsCrewDiscount,
        })
        await logEvent(serviceClient, "booking-confirmation-email-sent", `booking=${booking.id} to=${authUser.email} path=free source=${source}`)
      } catch (e) {
        await logFailure(serviceClient, "booking-confirmation-email-FAILED",
          `booking=${booking.id} to=${authUser.email} path=free source=${source} err=${String(e).slice(0, 200)}`)
      }
    }

    if (p && await getAdminSetting(serviceClient, "notify_new_bookings")) {
      await notifyOwner(
        `New booking: ${p.first_name} ${p.last_name}, ${bay.name}, ` +
        `${startDate.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}, ` +
        `${formatDuration(durationMinutes)}, $${Number(pricing.total).toFixed(2)}`
      )
    }

    // If session starts within 15 min, send access code immediately
    const minsUntil = (startDate.getTime() - Date.now()) / 60000
    if (minsUntil <= 15 && p?.phone && p.sms_consent) {
      try {
        const { pinCode, userId, accessPolicyId, scheduleId } = await grantBayAccess({
          bookingId: booking.id,
          firstName: p.first_name ?? "Customer",
          lastName:  p.last_name  ?? undefined,
          phone:     p.phone,
          bayName:   bay.name,
          startsAt:  startDate,
          endsAt:    endDate,
        })
        await serviceClient.from("bookings").update({ access_code: pinCode }).eq("id", booking.id)
        await sendAccessCodeReminder({ messReminder: await messReminderFor(serviceClient, booking.id), to: p.phone, firstName: p.first_name, bayName: bay.name, accessCode: pinCode, startsAt: startDate })
        await serviceClient.from("bookings").update({
          reminder_sent_at: new Date().toISOString(),
          access_sent_at: new Date().toISOString(),
          unifi_visitor_id: userId,
          unifi_access_policy_id: accessPolicyId,
          unifi_schedule_id: scheduleId,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any).eq("id", booking.id)
        await logEvent(serviceClient, "access-code-sent-immediate", `booking=${booking.id} to=${p.phone} starts_in_min=${minsUntil.toFixed(1)} path=free source=${source}`)
      } catch (e) {
        await logFailure(serviceClient, "access-code-IMMEDIATE-FAILED",
          `booking=${booking.id} to=${p.phone} starts_in_min=${minsUntil.toFixed(1)} path=free source=${source} err=${String(e).slice(0, 200)}`,
          `ALERT Access code FAILED, booking=${booking.id} session starts in ${minsUntil.toFixed(0)}min. Customer may be locked out. CALL THEM.`)
      }
    }

    return {
      ok: true,
      bookingId: booking.id,
      clientSecret: null,
      amountDue: 0,
      pricing,
      bay,
      startsAt: startDate.toISOString(),
      endsAt: endDate.toISOString(),
    }
  }

  if (amountCents < 50) {
    return { ok: false, status: 400, error: "Something went wrong calculating your total. Please contact us at info@tee365.org." }
  }

  // Retrieve or create a Stripe Customer so the payment method is saved for future use
  const { data: profileForStripe } = await serviceClient
    .from("profiles")
    .select("stripe_customer_id, first_name, last_name")
    .eq("id", userId)
    .single()

  let stripeCustomerId = (profileForStripe as { stripe_customer_id: string | null } | null)?.stripe_customer_id ?? null

  if (!stripeCustomerId) {
    const { data: authUser } = await serviceClient.auth.admin.getUserById(userId)
    const customer = await getStripe().customers.create({
      email: authUser.user?.email ?? undefined,
      name: profileForStripe
        ? `${(profileForStripe as { first_name: string }).first_name} ${(profileForStripe as { last_name: string }).last_name}`.trim()
        : undefined,
      metadata: { supabase_user_id: userId },
    })
    stripeCustomerId = customer.id
    await serviceClient.from("profiles").update({ stripe_customer_id: stripeCustomerId }).eq("id", userId)
  }

  // Create Stripe PaymentIntent: setup_future_usage saves the card on file for future charges
  const paymentIntent = await getStripe().paymentIntents.create({
    amount: amountCents,
    currency: "usd",
    payment_method_types: ["card", "cashapp"],
    customer: stripeCustomerId,
    setup_future_usage: "off_session",
    metadata: {
      userId,
      bayId: bay.id,
      startsAt: startDate.toISOString(),
      endsAt: endDate.toISOString(),
      durationMinutes: String(durationMinutes),
    },
  })

  // Create booking in pending state
  const { data: booking, error: bookingError } = await serviceClient
    .from("bookings")
    .insert({
      user_id: userId,
      bay_id: bay.id,
      starts_at: startDate.toISOString(),
      ends_at: endDate.toISOString(),
      duration_minutes: durationMinutes,
      status: "pending",
      price_per_hour: pricePerHour,
      grounds_crew_minutes: groundsCrewMinutes,
      grounds_crew_discount: pricing.groundsCrewDiscount,
      subtotal: pricing.subtotal,
      promo_discount: pricing.promoDiscount,
      campaign_id: campaignId,
      membership_discount: pricing.membershipDiscount,
      veteran_discount: pricing.veteranDiscount,
      coupon_discount: pricing.couponDiscount,
      tax: pricing.tax,
      gift_card_applied: pricing.giftCardApplied,
      credit_hours_applied: pricing.creditHoursApplied,
      credit_discount: pricing.creditDiscount,
      total: pricing.total,
      membership_id: membershipId,
      coupon_id: couponId,
      gift_card_id: giftCardId,
      stripe_payment_intent_id: paymentIntent.id,
      source,
    })
    .select()
    .single()

  if (bookingError || !booking) {
    await getStripe().paymentIntents.cancel(paymentIntent.id)
    const groundsCrewError = groundsCrewErrorMessage(bookingError?.message) ?? reservationLimitErrorMessage(bookingError?.message)
    if (groundsCrewError) return { ok: false, status: 409, error: groundsCrewError }
    return { ok: false, status: 500, error: `Failed to create booking: ${bookingError?.message ?? "unknown"}` }
  }

  // Second bay: held on the same payment, pointing at the first through
  // parent_booking_id. If it can't be held (taken a moment ago, or a limit),
  // the whole reservation is released so nobody pays for half a group.
  if (secondBayRow && secondBayPricing) {
    const { error: secondError } = await serviceClient
      .from("bookings")
      .insert({
        user_id: userId,
        bay_id: secondBayRow.id,
        parent_booking_id: booking.id,
        starts_at: startDate.toISOString(),
        ends_at: endDate.toISOString(),
        duration_minutes: durationMinutes,
        status: "pending",
        price_per_hour: pricePerHour,
        subtotal: secondBayPricing.subtotal,
        promo_discount: secondBayPricing.promoDiscount,
        campaign_id: campaignId,
        membership_discount: secondBayPricing.membershipDiscount,
        veteran_discount: secondBayPricing.veteranDiscount,
        coupon_discount: secondBayPricing.couponDiscount,
        tax: secondBayPricing.tax,
        gift_card_applied: 0,
        credit_hours_applied: 0,
        credit_discount: 0,
        total: secondBayPricing.total,
        membership_id: membershipId,
        stripe_payment_intent_id: null,
        source,
      })
    if (secondError) {
      await getStripe().paymentIntents.cancel(paymentIntent.id).catch(() => {})
      await serviceClient.from("bookings")
        .update({ status: "cancelled", cancelled_at: new Date().toISOString() })
        .eq("id", booking.id)
      const limitMessage = reservationLimitErrorMessage(secondError.message)
      return {
        ok: false,
        status: 409,
        error: limitMessage ?? "The second bay was just taken. Try again, or book one bay.",
      }
    }
  }

  // Every pending hold gets a log line. Until 2026-10-04 this path was silent,
  // so when a customer ended up holding the same slot three times over there
  // was no record of the requests arriving and no way to distinguish a client
  // sending three from a person clicking three times. Cheap, and it makes the
  // next occurrence answerable instead of guesswork.
  await logEvent(
    serviceClient,
    "booking-hold-created",
    `booking=${booking.id} user=${userId} bay=${bay.id} starts=${startDate.toISOString()} ` +
      `duration=${durationMinutes} total=${pricing.total} credits=${pricing.creditHoursApplied} ` +
      `pi=${paymentIntent.id} source=${source}`,
  )

  // Record disclosure acknowledgments with body snapshot for audit trail
  if (Array.isArray(disclosureIds) && disclosureIds.length > 0) {
    const { data: disclosureBodies } = await serviceClient
      .from("disclosures")
      .select("id, body")
      .in("id", disclosureIds)
    const bodyMap = Object.fromEntries((disclosureBodies ?? []).map((d: { id: string; body: string }) => [d.id, d.body]))
    await serviceClient.from("disclosure_acknowledgments").upsert(
      disclosureIds.map((id: string) => ({
        user_id: userId,
        disclosure_id: id,
        booking_id: booking.id,
        body_snapshot: bodyMap[id] ?? null,
        acknowledged_at: new Date().toISOString(),
      })),
      { onConflict: "booking_id,disclosure_id" }
    )
  }

  return {
    ok: true,
    bookingId: booking.id,
    clientSecret: paymentIntent.client_secret,
    amountDue: amountCents / 100,
    pricing,
    bay,
    ...(secondBayRow ? { secondBay: secondBayRow } : {}),
    startsAt: startDate.toISOString(),
    endsAt: endDate.toISOString(),
  }
}
