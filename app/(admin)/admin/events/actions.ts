"use server"

import { revalidatePath } from "next/cache"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { cancelEvent, createEvent, durationOf, EVENT_BUFFER_MIN, hostAmountFor, hostBlocks, money, recomputeEvent, recordManualPayment, sendPaymentLink, type EventRow, type NewEventInput } from "@/lib/events"
import { logEvent } from "@/lib/observability/notify"
import { quoteFor } from "@/lib/events/quote"
import { sendEventPrep } from "@/lib/events/prep"
import { sendEventFollowup } from "@/lib/events/followup"

async function admin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error("Not signed in")
  // Events tables are newer than lib/supabase/types.ts, so this client is untyped.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const { data: p } = await db.from("profiles").select("role").eq("id", user.id).single()
  if ((p as { role: string } | null)?.role !== "admin") throw new Error("Admins only")
  return { db, userId: user.id }
}

export async function createEventAction(input: NewEventInput) {
  const { db, userId } = await admin()
  const res = await createEvent(db, input, userId)
  if (res.ok) revalidatePath("/admin/events")
  return res
}

export async function resendLinkAction(eventId: string) {
  const { db } = await admin()
  const { data } = await db.from("events").select("*").eq("id", eventId).single()
  const sent = await sendPaymentLink(db, data as EventRow, "reminder")
  return sent
}

export async function sendFollowupAction(eventId: string, preview: boolean): Promise<string> {
  const { db } = await admin()
  let previewTo: string | undefined
  if (preview) {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user?.email) return "No email on your admin account."
    previewTo = user.email
  }
  const { data } = await db.from("events").select("*").eq("id", eventId).single()
  const r = await sendEventFollowup(db, data as EventRow, { previewTo })
  revalidatePath(`/admin/events/${eventId}`)
  if (!r.ok) return r.error ?? "Failed."
  return preview ? `Preview sent to ${r.to}.` : `Sent to ${r.to}${r.texted ? ", plus a review text" : ""}.`
}

export async function setFollowupAutoAction(eventId: string, on: boolean): Promise<string> {
  const { db } = await admin()
  await db.from("events").update({ followup_auto: on }).eq("id", eventId)
  await logEvent(db, "event-followup-auto", `event=${eventId} on=${on}`)
  revalidatePath(`/admin/events/${eventId}`)
  return on ? "The thank-you will send by itself the morning after." : "The thank-you won't send by itself."
}

export async function sendPrepAction(eventId: string, askHost: boolean, preview: boolean): Promise<string> {
  const { db } = await admin()
  let previewTo: string | undefined
  if (preview) {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user?.email) return "No email on your admin account."
    previewTo = user.email
  }
  const { data } = await db.from("events").select("*").eq("id", eventId).single()
  const r = await sendEventPrep(db, data as EventRow, { askHost, previewTo })
  revalidatePath(`/admin/events/${eventId}`)
  if (!r.ok) return r.error ?? "Failed."
  return preview ? `Preview sent to ${r.to}.` : `Sent to ${r.to}${r.texted ? ", plus a text telling them to look for it" : ""}.`
}

// Add, change or remove the host on an event that already exists (a customer
// says yes to the host question after booking). Raises or lowers the total;
// the customer pays any new balance through "Send the link again".
export async function setHostAction(eventId: string, rate: number, hours: number[]): Promise<string> {
  const { db, userId } = await admin()
  const { data } = await db.from("events").select("*").eq("id", eventId).single()
  const e = data as EventRow | null
  if (!e || e.status === "cancelled") return "This event is cancelled or missing."
  const r = Number(rate)
  if (!Number.isFinite(r) || r < 0 || r > 1000) return "Check the host rate."
  const dur = durationOf(e)
  const valid = hostBlocks(dur).map((b) => b.offset)
  const chosen = Array.from(new Set(hours)).filter((h) => valid.includes(h)).sort((a, b) => a - b)
  const hostAmount = hostAmountFor(r, chosen, dur)
  const bay = Number(e.bay_price ?? Number(e.price_total) - Number(e.host_amount))
  const total = Math.round((bay + hostAmount) * 100) / 100
  if (total < Number(e.amount_paid)) {
    return `That makes the total ${money(total)}, less than the ${money(e.amount_paid)} already paid. Nothing changed. Refund the difference in Stripe if you're taking the host off.`
  }
  await db.from("events").update({
    host_rate: r, host_hours: chosen, host_amount: hostAmount, price_total: total,
    host_reminded_at: null, updated_at: new Date().toISOString(),
  }).eq("id", eventId)
  const upd = await recomputeEvent(db, eventId)
  await logEvent(db, "event-host-changed", `event=${eventId} by=${userId} rate=${r} hours=${chosen.join(",") || "none"} host=${hostAmount} total=${total}`)
  revalidatePath(`/admin/events/${eventId}`)
  const left = Math.round((Number(upd.price_total) - Number(upd.amount_paid)) * 100) / 100
  return left > 0
    ? `Saved. Total is now ${money(total)}, ${money(left)} left to pay. Tap "Send the link again" to send them the payment link.`
    : `Saved. Total is now ${money(total)}, paid in full.`
}

export async function manualPaymentAction(eventId: string, amount: number, note: string) {
  const { db } = await admin()
  const a = Math.round(Number(amount) * 100) / 100
  if (!(a > 0)) return { ok: false, error: "Enter an amount." }
  await recordManualPayment(db, eventId, a, note)
  revalidatePath(`/admin/events/${eventId}`)
  return { ok: true }
}

export async function cancelEventAction(eventId: string, refundPaymentIds: string[]) {
  const { db } = await admin()
  const res = await cancelEvent(db, eventId, refundPaymentIds)
  revalidatePath(`/admin/events/${eventId}`)
  revalidatePath("/admin/events")
  return res
}

/** List-price base for a quote (lib/events/quote). */
export async function quoteAction(dateKey: string, startMinutes: number, durationMinutes: number, bays: number, includeBuffer = false) {
  const { db } = await admin()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) throw new Error("Bad date")
  const dur = Math.max(30, Math.min(24 * 60, Math.round(Number(durationMinutes))))
  const n = Math.max(1, Math.min(8, Math.round(Number(bays))))
  const { data } = await db.from("pricing_rules").select("season_type, day_type, time_type, price_per_hour")
  const rules: Record<string, number> = {}
  for (const r of (data ?? []) as { season_type: string; day_type: string; time_type: string; price_per_hour: number }[]) rules[`${r.season_type}|${r.day_type}|${r.time_type}`] = Number(r.price_per_hour)
  return quoteFor(rules, dateKey, Math.round(Number(startMinutes)), dur, n, includeBuffer ? EVENT_BUFFER_MIN : 0)
}

export interface CustomerHit {
  id: string; first_name: string | null; last_name: string | null; phone: string | null; email: string | null
  sms_consent: boolean; banned: boolean; plan: string | null; last_booking: string | null
}

/** Autofill lookup for the New event form (SQL search_customers, service role only). */
export async function searchCustomersAction(q: string): Promise<CustomerHit[]> {
  const { db } = await admin()
  const term = String(q ?? "").trim().slice(0, 60)
  if (term.length < 2) return []
  const { data } = await db.rpc("search_customers", { q: term })
  return (data ?? []) as CustomerHit[]
}

/** Event request form (2026-12-04): mark a request handled, or back to open. */
export async function setEventRequestHandledAction(id: string, handled: boolean) {
  const { db } = await admin()
  await db.from("event_requests").update({ handled_at: handled ? new Date().toISOString() : null }).eq("id", id)
  revalidatePath("/admin/events")
}
