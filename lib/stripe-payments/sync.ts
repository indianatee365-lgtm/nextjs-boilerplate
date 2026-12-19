// Mirrors Stripe charges into public.stripe_payments (2026-12-19).
//
// Read-only toward Stripe: it only lists and retrieves. It writes only to
// stripe_payments and stripe_sync_state, which nothing in the booking or
// payment flow touches, so a bug here cannot change a booking or a charge.
//
// Two cursors:
//  - "charges": walks forward through charge creation time in 30-day windows
//    (first run starts at BACKFILL_FROM), so the first few runs backfill and
//    later runs pick up new charges. Each window overlaps the last by 1 hour;
//    upserts by charge_id make re-reads harmless.
//  - "changes": refunds and disputes on older charges, read from Stripe events
//    (kept 30 days by Stripe). The backfill reads charges fresh, so their
//    refund state is current as of the backfill.
import type Stripe from "stripe"
import type { SupabaseClient } from "@supabase/supabase-js"

export const BACKFILL_FROM = "2026-05-01T00:00:00Z"
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const OVERLAP_MS = 60 * 60 * 1000
const MAX_CHARGES_PER_RUN = 1500

type Row = {
  charge_id: string
  payment_intent_id: string | null
  invoice_id: string | null
  subscription_id: string | null
  billing_reason: string | null
  customer_id: string | null
  user_id: string | null
  booking_id: string | null
  kind: string
  status: string
  amount: number
  amount_refunded: number
  refunded: boolean
  disputed: boolean
  currency: string
  card_brand: string | null
  card_last4: string | null
  failure_message: string | null
  description: string | null
  metadata: Record<string, string>
  charged_at: string
  synced_at: string
}

const KNOWN_TYPES = new Set([
  "membership", "extend", "reschedule", "group-reschedule", "gift_card",
  "hour_pack", "event", "ticket", "league",
])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const asUuid = (v: unknown): string | null => (typeof v === "string" && UUID_RE.test(v) ? v : null)
const idOf = (v: unknown): string | null =>
  typeof v === "string" ? v : v && typeof v === "object" && "id" in v ? String((v as { id: string }).id) : null

export function kindFor(c: Stripe.Charge, invoiceId: string | null): string {
  const t = c.metadata?.type
  if (t && KNOWN_TYPES.has(t)) return t
  if (invoiceId || (c.description ?? "").toLowerCase().startsWith("subscription")) return "membership"
  if (c.metadata?.bayId && c.metadata?.startsAt) return "booking"
  return "other"
}

type Lookups = {
  userByCustomer: Map<string, string>
  bookingByPi: Map<string, string>
}

async function loadLookups(supabase: SupabaseClient, customerIds: string[], piIds: string[], chargeIds: string[]): Promise<Lookups> {
  const userByCustomer = new Map<string, string>()
  const bookingByPi = new Map<string, string>()
  const cust = [...new Set(customerIds)]
  for (let i = 0; i < cust.length; i += 200) {
    const chunk = cust.slice(i, i + 200)
    const { data: p } = await supabase.from("profiles").select("id, stripe_customer_id").in("stripe_customer_id", chunk)
    for (const r of (p ?? []) as Array<{ id: string; stripe_customer_id: string }>) userByCustomer.set(r.stripe_customer_id, r.id)
    const { data: m } = await supabase.from("memberships").select("user_id, stripe_customer_id").in("stripe_customer_id", chunk)
    for (const r of (m ?? []) as Array<{ user_id: string; stripe_customer_id: string }>) {
      if (!userByCustomer.has(r.stripe_customer_id)) userByCustomer.set(r.stripe_customer_id, r.user_id)
    }
  }
  const pis = [...new Set(piIds)]
  for (let i = 0; i < pis.length; i += 200) {
    const { data } = await supabase.from("bookings").select("id, stripe_payment_intent_id").in("stripe_payment_intent_id", pis.slice(i, i + 200))
    for (const r of (data ?? []) as Array<{ id: string; stripe_payment_intent_id: string }>) bookingByPi.set(r.stripe_payment_intent_id, r.id)
  }
  // Admin extra charges are stored on the booking as charge or PI ids.
  const extraIds = [...new Set([...pis, ...chargeIds])]
  for (let i = 0; i < extraIds.length; i += 200) {
    const { data } = await supabase.from("bookings").select("id, extra_charge_ids").overlaps("extra_charge_ids", extraIds.slice(i, i + 200))
    for (const r of (data ?? []) as Array<{ id: string; extra_charge_ids: string[] | null }>) {
      for (const x of r.extra_charge_ids ?? []) if (!bookingByPi.has(x)) bookingByPi.set(x, r.id)
    }
  }
  return { userByCustomer, bookingByPi }
}

