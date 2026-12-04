import { NextRequest, NextResponse } from "next/server"
import { syncPhoneAgent } from "@/lib/campaigns/phone"

// Narrow, cron-only endpoint (labserver ~/scripts/vapi-refresh-date.sh, every
// 15 minutes): refreshes the "Today's date" line and the "Happening now" block
// (live campaigns, lib/campaigns/phone.ts) in the phone agent's prompt.
// Deliberately does NOT accept arbitrary prompt content like
// /api/admin/vapi-agent does: a leaked secret here can only ever write today's
// real date and what is actually live in Admin > Campaigns.
export async function POST(request: NextRequest) {
  const secret = request.headers.get("x-cron-secret")
  if (!secret || secret !== process.env.VAPI_DATE_REFRESH_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const r = await syncPhoneAgent()
  return NextResponse.json(r, { status: r.ok ? 200 : 502 })
}
