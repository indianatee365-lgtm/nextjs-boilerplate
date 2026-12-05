import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabase/server"
import { eventRequestRatelimit } from "@/lib/ratelimit"
import { notifyOwner } from "@/lib/observability/notify"
import { easternDateKey } from "@/lib/time/eastern"
import { ownerTextFor, validateEventRequest } from "@/lib/events/request"

// Public event request form (2026-12-04). Saves the answers and texts Jerrod
// every answer in one message. "website" is a honeypot: humans never see it.
export async function POST(request: NextRequest) {
  const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0] ?? "anonymous"
  const { success } = await eventRequestRatelimit.limit(ip)
  if (!success) return NextResponse.json({ error: "Too many tries. Please call or email us instead." }, { status: 429 })

  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  if (!raw) return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 400 })
  if (typeof raw.website === "string" && raw.website.trim()) return NextResponse.json({ ok: true })

  const v = validateEventRequest(raw, easternDateKey(new Date()))
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const { error } = await db.from("event_requests").insert(v.row)
  if (error) {
    console.error("[event-request] insert failed", error)
    return NextResponse.json({ error: "Something went wrong saving that. Please call or email us." }, { status: 500 })
  }
  await notifyOwner(ownerTextFor(v.row)).catch((e) => console.error("[event-request] owner text failed", e))
  return NextResponse.json({ ok: true })
}
