import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabase/server"
import { logEvent, logFailure } from "@/lib/observability/notify"
import { sendGiveawayRolloverReminderEmail } from "@/lib/resend/email"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Daily. Emails a member about 7 days before their FREE (granted_free)
// membership rolls into paid, so nobody is billed without a recent heads-up.
// Email only: it never touches Stripe. One reminder per membership per
// rollover date, recorded in admin_logs, so a re-run never double-sends.
// ?dry=1 lists who would get one without sending. Added 2026-12-15.
const REMIND_DAYS_BEFORE = 7
const EVENT = "membership-rollover-reminder-sent"

export async function GET(request: NextRequest) {
  const secret = request.headers.get("x-cron-secret")
    ?? (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  if (secret !== process.env.CRON_SECRET) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const dryRun = request.nextUrl.searchParams.get("dry") === "1"
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const now = Date.now()
  const windowEnd = new Date(now + REMIND_DAYS_BEFORE * 24 * 60 * 60 * 1000).toISOString()

  const { data: rows, error } = await db.from("memberships")
    .select("id, user_id, current_period_end, cancellation_requested_at, profiles(first_name), membership_plans(display_name, name, price_monthly)")
    .eq("granted_free", true).eq("status", "active").is("cancellation_requested_at", null)
    .gt("current_period_end", new Date(now).toISOString()).lte("current_period_end", windowEnd)
  if (error) {
    await logFailure(db, "rollover-reminders-FAILED", `query err=${String(error.message).slice(0, 200)}`)
    return NextResponse.json({ error: "query failed" }, { status: 500 })
  }

  type Row = {
    id: string; user_id: string; current_period_end: string
    profiles: { first_name: string | null } | null
    membership_plans: { display_name: string | null; name: string; price_monthly: number } | null
  }
  const results: { membership: string; rollover: string; status: string }[] = []
  for (const m of (rows ?? []) as Row[]) {
    const key = `membership=${m.id} rollover=${m.current_period_end.slice(0, 10)}`
    const { count } = await db.from("admin_logs").select("id", { count: "exact", head: true }).eq("event", EVENT).eq("detail", key)
    if (count) { results.push({ membership: m.id, rollover: m.current_period_end, status: "already sent" }); continue }
    if (!m.membership_plans) { results.push({ membership: m.id, rollover: m.current_period_end, status: "no plan" }); continue }
    const { data: { user } } = await db.auth.admin.getUserById(m.user_id)
    if (!user?.email) { results.push({ membership: m.id, rollover: m.current_period_end, status: "no email" }); continue }
    if (dryRun) { results.push({ membership: m.id, rollover: m.current_period_end, status: "would send" }); continue }

    const rolloverDate = new Date(m.current_period_end).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Indiana/Indianapolis" })
    // Mark first, unmark on failure, so an overlapping run can't double-send.
    await logEvent(db, EVENT, key)
    try {
      await sendGiveawayRolloverReminderEmail({
        to: user.email,
        firstName: m.profiles?.first_name ?? "there",
        planName: m.membership_plans.display_name ?? m.membership_plans.name,
        priceMonthly: Number(m.membership_plans.price_monthly),
        rolloverDate,
      })
      results.push({ membership: m.id, rollover: m.current_period_end, status: "sent" })
    } catch (e) {
      await db.from("admin_logs").delete().eq("event", EVENT).eq("detail", key)
      await logFailure(db, "rollover-reminders-FAILED", `${key} err=${String(e).slice(0, 200)}`)
      results.push({ membership: m.id, rollover: m.current_period_end, status: "failed" })
    }
  }
  return NextResponse.json({ dryRun, results })
}
