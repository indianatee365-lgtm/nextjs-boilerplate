import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabase/server"
import { logFailure } from "@/lib/observability/notify"
import { sendDueGiftDeliveries } from "@/lib/gifts/delivery"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Sends dated gift card / hour pack emails when their day comes (lib/gifts).
// Runs every 15 min (vercel.json); gifts are due at 7 AM Eastern.
export async function GET(request: NextRequest) {
  const secret = request.headers.get("x-cron-secret")
    ?? request.nextUrl.searchParams.get("secret")
    ?? (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  if (secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const db = await createServiceClient()
  try {
    const result = await sendDueGiftDeliveries(db)
    return NextResponse.json(result)
  } catch (e) {
    await logFailure(db, "gift-deliveries-cron-FAILED", String(e).slice(0, 300),
      `ALERT The scheduled gift email job failed: ${String(e).slice(0, 150)}`)
    return NextResponse.json({ error: "failed" }, { status: 500 })
  }
}