async function invoiceFor(stripe: Stripe, c: Stripe.Charge): Promise<{ invoiceId: string | null; subscriptionId: string | null; billingReason: string | null }> {
  const none = { invoiceId: null, subscriptionId: null, billingReason: null }
  const pi = idOf(c.payment_intent)
  // Only charges that look like subscription charges are looked up (one API
  // call each); bookings and other one-off payments never have an invoice.
  if (c.metadata?.type && KNOWN_TYPES.has(c.metadata.type) && c.metadata.type !== "membership") return none
  if (c.metadata?.bayId) return none
  // Every charge on this account comes from a PaymentIntent (subscriptions too).
  if (!pi) return none
  try {
    const list = await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: pi }, limit: 1 })
    const ip = list.data[0]
    const invoiceId = ip ? idOf(ip.invoice) : null
    if (!invoiceId) return none
    const inv = await stripe.invoices.retrieve(invoiceId)
    const sub = inv.parent?.subscription_details?.subscription
    return { invoiceId, subscriptionId: idOf(sub), billingReason: inv.billing_reason ?? null }
  } catch {
    return none
  }
}

export function toRow(c: Stripe.Charge, inv: { invoiceId: string | null; subscriptionId: string | null; billingReason: string | null }, l: Lookups, now: string): Row {
  const customerId = idOf(c.customer)
  const pi = idOf(c.payment_intent)
  const md = (c.metadata ?? {}) as Record<string, string>
  const card = c.payment_method_details?.card
  const bookingId =
    (pi && l.bookingByPi.get(pi)) || l.bookingByPi.get(c.id) ||
    asUuid(md.bookingId) || asUuid(md.originalBookingId) || null
  const userId =
    (customerId && l.userByCustomer.get(customerId)) ||
    asUuid(md.user_id) || asUuid(md.userId) || asUuid(md.payer_user_id) || asUuid(md.supabase_user_id) || null
  return {
    charge_id: c.id,
    payment_intent_id: pi,
    invoice_id: inv.invoiceId,
    subscription_id: inv.subscriptionId,
    billing_reason: inv.billingReason,
    customer_id: customerId,
    user_id: userId,
    booking_id: bookingId,
    kind: kindFor(c, inv.invoiceId),
    status: c.status,
    amount: c.amount / 100,
    amount_refunded: (c.amount_refunded ?? 0) / 100,
    refunded: !!c.refunded,
    disputed: !!c.disputed,
    currency: c.currency,
    card_brand: card?.brand ?? null,
    card_last4: card?.last4 ?? null,
    failure_message: c.failure_message ?? null,
    description: c.description ?? null,
    metadata: md,
    charged_at: new Date(c.created * 1000).toISOString(),
    synced_at: now,
  }
}

