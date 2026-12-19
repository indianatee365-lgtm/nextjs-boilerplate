import { NextRequest, NextResponse } from "next/server"
import Stripe from "stripe"
import { createServiceClient } from "@/lib/supabase/server"
import { logEvent, notifyOwner } from "@/lib/observability/notify"
import { BACKFILL_FROM, syncCharges, syncChanges } from "@/lib/stripe-payments/sync"

// Copies Stripe charges into stripe_payments every 15 minutes (2026-12-19).
// Read-only toward Stripe; touches nothing in the booking or payment flow.
export const maxDuration = 300

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
  })
}

const ALERT_AFTER_MS = 3 * 60 * 60 * 1000
const ALERT_EVERY_MS = 12 * 60 * 60 * 1000

export async function GET(request: NextRequest) {
  const secret = request.headers.get("x-cron-secret")
    ?? request.nextUrl.searchParams.get("secret")
    ?? (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  if (secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const supabase = await createServiceClient()
  const stripe = getStripe()

  try {
    // Up to 4 windows per run so the first backfill finishes in a run or two.
    const windows = []
    for (let i = 0; i < 4; i++) {
      const w = await syncCharges(stripe, supabase)
      windows.push(w)
      if (w.caughtUp) break
    }
    const changed = await syncChanges(stripe, supabase)
    return NextResponse.json({ ok: true, windows, changed })
  } catch (err) {
    const msg = String(err).slice(0, 300)
    try {
      await logEvent(supabase, "stripe-payments-sync-FAILED", msg)
      // Text Jerrod only if the mirror has been stale 3+ hours, at most every 12 hours.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any).from("stripe_sync_state")
        .select("last_success_at, last_alert_at").eq("id", "charges").maybeSingle()
      const now = Date.now()
      // Never succeeded = stale (so a broken first run still alerts).
      const lastOk = data?.last_success_at ? new Date(data.last_success_at).getTime() : 0
      const lastAlert = data?.last_alert_at ? new Date(data.last_alert_at).getTime() : 0
      const alert = now - lastOk > ALERT_AFTER_MS && now - lastAlert > ALERT_EVERY_MS
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase as any).from("stripe_sync_state").upsert({
        id: "charges",
        cursor_at: data ? undefined : BACKFILL_FROM,
        last_error: msg,
        ...(alert ? { last_alert_at: new Date().toISOString() } : {}),
      }, { onConflict: "id" })
      if (alert) {
        await notifyOwner(`Stripe payment copy is failing (payments themselves are fine; only the database copy is behind). ${msg.slice(0, 120)}`)
      }
    } catch { /* logging must never throw */ }
    return NextResponse.json({ ok: false, error: msg }, { status: 500 })
  }
}
