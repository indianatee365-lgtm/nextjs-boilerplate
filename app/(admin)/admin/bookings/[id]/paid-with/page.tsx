import Link from "next/link"
import { redirect } from "next/navigation"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { easternDateKey } from "@/lib/time/eastern"

export const metadata = { title: "Paid with | Tee365 Admin" }

// Opened from the booking popup's gift card / hour credit lines: shows the
// sale behind what paid for this booking (when it was bought, by whom, for
// how much, what Stripe charged) and every booking it has been used on.
// Read-only.

const TZ = "America/Indiana/Indianapolis"
const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ }) : "N/A"
const money = (n: number | string | null | undefined) => `$${Number(n ?? 0).toFixed(2)}`

type Person = { first_name: string | null; last_name: string | null } | null
type UseBooking = { id: string; starts_at: string; status: string; profiles: Person } | null
type Charge = { charge_id: string; amount: number; amount_refunded: number; card_last4: string | null; charged_at: string | null; status: string }

function bookingHref(b: { id: string; starts_at: string }) {
  return `/admin/bookings?date=${easternDateKey(new Date(b.starts_at))}&booking=${b.id}`
}
const name = (p: Person) => (p ? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() : "")

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <span className="text-neutral-500">{label}</span>
      <span className="text-right text-white">{children}</span>
    </div>
  )
}

function ChargeRows({ paymentId, charge }: { paymentId: string | null; charge: Charge | undefined }) {
  if (!paymentId) return <Row label="Sold">Issued in admin (no payment)</Row>
  return (
    <>
      <Row label="Charged">
        {charge ? `${money(charge.amount)}${charge.card_last4 ? ` on card ${charge.card_last4}` : ""}` : "Not in the Stripe copy yet (up to 15 min behind)"}
      </Row>
      {charge && Number(charge.amount_refunded) > 0 && <Row label="Refunded">{money(charge.amount_refunded)}</Row>}
      <Row label="Stripe">
        <a href={`https://dashboard.stripe.com/payments/${paymentId}`} target="_blank" rel="noreferrer" className="text-brand hover:underline">Open payment</a>
      </Row>
    </>
  )
}

