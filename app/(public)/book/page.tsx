import { createClient, createServiceClient } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import BookingFlow from "./BookingFlow"
import { getLiveSale, audienceOk, viewerIsAdmin } from "@/lib/campaigns/server"
import { describeAudience, describeBay, endsWord } from "@/lib/campaigns/rules"
import UpcomingParties from "@/components/parties/UpcomingParties"
import { hasUnusedFriendsDayCoupon, FRIENDS_DAY_COUPON_CODE } from "@/lib/bookings/launch-gate"
import { isInFirstYear } from "@/lib/membership/first-year"
import { getVeteranDiscountPercent } from "@/lib/pricing/veteran"
import { groundsCrewDateKey } from "@/lib/membership/grounds-crew"
import { holdsBayFilter, pendingHoldCutoff } from "@/lib/bookings/pending-hold"
import { isTwoBayBookingOn } from "@/lib/bookings/group"
import { addDaysToDateKey, easternDateKey } from "@/lib/time/eastern"

export const metadata = {
  title: "Book a Bay | Tee365",
  alternates: { canonical: "https://tee365.org/book" },
}

export default async function BookPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>
}) {
  const { code: guestCode, date: dateParam, duration: durationParam, start: startParam, bays: baysParam } = await searchParams
  const supabase = await createClient()
  const serviceClient = await createServiceClient()

  // The tee sheet is public. Jerrod advertises straight to /book, and a login
  // wall before anyone can see whether there is even a 7pm Saturday free was
  // killing that. Browsing is open; identity is still required to reserve,
  // which BookingFlow enforces by sending a guest to /login at that point.
  //
  // Nothing new is exposed by this: /api/availability has always been public
  // and unauthenticated, so the slot grid and pricing were already readable by
  // anyone. And no new write surface opens either, because /api/bookings still
  // requires a session.
  //
  // Everything below that used to come off the session now falls back to what
  // a non-member sees: 7-day advance window, list price, no credits.
  const { data: { user } } = await supabase.auth.getUser()

  const { data: profile } = user
    ? await serviceClient
        .from("profiles")
        .select("role, first_name, last_name, is_minor, parental_consent_verified")
        .eq("id", user.id)
        .single()
    : { data: null }

  // Drives how far ahead the calendar opens and what discount the quote shows.
  let membershipSlug: string | null = null
  let advanceDays = 7
  let membershipDiscountPercent = 0
  let groundsCrewAllowanceMinutes = 0
  const veteranDiscountPercent = await getVeteranDiscountPercent(serviceClient, user?.id)

  {
    const { data: membership } = user
      ? await supabase
          .from("memberships")
          .select("id, started_at, year_one_discount_expires_at, membership_plans(slug, discount_percent, first_year_discount, advance_booking_days, grounds_crew_daily_hours)")
          .eq("user_id", user.id)
          .eq("status", "active")
          .single()
      : { data: null }

    const plan = membership?.membership_plans as
      { slug: string; discount_percent: number; first_year_discount: number | null; advance_booking_days: number; grounds_crew_daily_hours: number | null } | null

    membershipSlug = plan?.slug ?? null
    advanceDays = plan?.advance_booking_days ?? 7
    groundsCrewAllowanceMinutes = Math.round(Number(plan?.grounds_crew_daily_hours ?? 0) * 60)

    if (plan) {
      const isFirstYear = isInFirstYear(
        membership as { started_at: string; year_one_discount_expires_at?: string | null }
      )
      membershipDiscountPercent =
        isFirstYear && plan.first_year_discount != null ? plan.first_year_discount : plan.discount_percent
    }
  }

  // The pre-launch gate that used to live here (a "Bookings Open August 30"
  // screen plus founder / Friends Day carve-outs around it) came out on
  // 2026-09-11. Every one of its dates is in the past, so it had been letting
  // everyone straight through for two weeks while still costing two DB reads
  // per page load. The real per-session eligibility checks never lived here
  // anyway, they're in lib/bookings/create.ts, and they stay.
  //
  // The Friends Day code is still honored to the extent of prefilling the
  // coupon field, since /account can still redirect someone here with it.
  // Whether it actually applies is create.ts's call, same as any coupon.
  const hasGuestCode = !!user
    && guestCode?.toUpperCase() === FRIENDS_DAY_COUPON_CODE
    && (await hasUnusedFriendsDayCoupon(serviceClient, user.id))

  // Minor consent gate
  const p = profile as { role: string; first_name: string; last_name: string; is_minor: boolean; parental_consent_verified: boolean } | null
  if (p?.is_minor && !p.parental_consent_verified) {
    redirect("/account/awaiting-consent")
  }

  const userName = p ? `${p.first_name} ${p.last_name}` : ""
  // "Add a second bay": admins always (the preview), everyone once the
  // switch on /admin/settings is on.
  const twoBayEnabled = p?.role === "admin" || (await isTwoBayBookingOn(serviceClient))

  const nowIso = new Date().toISOString()
  const [{ data: bays }, { data: disclosures }, { data: hourCredits }] = await Promise.all([
    serviceClient
      .from("bays")
      .select("id, number, name")
      .eq("active", true)
      .order("number"),
    serviceClient
      .from("disclosures")
      .select("id, title, body")
      .eq("active", true)
      .order("created_at"),
    user
      ? serviceClient
          .from("hour_credits")
          .select("hours_remaining")
          .eq("user_id", user.id)
          .eq("active", true)
          .gt("hours_remaining", 0)
          .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      : Promise.resolve({ data: [] }),
  ])

  // Grounds Crew minutes this member already holds per morning, so the price
  // preview takes off exactly what the server will. Free time can only be
  // booked 24 hours out, so today and the next two mornings cover it.
  const groundsCrewUsedByDay: Record<string, number> = {}
  if (user && groundsCrewAllowanceMinutes > 0) {
    const { data: ownFree } = await serviceClient
      .from("bookings")
      .select("starts_at, grounds_crew_minutes")
      .eq("user_id", user.id)
      .gt("grounds_crew_minutes", 0)
      .or(holdsBayFilter())
      .gte("starts_at", new Date(new Date(nowIso).getTime() - 24 * 3600 * 1000).toISOString())
    for (const b of (ownFree ?? []) as { starts_at: string; grounds_crew_minutes: number }[]) {
      const key = groundsCrewDateKey(new Date(b.starts_at))
      groundsCrewUsedByDay[key] = (groundsCrewUsedByDay[key] ?? 0) + Number(b.grounds_crew_minutes)
    }
  }

  // A website checkout still waiting on payment. The hold only lives in the
  // browser page, so if that page reloaded (or a phone dropped the tab) the
  // customer lands back here with no way to see it. Offer to finish it instead
  // of letting them start over and get bumped by their own hold. Two-bay holds
  // are skipped: the completion page only knows how to show one bay.
  let heldBooking: { id: string; bayName: string; startsAt: string; total: number } | null = null
  if (user) {
    const { data: hold } = await serviceClient
      .from("bookings")
      .select("id, starts_at, total, bays(name)")
      .eq("user_id", user.id)
      .eq("status", "pending")
      .eq("source", "web")
      .is("parent_booking_id", null)
      .gt("created_at", pendingHoldCutoff().toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle()
    if (hold) {
      const { count: children } = await serviceClient
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("parent_booking_id", hold.id)
      if (!children) {
        heldBooking = {
          id: hold.id,
          bayName: (hold.bays as unknown as { name: string } | null)?.name ?? "your bay",
          startsAt: hold.starts_at,
          total: Number(hold.total),
        }
      }
    }
  }

  const availableCreditHours = (hourCredits ?? []).reduce(
    (sum, c) => sum + Number((c as { hours_remaining: number }).hours_remaining), 0)

  // The phone agent texts /book?date=YYYY-MM-DD&duration=MINUTES so a caller
  // lands on the real tee sheet with their request already filled in. Both are
  // validated here rather than trusted: a stale or malformed link quietly falls
  // back to the normal empty flow instead of opening on a broken or empty grid.
  //
  // Compared as Eastern YYYY-MM-DD keys. This used to build both ends with
  // setHours() on the server, which runs in UTC, so after 8pm Eastern a link
  // for tonight read as yesterday and was thrown away.
  let prefillDate: string | null = null
  if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) && !Number.isNaN(Date.parse(dateParam))) {
    const earliest = easternDateKey(new Date())
    const latest = addDaysToDateKey(earliest, advanceDays)
    if (dateParam >= earliest && dateParam <= latest) {
      prefillDate = dateParam
    }
  }

  // A guest sent to sign in from the review step comes back with the exact
  // start they picked (and the second bay, if they added one). Only the shape
  // is checked here: whether that time is still open is BookingFlow's call
  // once it has loaded the day, and it falls back to the day's grid if not.
  let prefillStart: string | null = null
  if (prefillDate && startParam && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(startParam)) {
    const asked = new Date(startParam)
    if (!Number.isNaN(asked.getTime()) && asked.getTime() % (30 * 60 * 1000) === 0) {
      prefillStart = asked.toISOString()
    }
  }
  const prefillSecondBay = !!prefillStart && baysParam === "2" && twoBayEnabled

  const askedDuration = durationParam ? parseInt(durationParam, 10) : NaN
  const prefillDurationMinutes =
    Number.isFinite(askedDuration) &&
    askedDuration >= 60 &&
    askedDuration <= 240 &&
    askedDuration % 30 === 0
      ? askedDuration
      : null

  // Live campaign sale on bay time (Admin > Campaigns). Display only here;
  // lib/bookings/create.ts re-checks every rule when the booking is made.
  const liveSale = await getLiveSale({ includePreview: await viewerIsAdmin() })
  const saleBay = liveSale?.sale.bay?.on ? liveSale.sale.bay : null
  const saleEligible = Boolean(liveSale && saleBay && (liveSale.sale.audience === "everyone"
    || (user && await audienceOk(serviceClient, liveSale.sale, user.id, liveSale.campaign.starts_at))))
  const saleProp = liveSale && saleBay
    ? { name: liveSale.campaign.name, bay: saleBay, eligible: saleEligible, code: liveSale.sale.code ?? null }
    : null
  const saleBanner = liveSale && saleBay
    ? {
        name: liveSale.campaign.name,
        text: describeBay(saleBay) + (describeAudience(liveSale.sale) ? ` (${describeAudience(liveSale.sale)})` : ""),
        ends: endsWord(liveSale.campaign.ends_at),
      }
    : null

  return (
    <main className="mx-auto max-w-4xl px-4 py-10">
      <h1 className="text-2xl font-semibold text-white">Book a Bay</h1>
      <p className="mt-1 text-sm text-neutral-400">
        Pick a day and time. Payment required to confirm.
      </p>
      {saleBanner && (
        <p className="mt-3 rounded-xl border border-brand/40 bg-brand/10 px-4 py-2 text-sm text-white">
          <strong>{saleBanner.name}:</strong> {saleBanner.text}. Ends {saleBanner.ends}.
        </p>
      )}
      <BookingFlow
        sale={saleProp}
        bays={bays ?? []}
        advanceDays={advanceDays}
        membershipSlug={membershipSlug}
        membershipDiscountPercent={membershipDiscountPercent}
        veteranDiscountPercent={veteranDiscountPercent}
        userName={userName}
        disclosures={disclosures ?? []}
        isAuthenticated={!!user}
        availableCreditHours={availableCreditHours}
        groundsCrewAllowanceMinutes={groundsCrewAllowanceMinutes}
        groundsCrewUsedByDay={groundsCrewUsedByDay}
        twoBayEnabled={twoBayEnabled}
        prefillCouponCode={hasGuestCode ? FRIENDS_DAY_COUPON_CODE : undefined}
        prefillDate={prefillDate}
        prefillDurationMinutes={prefillDurationMinutes}
        prefillStart={prefillStart}
        prefillSecondBay={prefillSecondBay}
        heldBooking={heldBooking}
      />
      <UpcomingParties heading="Upcoming parties" className="mt-12" />
    </main>
  )
}
