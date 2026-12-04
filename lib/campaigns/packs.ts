import { HOUR_PACKS, NO_PACK_OFFERS, packSaleLive, type PackOffers } from "@/lib/hour-packs/packs"
import { getLiveSale, viewerIsAdmin } from "./server"
import { endsWord, packBonusHours, packSalePriceCents } from "./rules"

/**
 * Hour pack prices right now for the pages: a live campaign sale (Admin >
 * Campaigns), else the legacy Black Friday 2026 window in packs.ts (ended),
 * else regular prices. The charge (app/api/hour-packs/payment-intent) applies
 * the same rules on the server.
 */
export async function currentPackOffers(opts: { checkAdmin?: boolean } = {}): Promise<PackOffers> {
  const live = await getLiveSale({ includePreview: opts.checkAdmin ? await viewerIsAdmin() : false })
  const h = live?.sale.hourPacks
  if (live && h?.on) {
    const prices: Record<string, number> = {}
    const bonus: Record<string, number> = {}
    for (const p of HOUR_PACKS) {
      const s = packSalePriceCents(h, p)
      if (s) prices[p.id] = s
      const b = packBonusHours(h, p.id)
      if (b) bonus[p.id] = b
    }
    if (Object.keys(prices).length || Object.keys(bonus).length) {
      return { name: live.campaign.name, ends: endsWord(live.campaign.ends_at), prices, bonus }
    }
  }
  if (packSaleLive()) {
    return { name: "Black Friday", ends: "Monday, November 30", prices: Object.fromEntries(HOUR_PACKS.map((p) => [p.id, p.salePriceCents])), bonus: {} }
  }
  return NO_PACK_OFFERS
}