async function upsertCharges(stripe: Stripe, supabase: SupabaseClient, charges: Stripe.Charge[]): Promise<number> {
  if (!charges.length) return 0
  const now = new Date().toISOString()
  const lookups = await loadLookups(
    supabase,
    charges.map((c) => idOf(c.customer)).filter((x): x is string => !!x),
    charges.map((c) => idOf(c.payment_intent)).filter((x): x is string => !!x),
    charges.map((c) => c.id),
  )
  // Keep invoice links already found, so re-reads don't repeat the lookup.
  const { data: existing } = await supabase
    .from("stripe_payments")
    .select("charge_id, invoice_id, subscription_id, billing_reason")
    .in("charge_id", charges.map((c) => c.id))
  const known = new Map((existing ?? []).map((r: { charge_id: string; invoice_id: string | null; subscription_id: string | null; billing_reason: string | null }) => [r.charge_id, r]))
  const rows: Row[] = []
  for (const c of charges) {
    const k = known.get(c.id)
    const inv = k?.invoice_id
      ? { invoiceId: k.invoice_id, subscriptionId: k.subscription_id, billingReason: k.billing_reason }
      : await invoiceFor(stripe, c)
    rows.push(toRow(c, inv, lookups, now))
  }
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from("stripe_payments").upsert(rows.slice(i, i + 200), { onConflict: "charge_id" })
    if (error) throw new Error(`upsert failed: ${error.message}`)
  }
  return rows.length
}

async function getCursor(supabase: SupabaseClient, id: string, fallback: string): Promise<string> {
  const { data } = await supabase.from("stripe_sync_state").select("cursor_at").eq("id", id).maybeSingle()
  return (data as { cursor_at?: string } | null)?.cursor_at ?? fallback
}

async function setState(supabase: SupabaseClient, id: string, patch: Record<string, unknown>) {
  const { error } = await supabase.from("stripe_sync_state").upsert({ id, ...patch }, { onConflict: "id" })
  if (error) throw new Error(`state save failed: ${error.message}`)
}

export async function syncCharges(stripe: Stripe, supabase: SupabaseClient): Promise<{ from: string; to: string; count: number; caughtUp: boolean }> {
  const cursor = await getCursor(supabase, "charges", BACKFILL_FROM)
  const fromMs = new Date(cursor).getTime() - OVERLAP_MS
  const nowMs = Date.now()
  const toMs = Math.min(nowMs, fromMs + OVERLAP_MS + WINDOW_MS)
  const charges: Stripe.Charge[] = []
  for await (const c of stripe.charges.list({ created: { gte: Math.floor(fromMs / 1000), lte: Math.floor(toMs / 1000) }, limit: 100 })) {
    charges.push(c)
    if (charges.length >= MAX_CHARGES_PER_RUN) throw new Error(`more than ${MAX_CHARGES_PER_RUN} charges in one window; shrink WINDOW_MS`)
  }
  const count = await upsertCharges(stripe, supabase, charges)
  await setState(supabase, "charges", { cursor_at: new Date(toMs).toISOString(), last_success_at: new Date().toISOString(), last_error: null })
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), count, caughtUp: toMs >= nowMs - 60_000 }
}

const CHANGE_EVENTS = ["charge.refunded", "charge.refund.updated", "charge.dispute.created", "charge.dispute.closed", "charge.dispute.updated"]

export async function syncChanges(stripe: Stripe, supabase: SupabaseClient): Promise<number> {
  // Stripe keeps events 30 days; start there on the first run.
  const fallback = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString()
  const cursor = await getCursor(supabase, "changes", fallback)
  const fromS = Math.floor((new Date(cursor).getTime() - OVERLAP_MS) / 1000)
  const startedAt = new Date().toISOString()
  const chargeIds = new Set<string>()
  for await (const ev of stripe.events.list({ types: CHANGE_EVENTS, created: { gte: fromS }, limit: 100 })) {
    const o = ev.data.object as { object?: string; id?: string; charge?: unknown }
    const id = o.object === "charge" ? o.id : idOf(o.charge)
    if (id) chargeIds.add(id)
  }
  const charges: Stripe.Charge[] = []
  for (const id of chargeIds) charges.push(await stripe.charges.retrieve(id))
  const n = await upsertCharges(stripe, supabase, charges)
  await setState(supabase, "changes", { cursor_at: startedAt, last_success_at: new Date().toISOString(), last_error: null })
  return n
}
