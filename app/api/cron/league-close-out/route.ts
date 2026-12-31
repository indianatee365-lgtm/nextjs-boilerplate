import { NextRequest, NextResponse } from "next/server"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { runEarlySlotCheck } from "@/lib/league/early-slot"
import { buildSignupSummary, sendSignupSummary } from "@/lib/league/signup-summary"
import { SEASON } from "@/lib/league/season"

/**
 * League signup close-out, daily from vercel.json at 8:07am Eastern. Does
 * nothing until signups have closed, then once per season:
 *   1. early tee time go/no-go (lib/league/early-slot.ts: under 4 teams = off)
 *   2. the close-out summary text to Jerrod (lib/league/signup-summary.ts)
 * ?dry=1 shows what it would do without changing or sending anything (also
 * open to a signed-in admin); ?at=<iso> pretends it is that time (dry only).
 */
export const maxDuration = 120

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams
  const dry = q.get("dry") === "1"
  const secret = request.headers.get("x-cron-secret")
    ?? (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  let authorized = secret === process.env.CRON_SECRET
  if (!authorized && dry) {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single()
      authorized = (profile as { role: string } | null)?.role === "admin"
    }
  }
  if (!authorized) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const at = dry && q.get("at") ? new Date(q.get("at")!) : undefined
  if (at && Number.isNaN(at.getTime())) return NextResponse.json({ error: "bad at" }, { status: 400 })

  const early = await runEarlySlotCheck(db, { dry, now: at })
  if (early.decision === "signups-still-open" || early.decision === "no-active-league") return NextResponse.json({ dryRun: dry, early })

  const summaryEvent = `league-signup-summary-sent-${SEASON.key}`
  const { data: sent } = await db.from("admin_logs").select("id").eq("event", summaryEvent).limit(1)
  let summary: string | null = null
  if ((sent ?? []).length === 0) summary = dry ? await buildSignupSummary(db) : await sendSignupSummary(db, summaryEvent)
  return NextResponse.json({ dryRun: dry, early, summary: summary ?? "already sent" })
}
