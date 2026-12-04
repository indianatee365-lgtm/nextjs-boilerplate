import { getLiveCampaigns } from "./server"
import { describeSale, endsWord, type CampaignRow } from "./rules"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"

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

export function todayLine(now: Date = new Date()): string {
  return `Today's date: ${now.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "America/Indiana/Indianapolis" })}`
}

/**
 * Brings the live phone agent up to date: today's date line and the
 * "Happening now" block. PATCHes only when something changed. Called by the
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
