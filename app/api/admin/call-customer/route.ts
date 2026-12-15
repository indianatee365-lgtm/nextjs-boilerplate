import { NextRequest, NextResponse } from "next/server"
import { requireAdminApi } from "@/lib/admin/guard"
import { logEvent, OWNER_PHONE } from "@/lib/observability/notify"
import { normalizePhone } from "@/lib/telnyx/sms"
import { CLICK_TO_CALL_CONNECTION_ID, TEE365_NUMBER, encodeState, telnyx } from "@/lib/voice/clickToCall"

// Admin "Call" button (user page + booking popup). Rings Jerrod's cell from
// the Tee365 number; the webhook at /api/voice/click-to-call does the rest
// (press 1, then the customer is dialed showing the Tee365 number).
export async function POST(request: NextRequest) {
  const admin = await requireAdminApi()
  if (!admin) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const serviceClient = admin.serviceClient

  const { userId } = (await request.json().catch(() => ({}))) as { userId?: string }
  if (!userId) return NextResponse.json({ error: "userId is required" }, { status: 400 })

  const { data: profile } = await serviceClient
    .from("profiles")
    .select("first_name, last_name, phone")
    .eq("id", userId)
    .maybeSingle()
  const p = profile as { first_name: string | null; last_name: string | null; phone: string | null } | null
  if (!p) return NextResponse.json({ error: "Customer not found" }, { status: 404 })
  if (!p.phone) return NextResponse.json({ error: "No phone number on file" }, { status: 400 })

  const customer = normalizePhone(p.phone)
  if (!/^\+1\d{10}$/.test(customer)) {
    return NextResponse.json({ error: `Phone on file (${p.phone}) isn't a US/Canada number` }, { status: 400 })
  }
  const name = (p.first_name ?? "").trim() || "the customer"

  const res = await telnyx("/calls", {
    connection_id: CLICK_TO_CALL_CONNECTION_ID,
    to: OWNER_PHONE,
    from: TEE365_NUMBER,
    timeout_secs: 30,
    client_state: encodeState({ s: "a", p: customer, n: name, u: userId, t: Date.now() }),
  })
  const detail = `admin=${admin.user.id} customer=${userId} name=${name} to=***${customer.slice(-4)}`
  if (!res.ok) {
    await logEvent(serviceClient, "admin-call-customer-FAILED", `${detail} status=${res.status} body=${JSON.stringify(res.json).slice(0, 300)}`)
    return NextResponse.json({ error: "Couldn't start the call. Check admin logs." }, { status: 502 })
  }
  await logEvent(serviceClient, "admin-call-customer", `${detail} ringing owner`)
  return NextResponse.json({ ok: true, name })
}
