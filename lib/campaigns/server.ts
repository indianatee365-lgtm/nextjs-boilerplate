import { cache } from "react"
import { createServiceClient } from "@/lib/supabase/server"
import { holdsBayFilter } from "@/lib/bookings/pending-hold"
import { bayDiscount, isLive, saleSettings, type BayDiscount, type CampaignRow, type SaleSettings } from "./rules"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

/**
 * Live campaigns, read once per request. Fails to "nothing live": a lookup
 * blip must never take checkout down, and full price is the safe direction
 * to fail (a missed sale can be refunded; an unintended one can't be undone).
 */
const fetchLive = cache(async (): Promise<CampaignRow[]> => {
  try {
    const db: Db = await createServiceClient()
    const now = new Date().toISOString()
    const { data, error } = await db.from("campaigns").select("*")
      .eq("armed", true).eq("is_template", false).is("ended_early_at", null)
      .lte("starts_at", now).gt("ends_at", now)
      .order("starts_at")
    if (error) return []
    return ((data ?? []) as CampaignRow[]).filter((c) => isLive(c))
  } catch {
    return []
  }
})

/** Preview mode: only admin accounts see it and get the price (testing a sale before it goes public). */
export function isPreviewOnly(c: Pick<CampaignRow, "settings">): boolean {
  return Boolean((c.settings as { previewOnly?: boolean } | null)?.previewOnly)
}

/**
 * Live campaigns. Preview-only ones are left out unless includePreview (pass
 * true only for a signed-in admin): the public site, the phone agent and
 * customers never see a sale that is still in preview.
 */
export async function getLiveCampaigns(opts: { includePreview?: boolean } = {}): Promise<CampaignRow[]> {
  const all = await fetchLive()
  return opts.includePreview ? all : all.filter((c) => !isPreviewOnly(c))
}

export async function getLiveSale(opts: { includePreview?: boolean } = {}): Promise<{ campaign: CampaignRow; sale: SaleSettings } | null> {
  const sales = (await getLiveCampaigns(opts)).filter((x) => x.kind === "sale")
  // An admin previewing a sale sees the preview one even while another is public.
  const c = sales.find((x) => isPreviewOnly(x)) ?? sales[0]
  if (!c) return null
  const sale = saleSettings(c)
  return sale ? { campaign: c, sale } : null
}

/** Is the person viewing this request a signed-in admin? (For preview-only sales.) */
export async function viewerIsAdmin(): Promise<boolean> {
  try {
    const { createClient } = await import("@/lib/supabase/server")
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return false
    const db: Db = await createServiceClient()
    const { data } = await db.from("profiles").select("role").eq("id", user.id).maybeSingle()
    return (data as { role?: string } | null)?.role === "admin"
  } catch {
    return false
  }
}

export interface BayPromo extends BayDiscount {
  mode: string
  campaignId: string
  campaignName: string
}

/** Why a customer did not get the bay-time sale (shown at checkout). */
export type BayPromoMiss = "none" | "not_eligible" | "needs_code" | "limit" | "not_this_slot"

/**
 * The bay-time sale for one booking, after every rule: dates, slot, audience,
 * code and limits. Used by lib/bookings/create.ts (the charge), the phone
 * agent's price tool and the booking page quote.
 */
export async function bayPromoFor(db: Db, args: {
  userId: string | null
  startsAt: Date
  durationMinutes: number
  pricePerHour: number
  code?: string | null
  /** True only when the person booking is an admin (preview-only sales). */
  includePreview?: boolean
}): Promise<{ promo: BayPromo | null; miss: BayPromoMiss }> {
  const live = await getLiveSale({ includePreview: args.includePreview })
  if (!live?.sale.bay?.on) return { promo: null, miss: "none" }
  const { campaign, sale } = live
  const d = bayDiscount(sale.bay, args.startsAt, args.durationMinutes, args.pricePerHour)
  if (!d) return { promo: null, miss: "not_this_slot" }
  if (sale.code && (args.code ?? "").trim().toUpperCase() !== sale.code.trim().toUpperCase()) {
    return { promo: null, miss: "needs_code" }
  }
  if (sale.audience !== "everyone") {
    if (!args.userId) return { promo: null, miss: "not_eligible" }
    if (!(await audienceOk(db, sale, args.userId, campaign.starts_at))) return { promo: null, miss: "not_eligible" }
  }
  if (sale.totalLimit || (sale.perCustomerLimit && args.userId)) {
    if (await overLimit(db, campaign.id, sale, args.userId)) return { promo: null, miss: "limit" }
  }
  return { promo: { ...d, mode: sale.bay?.mode ?? "", campaignId: campaign.id, campaignName: campaign.name }, miss: "none" }
}

export async function audienceOk(db: Db, sale: SaleSettings, userId: string, saleStartsAt: string): Promise<boolean> {
  if (sale.audience === "members") {
    const { data } = await db.from("memberships").select("id").eq("user_id", userId).in("status", ["active", "past_due"]).limit(1)
    return Boolean(data?.length)
  }
  // Paid or comped bookings that actually happened or are coming up.
  const { data } = await db.from("bookings").select("starts_at, campaign_id")
    .eq("user_id", userId).in("status", ["confirmed", "completed"]).order("starts_at", { ascending: false }).limit(50)
  const rows = (data ?? []) as { starts_at: string; campaign_id: string | null }[]
  if (sale.audience === "new") {
    // First-timers: nothing booked before the sale started (their sale booking itself doesn't count).
    return !rows.some((r) => new Date(r.starts_at) < new Date(saleStartsAt) || !r.campaign_id)
  }
  if (sale.audience === "lapsed") {
    const days = Number(sale.lapsedDays) || 60
    const cutoff = new Date(new Date(saleStartsAt).getTime() - days * 86400000)
    const before = rows.filter((r) => new Date(r.starts_at) < new Date(saleStartsAt))
    return before.length > 0 && new Date(before[0].starts_at) < cutoff
  }
  return true
}

async function overLimit(db: Db, campaignId: string, sale: SaleSettings, userId: string | null): Promise<boolean> {
  if (sale.totalLimit) {
    const { count } = await db.from("bookings").select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId).or(holdsBayFilter())
    if ((count ?? 0) >= sale.totalLimit) return true
  }
  if (sale.perCustomerLimit && userId) {
    const { count } = await db.from("bookings").select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId).eq("user_id", userId).or(holdsBayFilter())
    if ((count ?? 0) >= sale.perCustomerLimit) return true
  }
  return false
}