export default async function PaidWithPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const sc = await createServiceClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await sc.from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") redirect("/account")

  // Several columns here are newer than lib/supabase/types.ts.
  const db = sc as any // eslint-disable-line @typescript-eslint/no-explicit-any

  const { data: booking } = await db.from("bookings")
    .select("id, starts_at, status, gift_card_id, gift_card_applied, credit_hours_applied, credit_discount, profiles!bookings_user_id_fkey(first_name, last_name)")
    .eq("id", id).maybeSingle()
  if (!booking) return <main className="mx-auto max-w-3xl px-4 py-10 text-neutral-400">Booking not found.</main>

  // Gift card behind this booking
  const { data: card } = booking.gift_card_id
    ? await db.from("gift_cards")
        .select("id, code, original_amount, balance, active, created_at, purchased_by, recipient_name, recipient_email, recipient_emailed_at, stripe_payment_id, expires_at")
        .eq("id", booking.gift_card_id).maybeSingle()
    : { data: null }
  const { data: cardUses } = card
    ? await db.from("gift_card_transactions")
        .select("id, amount, balance_after, created_at, bookings(id, starts_at, status, profiles!bookings_user_id_fkey(first_name, last_name))")
        .eq("gift_card_id", card.id).order("created_at")
    : { data: [] }

  // Hour credit packs used on this booking (negative rows are restorations)
  const { data: myUses } = await db.from("hour_credit_uses").select("hour_credit_id").eq("booking_id", id)
  const creditIds = [...new Set(((myUses ?? []) as { hour_credit_id: string }[]).map((u) => u.hour_credit_id))]
  const { data: credits } = creditIds.length
    ? await db.from("hour_credits")
        .select("id, code, hours, hours_remaining, reason, active, created_at, expires_at, stripe_payment_id, amount_paid, buyer_name, buyer_email, profiles!hour_credits_user_id_fkey(first_name, last_name)")
        .in("id", creditIds)
    : { data: [] }
  const { data: creditUses } = creditIds.length
    ? await db.from("hour_credit_uses")
        .select("id, hour_credit_id, hours_used, created_at, bookings(id, starts_at, status, profiles!bookings_user_id_fkey(first_name, last_name))")
        .in("hour_credit_id", creditIds).order("created_at")
    : { data: [] }

  // What Stripe charged for each sale (stripe_payments = 15-min copy of Stripe)
  const paymentIds = [card?.stripe_payment_id, ...((credits ?? []) as { stripe_payment_id: string | null }[]).map((c) => c.stripe_payment_id)].filter(Boolean) as string[]
  const { data: charges } = paymentIds.length
    ? await db.from("stripe_payments").select("charge_id, payment_intent_id, amount, amount_refunded, card_last4, charged_at, status").in("payment_intent_id", paymentIds)
    : { data: [] }
  const chargeFor = (pi: string | null) => ((charges ?? []) as (Charge & { payment_intent_id: string })[]).find((c) => c.payment_intent_id === pi && c.status === "succeeded")

  const historyRow = (key: string, b: UseBooking, change: string, after: string, at: string) => (
    <tr key={key} className={`border-b border-white/5 ${b?.id === id ? "bg-brand/10" : ""}`}>
      <td className="px-3 py-2 text-neutral-400">{when(at)}</td>
      <td className="px-3 py-2">
        {b ? <Link href={bookingHref(b)} className="text-brand hover:underline">{name(b.profiles) || "Booking"}, {when(b.starts_at)}</Link> : "N/A"}
        {b?.status === "cancelled" && <span className="ml-2 text-xs text-red-400">cancelled</span>}
      </td>
      <td className="px-3 py-2 text-right">{change}</td>
      <td className="px-3 py-2 text-right text-neutral-400">{after}</td>
    </tr>
  )

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <Link href={bookingHref(booking)} className="text-sm text-neutral-400 hover:text-white">&larr; Back to booking</Link>
      <h1 className="mt-3 text-2xl font-semibold text-white">What paid for this booking</h1>
      <p className="mt-1 text-sm text-neutral-400">
        {name(booking.profiles)}, {when(booking.starts_at)}{booking.status === "cancelled" ? " (cancelled)" : ""}
      </p>

      {!card && creditIds.length === 0 && <p className="mt-8 text-sm text-neutral-500">No gift card or hour credits on this booking.</p>}

      {card && (
        <section className="mt-8 rounded-xl border border-white/10 bg-white/5 p-5">
          <h2 className="text-lg font-semibold text-white">Gift card <span className="font-mono text-sm text-neutral-400">{card.code}</span></h2>
          <p className="mb-3 text-sm text-neutral-400">{money(booking.gift_card_applied)} used on this booking</p>
          <Row label="Sold">{when(card.created_at)}</Row>
          <Row label="Value">{money(card.original_amount)}</Row>
          <Row label="Balance now">{money(card.balance)}{card.active ? "" : " (inactive)"}</Row>
          <Row label="From">{card.purchased_by ?? "N/A"}</Row>
          <Row label="To">{card.recipient_name ?? "N/A"}{card.recipient_email ? ` (${card.recipient_email})` : ""}</Row>
          <Row label="Emailed to recipient">{when(card.recipient_emailed_at)}</Row>
          <Row label="Expires">{card.expires_at ? when(card.expires_at) : "Never"}</Row>
          <ChargeRows paymentId={card.stripe_payment_id} charge={chargeFor(card.stripe_payment_id)} />
          <h3 className="mt-5 mb-2 text-sm font-semibold text-white">Every use</h3>
          <table className="w-full text-sm text-neutral-300">
            <thead><tr className="border-b border-white/10 text-left text-xs text-neutral-500"><th className="px-3 py-2">When</th><th className="px-3 py-2">Booking</th><th className="px-3 py-2 text-right">Change</th><th className="px-3 py-2 text-right">Balance after</th></tr></thead>
            <tbody>
              {((cardUses ?? []) as { id: string; amount: number; balance_after: number; created_at: string; bookings: UseBooking }[]).map((u) =>
                historyRow(u.id, u.bookings, `${Number(u.amount) < 0 ? "-" : "+"}${money(Math.abs(Number(u.amount)))}`, money(u.balance_after), u.created_at))}
            </tbody>
          </table>
        </section>
      )}

      {((credits ?? []) as {
        id: string; code: string | null; hours: number; hours_remaining: number; reason: string | null; active: boolean
        created_at: string; expires_at: string | null; stripe_payment_id: string | null; amount_paid: number | null
        buyer_name: string | null; buyer_email: string | null; profiles: Person
      }[]).map((c) => (
        <section key={c.id} className="mt-8 rounded-xl border border-white/10 bg-white/5 p-5">
          <h2 className="text-lg font-semibold text-white">
            {c.stripe_payment_id ? "Hour pack" : "Hour credit"}{c.code && <span className="ml-2 font-mono text-sm text-neutral-400">{c.code}</span>}
          </h2>
          <p className="mb-3 text-sm text-neutral-400">{booking.credit_hours_applied}h used on this booking{Number(booking.credit_discount) > 0 ? ` (${money(booking.credit_discount)})` : ""}</p>
          <Row label={c.stripe_payment_id ? "Sold" : "Issued"}>{when(c.created_at)}</Row>
          <Row label="Hours">{c.hours}h, {c.hours_remaining}h left{c.active ? "" : " (inactive)"}</Row>
          {c.amount_paid != null && <Row label="Price paid">{money(c.amount_paid)}</Row>}
          {(c.buyer_name || c.buyer_email) && <Row label="Bought by">{c.buyer_name ?? ""}{c.buyer_email ? ` (${c.buyer_email})` : ""}</Row>}
          <Row label="Owner">{name(c.profiles) || "Not redeemed yet"}</Row>
          {c.reason && <Row label="Reason">{c.reason}</Row>}
          <Row label="Expires">{c.expires_at ? when(c.expires_at) : "Never"}</Row>
          <ChargeRows paymentId={c.stripe_payment_id} charge={chargeFor(c.stripe_payment_id)} />
          <h3 className="mt-5 mb-2 text-sm font-semibold text-white">Every use</h3>
          <table className="w-full text-sm text-neutral-300">
            <thead><tr className="border-b border-white/10 text-left text-xs text-neutral-500"><th className="px-3 py-2">When</th><th className="px-3 py-2">Booking</th><th className="px-3 py-2 text-right">Hours</th><th className="px-3 py-2 text-right"></th></tr></thead>
            <tbody>
              {((creditUses ?? []) as { id: string; hour_credit_id: string; hours_used: number; created_at: string; bookings: UseBooking }[])
                .filter((u) => u.hour_credit_id === c.id)
                .map((u) => historyRow(u.id, u.bookings, Number(u.hours_used) < 0 ? `+${Math.abs(Number(u.hours_used))}h back` : `-${u.hours_used}h`, "", u.created_at))}
            </tbody>
          </table>
        </section>
      ))}
    </main>
  )
}
