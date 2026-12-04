import { getPricingContext } from "@/lib/pricing/engine"
import { easternWallToUtc } from "@/lib/events"

/**
 * Base price for an event quote: every bay at the normal list rate, with each
 * half hour priced at ITS OWN rate (so 2pm to 8pm is part off-peak, part
 * premium). Regular bookings charge the start time's rate for the whole
 * booking; for a long event this is the fairer number to quote from. No
 * member or veteran discounts: it's the list-price base for a quote.
 *
 * bufferMinutes (2026-12-04, Jerrod): an event also blocks every bay for
 * EVENT_BUFFER_MIN before (setup) and after (teardown), time that can't be
 * sold. When given, those stretches are priced the same way, as their own
 * lines, so the quote covers the full time the bays are held.
 */
export interface QuoteLine { from: string; to: string; label: string; rate: number; hours: number; bays: number; amount: number }
export interface Quote { lines: QuoteLine[]; total: number; perBay: number; hours: number; bays: number; bufferMinutes: number }

const TZ = "America/Indiana/Indianapolis"
const hm = (d: Date) => d.toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).replace(":00", "")
const LABEL: Record<string, string> = {
  "on|weekend|premium": "Weekend premium", "on|weekend|non_premium": "Weekend daytime",
  "on|weekday|premium": "Weekday premium", "on|weekday|non_premium": "Weekday daytime",
  "off|weekend|premium": "Off-season weekend premium", "off|weekend|non_premium": "Off-season weekend",
  "off|weekday|premium": "Off-season weekday premium", "off|weekday|non_premium": "Off-season weekday",
}

/** Price [start, start + minutes) in half-hour steps, merging runs at the same rate. */
function priceSpan(rules: Record<string, number>, start: Date, minutes: number, bays: number, prefix: string): QuoteLine[] {
  const lines: QuoteLine[] = []
  for (let t = 0; t < minutes; t += 30) {
    const at = new Date(start.getTime() + t * 60000)
    const c = getPricingContext(at)
    const key = `${c.seasonType}|${c.dayType}|${c.timeType}`
    const rate = rules[key] ?? 0
    const step = Math.min(30, minutes - t) / 60
    const label = prefix + (LABEL[key] ?? key)
    const last = lines[lines.length - 1]
    const end = new Date(at.getTime() + step * 3600000)
    if (last && last.rate === rate && last.label === label) { last.hours += step; last.to = hm(end) }
    else lines.push({ from: hm(at), to: hm(end), label, rate, hours: step, bays, amount: 0 })
  }
  for (const l of lines) l.amount = Math.round(l.rate * l.hours * bays * 100) / 100
  return lines
}

/** rules: "season|day|time" -> price per hour. Pure, for testing. */
export function quoteFor(rules: Record<string, number>, dateKey: string, startMinutes: number, durationMinutes: number, bays: number, bufferMinutes = 0): Quote {
  const start = easternWallToUtc(dateKey, startMinutes)
  const end = new Date(start.getTime() + durationMinutes * 60000)
  const buf = Math.max(0, Math.round(bufferMinutes))
  const lines: QuoteLine[] = [
    ...(buf ? priceSpan(rules, new Date(start.getTime() - buf * 60000), buf, bays, "Setup, ") : []),
    ...priceSpan(rules, start, durationMinutes, bays, ""),
    ...(buf ? priceSpan(rules, end, buf, bays, "Teardown, ") : []),
  ]
  const total = Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100
  return { lines, total, perBay: bays ? Math.round((total / bays) * 100) / 100 : 0, hours: durationMinutes / 60, bays, bufferMinutes: buf }
}
