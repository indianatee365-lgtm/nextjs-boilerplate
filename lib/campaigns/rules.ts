/**
 * Campaigns (Jerrod 2026-12-03): sales, notices and league seasons that go
 * live everywhere at once and turn themselves off on their end date.
 *
 * Safe to import in the browser: types and pure rules only. Loading from the
 * database is in ./server.ts. Checkout (lib/bookings/create.ts, the gift card
 * and hour pack payment intents) re-checks every rule on the server, so a
 * page left open past the end of a sale can never be charged the sale price.
 */

export type CampaignKind = "sale" | "notice" | "league"
export type Audience = "everyone" | "members" | "new" | "lapsed"

export type BayMode = "percent" | "per_hour" | "per_booking" | "flat_rate" | "free_hours"
export interface BaySale {
  on: boolean
  mode: BayMode
  /** percent: % off. per_hour / per_booking: dollars off. flat_rate: the sale hourly rate. */
  value: number
  /** free_hours: book buyHours + freeHours, pay for buyHours. */
  buyHours?: number
  freeHours?: number
  /** Weekdays it applies to, 0 = Sunday. Empty or missing = every day. */
  days?: number[]
  /** Start hours it applies to, Eastern, 0-24. fromHour inclusive, toHour exclusive. */
  fromHour?: number | null
  toHour?: number | null
  /** Session dates it applies to (YYYY-MM-DD, Eastern), separate from when the sale runs. */
  sessionsFrom?: string | null
  sessionsTo?: string | null
}

export interface GiftCardSale {
  on: boolean
  mode: "percent" | "bonus"
  percent?: number
  /** bonus: bonusAmount dollars for every bonusPer dollars bought. */
  bonusPer?: number
  bonusAmount?: number
  /** When the bonus card can be used (YYYY-MM-DD, Eastern) and on which weekdays. */
  bonusValidFrom?: string | null
  bonusValidTo?: string | null
  bonusDays?: number[]
}

export interface HourPackSale {
  on: boolean
  mode: "percent" | "prices" | "bonus_hours"
  percent?: number
  /** prices: sale price in dollars per pack id ("5h", "10h"). */
  prices?: Record<string, number>
  /** bonus_hours: extra hours per pack id. */
  bonusHours?: Record<string, number>
}

export interface SaleSettings {
  audience: Audience
  /** lapsed: no booking in this many days. */
  lapsedDays?: number | null
  /** Bay time only: the sale needs this code in the coupon box (a linked coupon). */
  code?: string | null
  /** Bay time: how many sale bookings one customer can make, and in total. */
  perCustomerLimit?: number | null
  totalLimit?: number | null
  bay?: BaySale
  giftCards?: GiftCardSale
  hourPacks?: HourPackSale
}

export interface CampaignRow {
  id: string
  kind: CampaignKind
  name: string
  armed: boolean
  starts_at: string
  ends_at: string
  ended_early_at: string | null
  settings: SaleSettings | Record<string, unknown>
  banner_text: string | null
  band_title: string | null
  band_body: string | null
  phone_text: string | null
  link_path: string | null
  is_template: boolean
  announce_email_id: string | null
  reminder_email_id: string | null
  announce_sms_text: string | null
  announce_sms_sent_at: string | null
  reminder_sms_text: string | null
  reminder_sms_sent_at: string | null
  wrapup: Record<string, unknown> | null
  wrapup_sent_at: string | null
  created_at: string
  updated_at: string
}

const TZ = "America/Indiana/Indianapolis"
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/** Live = switched on, not ended early, and now is inside its dates. */
export function isLive(c: Pick<CampaignRow, "armed" | "ended_early_at" | "starts_at" | "ends_at" | "is_template">, at: Date = new Date()): boolean {
  if (!c.armed || c.ended_early_at || c.is_template) return false
  return at >= new Date(c.starts_at) && at < new Date(c.ends_at)
}

export type CampaignState = "draft" | "scheduled" | "live" | "ended" | "template"
export function campaignState(c: CampaignRow, at: Date = new Date()): CampaignState {
  if (c.is_template) return "template"
  if (c.ended_early_at || at >= new Date(c.ends_at)) return c.armed || c.ended_early_at ? "ended" : "draft"
  if (!c.armed) return "draft"
  return at < new Date(c.starts_at) ? "scheduled" : "live"
}

export function easternParts(d: Date): { dateKey: string; weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false, weekday: "short",
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  return {
    dateKey: `${get("year")}-${get("month")}-${get("day")}`,
    weekday: DAY_SHORT.indexOf(get("weekday")),
    hour: parseInt(get("hour"), 10) % 24,
  }
}

