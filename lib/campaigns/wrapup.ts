import { notifyOwner, logEvent } from "@/lib/observability/notify"
import { endsWord, type CampaignRow } from "./rules"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

function money(n: number): string {
  return `$${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, "")}`
}

async function windowStats(db: Db, from: string, to: string) {
  const { data: gc } = await db.from("gift_cards").select("original_amount, purchased_by, stripe_payment_id")
    .gte("created_at", from).lt("created_at", to)
  const sold = ((gc ?? []) as { original_amount: number; purchased_by: string | null; stripe_payment_id: string | null }[])
    .filter((g) => g.stripe_payment_id && !g.stripe_payment_id.endsWith("-bonus"))
  const { data: hc } = await db.from("hour_credits").select("amount_paid, stripe_payment_id")
    .gte("created_at", from).lt("created_at", to).not("stripe_payment_id", "is", null)
  const packs = (hc ?? []) as { amount_paid: number | null }[]
  const { data: bk } = await db.from("bookings").select("total").in("status", ["confirmed", "completed"])
    .gte("created_at", from).lt("created_at", to)
  const books = (bk ?? []) as { total: number | null }[]
  return {
    giftCount: sold.length, giftFace: sold.reduce((a, g) => a + Number(g.original_amount || 0), 0),
    packCount: packs.length, packPaid: packs.reduce((a, p) => a + Number(p.amount_paid || 0), 0),
    bookingCount: books.length, bookingTotal: books.reduce((a, b) => a + Number(b.total || 0), 0),
  }
}

/** Builds the wrap-up for an ended campaign: what the sale did, against the same stretch of time just before it. */
export async function buildWrapup(db: Db, c: CampaignRow): Promise<{ text: string; [k: string]: unknown }> {
  const start = c.starts_at
  const end = c.ended_early_at ?? c.ends_at
  const len = new Date(end).getTime() - new Date(start).getTime()
  const before = new Date(new Date(start).getTime() - len).toISOString()
  const during = await windowStats(db, start, end)
  const prior = await windowStats(db, before, start)

  const { data: sb } = await db.from("bookings").select("total, promo_discount, status").eq("campaign_id", c.id)
  const saleBookings = ((sb ?? []) as { total: number; promo_discount: number; status: string }[]).filter((b) => ["confirmed", "completed"].includes(b.status))
  const { data: bc } = await db.from("gift_cards").select("original_amount").eq("campaign_id", c.id)
  const bonusCards = (bc ?? []) as { original_amount: number }[]
  const { data: hb } = await db.from("hour_credits").select("hours, amount_paid").eq("campaign_id", c.id)
  const salePacks = (hb ?? []) as { hours: number; amount_paid: number }[]

  const days = Math.max(1, Math.round(len / 86400000))
  const lines = [
    `${c.name} wrap-up (${days} day${days === 1 ? "" : "s"}, ended ${endsWord(end)}${c.ended_early_at ? ", ended early" : ""})`,
    `Sale bookings: ${saleBookings.length}, paid ${money(saleBookings.reduce((a, b) => a + Number(b.total || 0), 0))}, discount given ${money(saleBookings.reduce((a, b) => a + Number(b.promo_discount || 0), 0))}.`,
    `Bonus gift cards issued: ${bonusCards.length} (${money(bonusCards.reduce((a, b) => a + Number(b.original_amount || 0), 0))} of bonus value).`,
    `Sale hour packs: ${salePacks.length} (${money(salePacks.reduce((a, b) => a + Number(b.amount_paid || 0), 0))}).`,
    `During vs the ${days} days before:`,
    `  Bookings made: ${during.bookingCount} vs ${prior.bookingCount} (${money(during.bookingTotal)} vs ${money(prior.bookingTotal)})`,
    `  Gift cards sold: ${during.giftCount} vs ${prior.giftCount} (${money(during.giftFace)} vs ${money(prior.giftFace)} face value)`,
    `  Hour packs sold: ${during.packCount} vs ${prior.packCount} (${money(during.packPaid)} vs ${money(prior.packPaid)})`,
    "Amounts are from our booking records; Stripe is the final word on money collected.",
  ]
  return { text: lines.join("\n"), during, prior, saleBookings: saleBookings.length, bonusCards: bonusCards.length, salePacks: salePacks.length }
}

/**
 * Daily (events-daily cron): wrap up campaigns that ended, once each, and give
 * Jerrod a heads-up the day before a live sale ends (the "ends soon" email and
 * text are ready in Admin > Campaigns, waiting for his yes).
 */
export async function runCampaignHousekeeping(db: Db): Promise<{ wrapped: number; headsUp: number }> {
  const now = new Date()
  let wrapped = 0
  let headsUp = 0
  const base = () => db.from("campaigns").select("*").eq("is_template", false).is("wrapup_sent_at", null).neq("kind", "league")
  const { data: early } = await base().not("ended_early_at", "is", null).limit(10)
  const { data: timedOut } = await base().eq("armed", true).lte("ends_at", now.toISOString()).limit(10)
  const ended = [...((early ?? []) as CampaignRow[]), ...((timedOut ?? []) as CampaignRow[])]
  for (const c of ended) {
    const { data: claimed } = await db.from("campaigns").update({ wrapup_sent_at: now.toISOString() }).eq("id", c.id).is("wrapup_sent_at", null).select("id")
    if (!claimed?.length) continue
    const w = await buildWrapup(db, c)
    await db.from("campaigns").update({ wrapup: w }).eq("id", c.id)
    // A preview-only run was a test; record the report, don't text it.
    if (!(c.settings as { previewOnly?: boolean })?.previewOnly) {
      await notifyOwner(`${w.text}\nDetails: tee365.org/admin/campaigns/${c.id}`)
    }
    await logEvent(db, "campaign-wrapup", `id=${c.id} name=${c.name}`)
    wrapped++
  }
  // Ending within the next 36 hours: one heads-up, keyed in campaign_flags so it never repeats.
  const soon = new Date(now.getTime() + 36 * 3600000).toISOString()
  const { data: ending } = await db.from("campaigns").select("id, name, ends_at, kind, settings").eq("armed", true).eq("is_template", false)
    .is("ended_early_at", null).neq("kind", "league").lte("starts_at", now.toISOString()).gt("ends_at", now.toISOString()).lte("ends_at", soon)
  for (const c of (ending ?? []) as { id: string; name: string; ends_at: string; kind: string; settings: { previewOnly?: boolean } | null }[]) {
    if (c.kind !== "sale" || c.settings?.previewOnly) continue
    const { error } = await db.from("campaign_flags").insert({ campaign: `campaign-endsoon-${c.id}` })
    if (error) continue
    await notifyOwner(`${c.name} ends ${endsWord(c.ends_at)}. An "ends soon" email and text are ready if you want them: tee365.org/admin/campaigns/${c.id}`)
    headsUp++
  }
  return { wrapped, headsUp }
}
