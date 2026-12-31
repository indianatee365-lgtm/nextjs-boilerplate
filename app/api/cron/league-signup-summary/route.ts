import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabase/server"
import { sendSignupSummary } from "@/lib/league/signup-summary"

/**
 * Manual re-send of the signup close-out summary. The scheduled one goes out
 * from /api/cron/league-close-out (lib/league/signup-summary.ts).
 */
export async function GET(request: NextRequest) {
  const secret = request.headers.get("x-cron-secret")
    ?? (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  if (secret !== process.env.CRON_SECRET) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const text = await sendSignupSummary(db)
  return NextResponse.json({ sent: true, text })
}
