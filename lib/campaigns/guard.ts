import { ON_SEASON_MONTHS } from "../pricing/engine"
import { HOUR_PACKS } from "../hour-packs/packs"
import type { SaleSettings } from "./rules"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

/** Above this, a sale needs the "Yes, I mean it" tick. */
export const BIG_DISCOUNT = 0.4
/** Dollar-off, flat-rate and free-hour deals can never take off more than this. */
export const MAX_DOLLAR_DISCOUNT = 0.5

function pct(n: number): string {
  return `${Math.round(n * 100)}%`
}

/** Regular hourly rates the sale could apply to: only the seasons inside its session dates, or every season. */
async function regularRates(db: Db, s: SaleSettings): Promise<{ low: number; high: number } | null> {
  const { data } = await db.from("pricing_rules").select("season_type, price_per_hour")
  const rows = ((data ?? []) as { season_type: string; price_per_hour: number | string }[])
    .map((r) => ({ season: r.season_type, price: Number(r.price_per_hour) })).filter((r) => r.price > 0)
  if (!rows.length) return null
  let seasons: Set<string> | null = null
  const from = s.bay?.sessionsFrom
  const to = s.bay?.sessionsTo
  if (from && to && from <= to) {
    seasons = new Set()
    const d = new Date(from + "T12:00:00Z")
    const end = new Date(to + "T12:00:00Z")
    for (let i = 0; d <= end && i < 400; i++, d.setUTCDate(d.getUTCDate() + 1)) {
      seasons.add(ON_SEASON_MONTHS.includes(d.getUTCMonth() + 1) ? "on" : "off")
    }
  }
  const use = seasons ? rows.filter((r) => seasons!.has(r.season)) : rows
  const prices = (use.length ? use : rows).map((r) => r.price)
  return { low: Math.min(...prices), high: Math.max(...prices) }
}

/**
 * Typo guards (Jerrod 2026-12-04). Hard limits on dollar deals, and a list of
 * anything deeper than 40% off that needs the "Yes, I mean it" tick.
 * Worst case is measured against the cheapest regular rate the sale can hit.
 */
export async function saleGuards(db: Db, s: SaleSettings): Promise<{ errors: string[]; big: string[] }> {
  const errors: string[] = []
  const big: string[] = []
  const b = s.bay
  if (b?.on) {
    const rates = await regularRates(db, s)
    const v = Number(b.value) || 0
    if (!rates) {
      if (b.mode !== "percent") errors.push("Couldn't read regular prices to check the bay deal. Try again.")
    } else {
      let worst = 0
      let hard = false
      switch (b.mode) {
        case "percent": worst = v / 100; break
        case "per_hour": worst = v / rates.low; hard = true; break
        case "per_booking": worst = v / rates.low; hard = true; break // a 1-hour booking at the cheapest rate
        case "flat_rate":
          if (v >= rates.high) errors.push(`Flat sale rate $${v} isn't below any regular rate (highest is $${rates.high}).`)
          // Deepest cut is on the most expensive slot.
          worst = v < rates.high ? (rates.high - v) / rates.high : 0; hard = true
          break
        case "free_hours": {
          const buy = Number(b.buyHours) || 0
          const free = Number(b.freeHours) || 0
          worst = buy + free > 0 ? free / (buy + free) : 0; hard = true
          break
        }
      }
      if (hard && worst > MAX_DOLLAR_DISCOUNT) {
        errors.push(`Bay deal takes up to ${pct(Math.min(worst, 1))} off the regular price ($${rates.low} to $${rates.high} an hour). Dollar, flat-rate and free-hour deals are capped at half price.`)
      } else if (worst > BIG_DISCOUNT) {
        big.push(`bay time up to ${pct(worst)} off`)
      }
    }
  }
  const g = s.giftCards
  if (g?.on) {
    if (g.mode === "percent" && (g.percent ?? 0) / 100 > BIG_DISCOUNT) big.push(`gift cards ${g.percent}% off`)
    if (g.mode === "bonus" && (g.bonusPer ?? 0) > 0) {
      const r = (g.bonusAmount ?? 0) / (g.bonusPer as number)
      if (r > MAX_DOLLAR_DISCOUNT) errors.push(`Gift card bonus of $${g.bonusAmount} for every $${g.bonusPer} is more than half. Capped at 50%.`)
      else if (r > BIG_DISCOUNT) big.push(`gift card bonus ${pct(r)}`)
    }
  }
  const h = s.hourPacks
  if (h?.on) {
    if (h.mode === "percent" && (h.percent ?? 0) / 100 > BIG_DISCOUNT) big.push(`hour packs ${h.percent}% off`)
    for (const p of HOUR_PACKS) {
      const regular = p.priceCents / 100
      if (h.mode === "prices") {
        const sale = Number(h.prices?.[p.id] ?? 0)
        if (sale > 0 && sale >= regular) errors.push(`${p.hours}-hour pack sale price $${sale} isn't below the regular $${regular}.`)
        else if (sale > 0 && (regular - sale) / regular > MAX_DOLLAR_DISCOUNT) errors.push(`${p.hours}-hour pack at $${sale} is more than half off the regular $${regular}.`)
        else if (sale > 0 && (regular - sale) / regular > BIG_DISCOUNT) big.push(`${p.hours}-hour pack ${pct((regular - sale) / regular)} off`)
      }
      if (h.mode === "bonus_hours") {
        const extra = Number(h.bonusHours?.[p.id] ?? 0)
        if (extra / p.hours > MAX_DOLLAR_DISCOUNT) errors.push(`${extra} bonus hours on the ${p.hours}-hour pack is more than half again. Capped at 50%.`)
        else if (extra / p.hours > BIG_DISCOUNT) big.push(`${p.hours}-hour pack +${extra} hours`)
      }
    }
  }
  return { errors, big }
}

/** Every guard message, with the big-discount ones only when the tick is missing. */
export async function guardIssues(db: Db, s: SaleSettings | null): Promise<string[]> {
  if (!s) return []
  const { errors, big } = await saleGuards(db, s)
  const bigOk = Boolean((s as { bigOk?: boolean }).bigOk)
  return big.length && !bigOk
    ? [...errors, `Over 40% off (${big.join(", ")}): tick "Yes, I mean it" to allow it.`]
    : errors
}
