import { getLiveCampaigns } from "./server"
import { describeSale, endsWord, type CampaignRow } from "./rules"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"
import { createServiceClient } from "@/lib/supabase/server"
import { getSeasonType, PREMIUM_START_HOUR, PREMIUM_END_HOUR } from "@/lib/pricing/engine"

const VAPI_BASE = "https://api.vapi.ai"
const BEGIN = "HAPPENING NOW (updated automatically every 15 minutes. This is the ONLY source for sales, promotions, specials and notices.)"
const END = "END HAPPENING NOW"

/**
 * Text for the phone agent's "Happening now" block, from live campaigns
 * (Admin > Campaigns). When nothing is live it says so plainly, so she never
 * invents a sale or keeps one going after it ends.
 */
export function happeningNowBlock(live: CampaignRow[]): string {
  const lines: string[] = [BEGIN]
  const shown = live.filter((c) => c.kind === "sale" || c.kind === "notice")
  if (!shown.length) {
    lines.push("- Nothing special is running. There is no sale, promotion, discount, gift card deal or hour pack deal right now. Never invent one, and never promise one is coming.")
  } else {
    for (const c of shown) {
      const what = c.phone_text?.trim() || describeSale(c, HOUR_PACKS).join("; ")
      lines.push(`- ${c.kind === "sale" ? "SALE" : "NOTICE"}: ${c.name}, through ${endsWord(c.ends_at)}. ${what}`.trim())
    }
    if (shown.some((c) => c.kind === "sale")) {
      lines.push("- Mention a sale whenever a caller asks about prices, booking, gift cards or hour packs. Do not open the call with it. Only the sales listed here exist; anything else is not on sale.")
    }
  }
  lines.push(END)
  return lines.join("\n")
}

/** Swap the block into the prompt (insert it after the date line the first time). */
export function withHappeningNow(prompt: string, block: string): string {
  const a = prompt.indexOf(BEGIN.slice(0, 13))
  const b = prompt.indexOf(END)
  if (a >= 0 && b > a) return prompt.slice(0, a) + block + prompt.slice(b + END.length)
  const m = prompt.match(/Today's date: .+/)
  if (!m || m.index == null) throw new Error("date line not found")
  const at = m.index + m[0].length
  return prompt.slice(0, at) + "\n\n" + block + prompt.slice(at)
}

const RATES_BEGIN = "BAY RATES (updated automatically from Admin > Pricing. These are the current regular prices; never use any other number.)"
const RATES_END = "END BAY RATES"
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]

function under100(n: number): string {
  if (n < 20) return ONES[n]
  return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "")
}

function intWords(n: number): string {
  if (n < 100) return under100(n)
  const h = Math.floor(n / 100)
  return `${ONES[h]} hundred${n % 100 ? " " + under100(n % 100) : ""}`
}

/**
 * Dollar amount in words for the voice agent. Digits got read wrong:
 * "$40 to $50" came out as "4050 dollars" on a live call (2026-12-26).
 */
export function dollarWords(amount: number): string {
  const whole = Math.floor(amount)
  const cents = Math.round((amount - whole) * 100)
  if (!cents) return `${intWords(whole)} dollars`
  return `${intWords(whole)} dollars and ${intWords(cents)} cents`
}

export type RateRow = { season_type: string; day_type: string; time_type: string; price_per_hour: number | string }

