import { createClient, createServiceClient } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import Link from "next/link"

export const metadata = { title: "Ad Returns | Admin | Tee365" }
export const dynamic = "force-dynamic"

// Which channel each sale came from (public.sale_attribution, written by the
// confirmation pages, see lib/attribution.ts) next to the money Stripe
// actually collected for it (stripe_payments, refreshed every 15 minutes).
// Ad SPEND is not here: compare these numbers with each platform's spend.

type Row = {
  kind: string; ref: string; user_id: string | null; channel: string; paid_signal: boolean
  utm_campaign: string | null; created_at: string
}
type Pay = { booking_id: string | null; payment_intent_id: string | null; amount: number | string; amount_refunded: number | string }

const CHANNEL_LABEL: Record<string, string> = {
  google_ads: "Google Ads",
  meta: "Facebook / Instagram",
  tiktok: "TikTok",
  google: "Google (not an ad)",
  none: "No ad click (direct, search, word of mouth, phone)",
}
const KIND_LABEL: Record<string, string> = { booking: "Booking", hour_pack: "Hour pack", gift_card: "Gift card" }

function money(n: number) {
  return `$${n.toFixed(2)}`
}

export default async function AdReturnsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await serviceClient.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/account")

  const d = (await searchParams).days
  const days = d === "7" ? 7 : d === "90" ? 90 : 30
  const since = new Date(new Date().getTime() - days * 24 * 60 * 60 * 1000).toISOString()

  const [{ data: rawRows }, { data: admins }] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (serviceClient as any).from("sale_attribution")
      .select("kind, ref, user_id, channel, paid_signal, utm_campaign, created_at")
      .gte("created_at", since).order("created_at", { ascending: false }).limit(5000),
    serviceClient.from("profiles").select("id").eq("role", "admin"),
  ])
  // Sales made while signed in as an admin are tests, not customers.
  const adminIds = new Set((admins ?? []).map((a) => a.id))
  const rows = ((rawRows ?? []) as Row[]).filter((r) => !(r.user_id && adminIds.has(r.user_id)))

  const bookingIds = rows.filter((r) => r.kind === "booking").map((r) => r.ref)
  const piIds = rows.filter((r) => r.kind !== "booking").map((r) => r.ref)
  // stripe_payments and sale_attribution are not in the generated types yet.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = serviceClient as any
  const [{ data: byBooking }, { data: byPi }] = await Promise.all([
    bookingIds.length
      ? db.from("stripe_payments").select("booking_id, payment_intent_id, amount, amount_refunded").in("booking_id", bookingIds).eq("status", "succeeded")
      : Promise.resolve({ data: [] as Pay[] }),
    piIds.length
      ? db.from("stripe_payments").select("booking_id, payment_intent_id, amount, amount_refunded").in("payment_intent_id", piIds).eq("status", "succeeded")
      : Promise.resolve({ data: [] as Pay[] }),
  ])
  const net = new Map<string, number>()
  for (const p of (byBooking ?? []) as Pay[]) {
    if (p.booking_id) net.set(p.booking_id, (net.get(p.booking_id) ?? 0) + Number(p.amount) - Number(p.amount_refunded))
  }
  for (const p of (byPi ?? []) as Pay[]) {
    if (p.payment_intent_id) net.set(p.payment_intent_id, (net.get(p.payment_intent_id) ?? 0) + Number(p.amount) - Number(p.amount_refunded))
  }

  const byChannel = new Map<string, { sales: number; proven: number; money: number }>()
  for (const r of rows) {
    const c = byChannel.get(r.channel) ?? { sales: 0, proven: 0, money: 0 }
    c.sales += 1
    if (r.paid_signal) c.proven += 1
    c.money += net.get(r.ref) ?? 0
    byChannel.set(r.channel, c)
  }
  const channels = [...byChannel.entries()].sort((a, b) => b[1].money - a[1].money)
  const totalMoney = channels.reduce((s, [, c]) => s + c.money, 0)

  return (
    <main className="mx-auto max-w-4xl px-4 py-10">
      <div className="flex items-center gap-3 mb-2">
        <Link href="/admin" className="text-sm text-neutral-400 hover:text-white">← Admin</Link>
        <h1 className="text-2xl font-semibold text-white">Ad Returns</h1>
      </div>
      <p className="text-sm text-neutral-400 mb-6">
        Where each online booking, hour pack and gift card came from, with what Stripe actually collected (refunds taken off).
        Money can be up to 15 minutes behind. Ad spend is not here: compare with each platform. Phone and admin bookings are not counted.
        Tracking started December 28, 2026.
      </p>

      <div className="mb-6 flex gap-2">
        {[7, 30, 90].map((n) => (
          <Link
            key={n}
            href={`/admin/ad-returns?days=${n}`}
            className={`rounded-lg px-3 py-1.5 text-sm ${n === days ? "bg-white/15 text-white" : "bg-white/5 text-neutral-400 hover:text-white"}`}
          >
            {n} days
          </Link>
        ))}
      </div>

      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full text-sm">
          <thead className="bg-white/5 text-left text-neutral-400">
            <tr>
              <th className="px-4 py-2">Came from</th>
              <th className="px-4 py-2 text-right">Sales</th>
              <th className="px-4 py-2 text-right">Proven ad clicks</th>
              <th className="px-4 py-2 text-right">Stripe money</th>
            </tr>
          </thead>
          <tbody>
            {channels.length === 0 && (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-neutral-500">No online sales recorded in this period yet.</td></tr>
            )}
            {channels.map(([ch, c]) => (
              <tr key={ch} className="border-t border-white/5 text-white">
                <td className="px-4 py-2">{CHANNEL_LABEL[ch] ?? ch}</td>
                <td className="px-4 py-2 text-right">{c.sales}</td>
                <td className="px-4 py-2 text-right">{ch === "none" ? "-" : c.proven}</td>
                <td className="px-4 py-2 text-right">{money(c.money)}</td>
              </tr>
            ))}
            {channels.length > 0 && (
              <tr className="border-t border-white/10 font-semibold text-white">
                <td className="px-4 py-2">Total</td>
                <td className="px-4 py-2 text-right">{rows.length}</td>
                <td className="px-4 py-2" />
                <td className="px-4 py-2 text-right">{money(totalMoney)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-neutral-500">
        Proven ad clicks: the link carried the platform&apos;s own ad click id (Google, TikTok) or utm_medium=paid. Facebook adds its id to
        ordinary post links too, so a Facebook sale only counts as proven if the ad link is tagged utm_medium=paid.
      </p>

      <h2 className="mt-10 mb-3 text-lg font-semibold text-white">Recent sales</h2>
      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full text-sm">
          <thead className="bg-white/5 text-left text-neutral-400">
            <tr>
              <th className="px-4 py-2">When</th>
              <th className="px-4 py-2">What</th>
              <th className="px-4 py-2">Came from</th>
              <th className="px-4 py-2">Campaign</th>
              <th className="px-4 py-2 text-right">Stripe money</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 50).map((r) => (
              <tr key={`${r.kind}-${r.ref}`} className="border-t border-white/5 text-white">
                <td className="px-4 py-2 whitespace-nowrap">
                  {new Date(r.created_at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                </td>
                <td className="px-4 py-2">
                  {r.kind === "booking"
                    ? <Link href={`/admin/bookings/${r.ref}`} className="text-brand hover:underline">{KIND_LABEL[r.kind]}</Link>
                    : (KIND_LABEL[r.kind] ?? r.kind)}
                </td>
                <td className="px-4 py-2">{CHANNEL_LABEL[r.channel] ?? r.channel}{r.paid_signal ? " (ad)" : ""}</td>
                <td className="px-4 py-2 text-neutral-400">{r.utm_campaign ?? ""}</td>
                <td className="px-4 py-2 text-right">{net.has(r.ref) ? money(net.get(r.ref)!) : r.kind === "booking" ? "$0.00 or syncing" : "syncing"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  )
}
