import { cookies } from "next/headers"
import { createServiceClient } from "@/lib/supabase/server"
import { AD_SOURCE_COOKIE } from "@/lib/attribution-shared"

// Which ad (if any) led to a sale. The browser keeps the last ad click in the
// t365_src cookie (app/components/AdSource.tsx); the confirmation pages call
// recordSale, which writes one row per sale to public.sale_attribution. Money
// is NOT stored here: /admin/ad-returns joins to stripe_payments so the
// amounts always come from Stripe. Nothing in the booking or payment flow
// reads this table, and a failure here never stops a page from rendering.

export type SaleKind = "booking" | "hour_pack" | "gift_card"

export type AdSource = {
  gclid?: string; gbraid?: string; wbraid?: string; fbclid?: string; ttclid?: string
  utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string
  landing?: string; ref?: string; at?: string
}

const PAID_MEDIUMS = new Set(["cpc", "ppc", "paid", "paid_social", "paidsocial", "ads", "ad", "paid-social"])

function str(v: unknown, max = 200): string | undefined {
  return typeof v === "string" && v.length > 0 ? v.slice(0, max) : undefined
}

export function parseAdSource(raw: string | undefined): AdSource | null {
  if (!raw) return null
  try {
    const o = JSON.parse(decodeURIComponent(raw)) as Record<string, unknown>
    if (!o || typeof o !== "object") return null
    const s: AdSource = {}
    for (const k of ["gclid", "gbraid", "wbraid", "fbclid", "ttclid", "utm_source", "utm_medium", "utm_campaign", "utm_content", "landing", "ref", "at"] as const) {
      const v = str(o[k])
      if (v) s[k] = v
    }
    return Object.keys(s).length ? s : null
  } catch {
    return null
  }
}

// channel: google_ads | meta | tiktok | <utm_source> | none
// paid: true when the click itself proves it was an ad (gclid/gbraid/wbraid,
// ttclid, or a paid utm_medium). Facebook adds fbclid to ordinary post links
// too, so fbclid alone is "meta" with paid = false (can't tell). Tag boosted
// post and ad links with utm_medium=paid to make them count as paid.
export function classify(s: AdSource | null): { channel: string; paid: boolean } {
  if (!s) return { channel: "none", paid: false }
  const src = (s.utm_source ?? "").toLowerCase()
  const paidMedium = PAID_MEDIUMS.has((s.utm_medium ?? "").toLowerCase())
  if (s.gclid || s.gbraid || s.wbraid) return { channel: "google_ads", paid: true }
  if (s.ttclid) return { channel: "tiktok", paid: true }
  if (["tiktok", "tt"].includes(src)) return { channel: "tiktok", paid: paidMedium }
  if (["facebook", "fb", "instagram", "ig", "meta"].includes(src)) return { channel: "meta", paid: paidMedium }
  if (s.fbclid) return { channel: "meta", paid: paidMedium }
  if (["google", "adwords"].includes(src)) return { channel: paidMedium ? "google_ads" : "google", paid: paidMedium }
  if (src) return { channel: src.slice(0, 40), paid: paidMedium }
  return { channel: "none", paid: false }
}

export async function recordSale(sale: { kind: SaleKind; ref: string; userId?: string | null }): Promise<void> {
  try {
    const s = parseAdSource((await cookies()).get(AD_SOURCE_COOKIE)?.value)
    const { channel, paid } = classify(s)
    const clickedAt = s?.at && !Number.isNaN(Date.parse(s.at)) ? s.at : null
    const svc = await createServiceClient()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (svc as any).from("sale_attribution").upsert(
      {
        kind: sale.kind,
        ref: sale.ref,
        user_id: sale.userId ?? null,
        channel,
        paid_signal: paid,
        gclid: s?.gclid ?? null,
        gbraid: s?.gbraid ?? null,
        wbraid: s?.wbraid ?? null,
        fbclid: s?.fbclid ?? null,
        ttclid: s?.ttclid ?? null,
        utm_source: s?.utm_source ?? null,
        utm_medium: s?.utm_medium ?? null,
        utm_campaign: s?.utm_campaign ?? null,
        utm_content: s?.utm_content ?? null,
        landing_path: s?.landing ?? null,
        referrer_host: s?.ref ?? null,
        clicked_at: clickedAt,
      },
      // First write wins: a reload of the confirmation page never changes it.
      { onConflict: "kind,ref", ignoreDuplicates: true },
    )
  } catch (e) {
    console.error("sale_attribution write failed", e)
  }
}
