/**
 * Prepaid hour packs (Jerrod, 2026-11-20). Safe to import in the browser:
 * prices and rules only. Fulfillment lives in ./fulfill.ts.
 * Sale prices come only from Admin > Sales (lib/campaigns/packs.ts).
 */
export const HOUR_PACKS = [
  { id: "5h", hours: 5, priceCents: 17500 },
  { id: "10h", hours: 10, priceCents: 32500 },
] as const
export type HourPack = (typeof HOUR_PACKS)[number]
export type HourPackId = HourPack["id"]
export const HOUR_PACK_VALID_MONTHS = 6

// Fallback winter (on-season) hourly rates, only used if pricing_rules can't be
// read. The real numbers come from pricing_rules via ./rates.ts (2026-12-01),
// so changing a price in /admin/pricing moves the "save up to" and crossed-out
// rates on every hour pack display within a few minutes.
export const REGULAR_RATE_LOW = 35
export const REGULAR_RATE_HIGH = 50

export interface RegularRates { low: number; high: number }
export const FALLBACK_RATES: RegularRates = { low: REGULAR_RATE_LOW, high: REGULAR_RATE_HIGH }

/** What the pack costs right now (the server charges this). */
export function packPriceCents(pack: { priceCents: number }): number {
  return pack.priceCents
}

/**
 * What packs cost right now, from a live campaign sale (lib/campaigns/packs.ts).
 * Built on the server and passed to pages; safe in the browser.
 */
export interface PackOffers {
  /** Sale name, or null when no pack sale is live. */
  name: string | null
  /** Last day of the sale, in words. */
  ends: string
  /** Sale price per pack id, only for packs whose price is reduced. */
  prices: Record<string, number>
  /** Extra hours per pack id. */
  bonus: Record<string, number>
}
export const NO_PACK_OFFERS: PackOffers = { name: null, ends: "", prices: {}, bonus: {} }

export function offerPriceCents(pack: { id: string; priceCents: number }, o: PackOffers): number {
  return o.prices[pack.id] ?? pack.priceCents
}

/** Most a pack saves against the top winter rate, counting any bonus hours. */
export function offerSavings(pack: { id: string; hours: number; priceCents: number }, o: PackOffers, rateHigh: number): number {
  return Math.max(0, Math.round((pack.hours + (o.bonus[pack.id] ?? 0)) * rateHigh - offerPriceCents(pack, o) / 100))
}

export function findPack(id: string) {
  return HOUR_PACKS.find((p) => p.id === id) ?? null
}

export function packExpiry(from: Date = new Date()): Date {
  const d = new Date(from)
  d.setMonth(d.getMonth() + HOUR_PACK_VALID_MONTHS)
  return d
}