export function saleSettings(c: Pick<CampaignRow, "kind" | "settings">): SaleSettings | null {
  if (c.kind !== "sale") return null
  const s = c.settings as SaleSettings
  return { ...s, audience: s.audience ?? "everyone" }
}

export interface BayDiscount {
  /** Percent off the paid hours. */
  percent: number
  /** Dollars off (after the percent part), capped at what is being paid. */
  fixed: number
  /** For display: the sale hourly rate, when the sale works out to one. */
  salePricePerHour: number | null
}

/** Does the bay-time part of a sale apply to this slot, and how much is it worth? */
export function bayDiscount(bay: BaySale | undefined, startsAt: Date, durationMinutes: number, pricePerHour: number): BayDiscount | null {
  if (!bay?.on || !(pricePerHour > 0)) return null
  const p = easternParts(startsAt)
  if (bay.sessionsFrom && p.dateKey < bay.sessionsFrom) return null
  if (bay.sessionsTo && p.dateKey > bay.sessionsTo) return null
  if (bay.days?.length && !bay.days.includes(p.weekday)) return null
  if (bay.fromHour != null && p.hour < bay.fromHour) return null
  if (bay.toHour != null && p.hour >= bay.toHour) return null
  const hours = durationMinutes / 60
  const v = Number(bay.value) || 0
  switch (bay.mode) {
    case "percent":
      if (v <= 0 || v > 100) return null
      return { percent: v, fixed: 0, salePricePerHour: round2(pricePerHour * (1 - v / 100)) }
    case "per_hour": {
      const off = Math.min(v, pricePerHour)
      if (off <= 0) return null
      return { percent: 0, fixed: round2(off * hours), salePricePerHour: round2(pricePerHour - off) }
    }
    case "per_booking":
      if (v <= 0) return null
      return { percent: 0, fixed: round2(Math.min(v, pricePerHour * hours)), salePricePerHour: null }
    case "flat_rate":
      if (v <= 0 || v >= pricePerHour) return null
      return { percent: 0, fixed: round2((pricePerHour - v) * hours), salePricePerHour: v }
    case "free_hours": {
      const buy = Number(bay.buyHours) || 0
      const free = Number(bay.freeHours) || 0
      if (buy <= 0 || free <= 0 || hours < buy + free) return null
      return { percent: 0, fixed: round2(free * pricePerHour), salePricePerHour: null }
    }
  }
  return null
}

/** Gift cards: what to charge for a card of this face value. */
export function giftCardChargeCents(g: GiftCardSale | undefined, faceCents: number): number {
  if (g?.on && g.mode === "percent" && (g.percent ?? 0) > 0 && (g.percent ?? 0) < 100) {
    return Math.round(faceCents * (1 - (g.percent as number) / 100))
  }
  return faceCents
}

/** Gift cards: the bonus card (in dollars) that comes with a card of this face value. */
export function giftCardBonus(g: GiftCardSale | undefined, faceDollars: number): number {
  if (!g?.on || g.mode !== "bonus") return 0
  const per = Number(g.bonusPer) || 0
  const amt = Number(g.bonusAmount) || 0
  if (per <= 0 || amt <= 0) return 0
  return Math.floor(faceDollars / per) * amt
}

/** Hour packs: sale price for a pack, or null when the sale doesn't change its price. */
export function packSalePriceCents(h: HourPackSale | undefined, pack: { id: string; priceCents: number }): number | null {
  if (!h?.on) return null
  if (h.mode === "percent" && (h.percent ?? 0) > 0 && (h.percent ?? 0) < 100) return Math.round(pack.priceCents * (1 - (h.percent as number) / 100))
  if (h.mode === "prices") {
    const d = Number(h.prices?.[pack.id])
    if (d > 0 && d * 100 < pack.priceCents) return Math.round(d * 100)
  }
  return null
}

export function packBonusHours(h: HourPackSale | undefined, packId: string): number {
  if (!h?.on || h.mode !== "bonus_hours") return 0
  const n = Number(h.bonusHours?.[packId])
  return n > 0 ? n : 0
}

// ---------- words (banner, phone agent, admin preview) ----------

