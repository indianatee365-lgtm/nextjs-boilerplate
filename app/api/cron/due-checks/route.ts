import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabase/server"
import { logEvent, logFailure, notifyOwner } from "@/lib/observability/notify"
import { DUE_CHECKS, type DueResult } from "@/lib/ops/due-checks"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Daily: text Jerrod about anything in lib/ops/due-checks.ts that is overdue.
// Read-only apart from admin_logs; it never sends anything to customers.
// One text per overdue item per day.
export async function GET(request: NextRequest) {
  const secret = request.headers.get("x-cron-secret")
    ?? (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  if (secret !== process.env.CRON_SECRET) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const now = new Date()
  const dryRun = request.nextUrl.searchParams.get("dry") === "1"

  const overdue: DueResult[] = []
  for (const check of DUE_CHECKS) {
    try {
      overdue.push(...(await check(db, now)))
    } catch (e) {
      await logFailure(db, "due-check-FAILED", String(e).slice(0, 200))
    }
  }

  const since = new Date(now.getTime() - 20 * 60 * 60 * 1000).toISOString()
  const alerted: string[] = []
  for (const item of overdue) {
    if (dryRun) continue
    const { count } = await db.from("admin_logs").select("id", { count: "exact", head: true })
      .eq("event", "due-check-alert").eq("detail", item.id).gte("created_at", since)
    if (count) continue
    await logEvent(db, "due-check-alert", item.id)
    await notifyOwner(`OVERDUE: ${item.message}`)
    alerted.push(item.id)
  }
  return NextResponse.json({ overdue, alerted, dryRun })
}