/** Prompt block with the current season's regular rates, read live from pricing_rules. */
export function ratesBlock(rows: RateRow[], now: Date = new Date()): string {
  const season = getSeasonType(now)
  const get = (d: string, t: string) => {
    const r = rows.find((x) => x.season_type === season && x.day_type === d && x.time_type === t)
    return r ? Number(r.price_per_hour) : 0
  }
  const wd = [get("weekday", "non_premium"), get("weekday", "premium")]
  const we = [get("weekend", "non_premium"), get("weekend", "premium")]
  if ([...wd, ...we].some((n) => !n)) {
    return [RATES_BEGIN, "- Rates could not be loaded. For any price question call get_bay_price.", RATES_END].join("\n")
  }
  const all = [...wd, ...we]
  const lo = Math.min(...all)
  const hi = Math.max(...all)
  const hr = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 || h === 24 ? "AM" : "PM"}`
  return [
    RATES_BEGIN,
    `- Current ${season === "on" ? "winter" : "summer"} rates, per bay per hour, up to 4 players:`,
    `- Weekdays (Monday to Friday): ${dollarWords(wd[0])} off-peak, ${dollarWords(wd[1])} prime time.`,
    `- Weekends (Saturday and Sunday): ${dollarWords(we[0])} off-peak, ${dollarWords(we[1])} prime time.`,
    `- Prime time is ${hr(PREMIUM_START_HOUR)} to ${hr(PREMIUM_END_HOUR)}; every other hour is off-peak.`,
    `- In one breath: ${lo === hi ? dollarWords(lo) : `${dollarWords(lo)} to ${dollarWords(hi)}`} an hour.`,
    "- Member and veteran discounts come off at checkout. A sale, if any, is in HAPPENING NOW.",
    RATES_END,
  ].join("\n")
}

/** Swap the rates block in (insert it after HAPPENING NOW the first time). */
export function withRates(prompt: string, block: string): string {
  const a = prompt.indexOf(RATES_BEGIN.slice(0, 9))
  const b = prompt.indexOf(RATES_END)
  if (a >= 0 && b > a) return prompt.slice(0, a) + block + prompt.slice(b + RATES_END.length)
  const e = prompt.indexOf(END)
  if (e < 0) throw new Error("happening now block not found")
  const at = e + END.length
  return prompt.slice(0, at) + "\n\n" + block + prompt.slice(at)
}

async function loadRates(): Promise<RateRow[]> {
  const sc = await createServiceClient()
  const { data, error } = await sc.from("pricing_rules").select("season_type, day_type, time_type, price_per_hour")
  if (error) throw new Error("pricing_rules read failed")
  return (data ?? []) as RateRow[]
}

export function todayLine(now: Date = new Date()): string {
  return `Today's date: ${now.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "America/Indiana/Indianapolis" })}`
}

/**
 * Brings the live phone agent up to date: today's date line, the
 * "Happening now" block and the "Bay rates" block (pricing_rules). PATCHes only when something changed. Called by the
 * refresh cron and right after a campaign is switched on, edited or ended.
 */
export async function syncPhoneAgent(): Promise<{ ok: boolean; changed?: boolean; error?: string }> {
  const apiKey = process.env.VAPI_API_KEY
  const agentId = process.env.VAPI_AGENT_ID
  if (!apiKey || !agentId) return { ok: false, error: "VAPI_API_KEY or VAPI_AGENT_ID not configured" }
  const getRes = await fetch(`${VAPI_BASE}/assistant/${agentId}`, { headers: { Authorization: `Bearer ${apiKey}` }, cache: "no-store" })
  if (!getRes.ok) return { ok: false, error: `fetch agent ${getRes.status}` }
  const agent = await getRes.json()
  const messages: { role: string; content: string }[] = agent?.model?.messages ?? []
  const sys = messages.find((m) => m.role === "system")
  if (!sys || !/Today's date: .+/.test(sys.content)) return { ok: false, error: "date line not found, refusing to touch the prompt blind" }

  let next = sys.content.replace(/Today's date: .+/, todayLine())
  next = withHappeningNow(next, happeningNowBlock(await getLiveCampaigns()))
  let rates: RateRow[]
  try {
    rates = await loadRates()
  } catch {
    return { ok: false, error: "could not read pricing_rules, prompt left as is" }
  }
  next = withRates(next, ratesBlock(rates))
  if (next === sys.content) return { ok: true, changed: false }

  const updated = messages.map((m) => (m.role === "system" ? { ...m, content: next } : m))
  const patch = await fetch(`${VAPI_BASE}/assistant/${agentId}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: { ...agent.model, messages: updated } }),
  })
  if (!patch.ok) return { ok: false, error: `Vapi update failed ${patch.status}: ${(await patch.text()).slice(0, 200)}` }
  return { ok: true, changed: true }
}
