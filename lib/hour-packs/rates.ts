import { createServiceClient } from "@/lib/supabase/server"
import { FALLBACK_RATES, type RegularRates } from "./packs"

/**
 * Lowest and highest regular winter (on-season) hourly rate, read live from
 * pricing_rules (2026-12-01). Hour pack savings are shown against these, so a
 * price change in /admin/pricing changes the savings everywhere. Falls back to
 * the constants in ./packs.ts if the table can't be read.
 */
export async function getWinterRates(): Promise<RegularRates> {
  try {
    const sc = await createServiceClient()
    const { data, error } = await sc.from("pricing_rules").select("price_per_hour").eq("season_type", "on")
    if (error || !data?.length) return FALLBACK_RATES
    const prices = (data as { price_per_hour: number | string }[]).map((r) => Number(r.price_per_hour)).filter((n) => n > 0)
    if (!prices.length) return FALLBACK_RATES
    return { low: Math.min(...prices), high: Math.max(...prices) }
  } catch {
    return FALLBACK_RATES
  }
}