function round2(n: number): number {
  return Math.round(n * 100) / 100
}
function money(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`
}
export function hourWord(h: number): string {
  if (h === 0 || h === 24) return "midnight"
  if (h === 12) return "noon"
  return `${h % 12} ${h < 12 ? "AM" : "PM"}`
}
export function dateWord(key: string): string {
  return new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
}
export function endsWord(endsAt: string): string {
  // ends_at is exclusive (e.g. midnight starting the next day); name the last day.
  const last = new Date(new Date(endsAt).getTime() - 60 * 1000)
  return last.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: TZ })
}
function daysWord(days?: number[]): string {
  if (!days?.length || days.length === 7) return ""
  const sorted = [...days].sort()
  if (sorted.join() === "1,2,3,4,5") return "weekdays"
  if (sorted.join() === "0,6") return "weekends"
  if (sorted.join() === "1,2,3,4") return "Monday to Thursday"
  return sorted.map((d) => DAY_NAMES[d]).join(", ")
}

export function describeBay(b: BaySale): string {
  const v = Number(b.value) || 0
  let what = ""
  switch (b.mode) {
    case "percent": what = `${v}% off bay time`; break
    case "per_hour": what = `${money(v)} off every hour of bay time`; break
    case "per_booking": what = `${money(v)} off any booking`; break
    case "flat_rate": what = `bay time for ${money(v)} an hour`; break
    case "free_hours": what = `book ${(b.buyHours ?? 0) + (b.freeHours ?? 0)} hours, pay for ${b.buyHours ?? 0}`; break
  }
  const when: string[] = []
  const dw = daysWord(b.days)
  if (dw) when.push(dw)
  if (b.fromHour != null && b.toHour != null) when.push(`${hourWord(b.fromHour)} to ${hourWord(b.toHour)}`)
  else if (b.toHour != null) when.push(`before ${hourWord(b.toHour)}`)
  else if (b.fromHour != null) when.push(`from ${hourWord(b.fromHour)}`)
  if (b.sessionsFrom || b.sessionsTo) {
    when.push(`for sessions ${b.sessionsFrom ? dateWord(b.sessionsFrom) : "now"} to ${b.sessionsTo ? dateWord(b.sessionsTo) : "the end of the sale"}`)
  }
  return when.length ? `${what}, ${when.join(", ")}` : what
}

export function describeGift(g: GiftCardSale): string {
  if (g.mode === "percent") return `${g.percent}% off gift cards (a $100 card costs ${money(100 * (1 - (g.percent ?? 0) / 100))})`
  const rules: string[] = []
  if (g.bonusValidFrom || g.bonusValidTo) rules.push(`good ${g.bonusValidFrom ? dateWord(g.bonusValidFrom) : "now"} to ${g.bonusValidTo ? dateWord(g.bonusValidTo) : "any time"}`)
  const dw = daysWord(g.bonusDays)
  if (dw) rules.push(dw)
  return `a ${money(Number(g.bonusAmount) || 0)} bonus card for every ${money(Number(g.bonusPer) || 0)} in gift cards` + (rules.length ? ` (bonus card ${rules.join(", ")})` : "")
}

export function describePacks(h: HourPackSale, packs: readonly { id: string; hours: number; priceCents: number }[]): string {
  if (h.mode === "percent") return `${h.percent}% off hour packs`
  if (h.mode === "prices") {
    return "hour packs on sale: " + packs.map((p) => {
      const s = packSalePriceCents(h, p)
      return s ? `${p.hours} hours for ${money(s / 100)} (normally ${money(p.priceCents / 100)})` : null
    }).filter(Boolean).join(", ")
  }
  return "bonus hours with hour packs: " + packs.map((p) => {
    const b = packBonusHours(h, p.id)
    return b ? `${p.hours}-hour pack comes with ${b} extra` : null
  }).filter(Boolean).join(", ")
}

export function describeAudience(s: SaleSettings): string {
  const who = s.audience === "members" ? "members only"
    : s.audience === "new" ? "first-time customers only"
    : s.audience === "lapsed" ? `customers who haven't booked in ${s.lapsedDays ?? 60} days`
    : ""
  const parts = [who, s.code ? `with code ${s.code}` : ""].filter(Boolean)
  return parts.join(", ")
}

/** Plain-English summary, used for the phone agent and the admin preview. */
export function describeSale(c: Pick<CampaignRow, "kind" | "settings" | "ends_at">, packs: readonly { id: string; hours: number; priceCents: number }[] = []): string[] {
  const s = saleSettings(c)
  if (!s) return []
  const lines: string[] = []
  const aud = describeAudience(s)
  if (s.bay?.on) lines.push(describeBay(s.bay) + (aud ? ` (${aud})` : ""))
  if (s.giftCards?.on) lines.push(describeGift(s.giftCards))
  if (s.hourPacks?.on) lines.push(describePacks(s.hourPacks, packs))
  return lines
}
