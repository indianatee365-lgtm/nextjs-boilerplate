import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabase/server"
import { sendLeaguePlayerText } from "@/lib/telnyx/sms"
import { sendFounderMessage } from "@/lib/resend/email"
import { logEvent, logFailure, notifyOwner } from "@/lib/observability/notify"
import { SEASON, firstNight, price, seasonWeeks, shortDay } from "@/lib/league/season"

/**
 * "First crack" notice for the players who signed up for the called-off fall
 * 2026 league (jerrod, 2026-12-07). They sign up with the founders; founders
 * among them already get the founders announcement and are skipped here.
 * Text when they have texting on, otherwise email.
 *
 * Same campaign protocol as the founders sender: dry run unless ?send=1,
 * ?requireLive=1 refuses unless the league is published, each person is
 * marked in admin_logs before sending and unmarked if it fails.
 */
const EVENT = `league-first-crack-notice-sent-${SEASON.key}`

function textBody(firstName: string): string {
  return `Hi ${firstName}, it's Jerrod. Thanks again for signing up last fall. The Thursday Night League is back ${shortDay(firstNight)}, and as promised you get first crack: you can sign up with the founders starting Wed 12/9 at 9 AM, before it opens to everyone. ${seasonWeeks} weeks, ${price} a week, 100% of the pot paid out in cash. tee365.org/league\n- jerrod`
}

export async function GET(request: NextRequest) {
  const secret = request.headers.get("x-cron-secret")
    ?? (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  if (secret !== process.env.CRON_SECRET) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const send = request.nextUrl.searchParams.get("send") === "1"

  if (send && request.nextUrl.searchParams.get("requireLive") === "1") {
    const { data: league } = await db.from("leagues").select("active").eq("slug", "thursday-night").maybeSingle()
    if (!(league as { active: boolean } | null)?.active) {
      await logEvent(db, "league-first-crack-notice-SKIPPED", "league not published")
      return NextResponse.json({ skipped: "league not published" })
    }
  }

  // The fall players, as recorded by the fall wind-down.
  const { data: logRow } = await db.from("admin_logs").select("detail").eq("event", "league-first-crack").order("created_at", { ascending: false }).limit(1).maybeSingle()
  const ids = (/users=([a-f0-9,-]+)/.exec((logRow as { detail: string } | null)?.detail ?? "")?.[1] ?? "").split(",").filter(Boolean)

  const { data: founderRows } = await db.from("memberships").select("user_id").eq("plan_type", "founder").eq("status", "active")
  const founders = new Set(((founderRows ?? []) as { user_id: string }[]).map((r) => r.user_id))
  const { data: sentRows } = await db.from("admin_logs").select("detail").eq("event", EVENT)
  const sent = new Set(((sentRows ?? []) as { detail: string | null }[]).map((r) => /user=([a-f0-9-]+)/.exec(r.detail ?? "")?.[1]).filter(Boolean))

  const plan: { name: string; via: string }[] = []
  let done = 0
  let failed = 0
  for (const id of ids) {
    if (founders.has(id) || sent.has(id)) continue
    const { data: prof } = await db.from("profiles").select("first_name, phone, sms_consent, sms_promos").eq("id", id).maybeSingle()
    const p = prof as { first_name: string; phone: string | null; sms_consent: boolean; sms_promos: boolean } | null
    if (!p?.first_name) continue
    const sms = Boolean(p.phone && p.sms_consent && p.sms_promos)
    let email: string | null = null
    if (!sms) {
      const { data: au } = await db.auth.admin.getUserById(id)
      email = au?.user?.email ?? null
    }
    plan.push({ name: p.first_name, via: sms ? "text" : email ? "email" : "NO CONTACT" })
    if (!send || (!sms && !email)) continue
    await logEvent(db, EVENT, `user=${id}`)
    try {
      if (sms) {
        await sendLeaguePlayerText({ to: p.phone!, body: textBody(p.first_name), kind: "league-first-crack-notice" })
      } else {
        await sendFounderMessage({
          to: email!, firstName: p.first_name,
          subject: "You get first crack at the Thursday Night League",
          heading: "The league is back",
          paragraphs: [
            `Thanks again for signing up last fall. The Thursday Night League is back ${shortDay(firstNight)}, and as promised you get first crack: you can sign up with the founders starting Wednesday, December 9 at 9 AM, before it opens to everyone.`,
            `${seasonWeeks} weeks, ${price} a week, and 100% of the pot is paid out in cash.`,
          ],
          ctaText: "See the league and sign up", ctaUrl: "https://tee365.org/league",
          kind: "league-first-crack-notice",
        })
      }
      done++
    } catch (e) {
      failed++
      await db.from("admin_logs").delete().eq("event", EVENT).eq("detail", `user=${id}`)
      await logFailure(db, "league-first-crack-notice-FAILED", `user=${id} err=${String(e).slice(0, 200)}`)
    }
  }
  if (send && (done || failed)) {
    await notifyOwner(`Fall players first-crack notice: ${done} sent, ${failed} failed (${plan.map((x) => `${x.name} by ${x.via}`).join(", ")}).`)
  }
  return NextResponse.json({ dryRun: !send, sent: done, failed, plan })
}
