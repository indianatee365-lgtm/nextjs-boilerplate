import type { Metadata } from "next"
import { PurchaseForm, BalanceChecker } from "./GiftCardStore"
import { getLiveSale, viewerIsAdmin } from "@/lib/campaigns/server"
import { endsWord } from "@/lib/campaigns/rules"
import { bonusRulesText } from "@/lib/campaigns/gift-bonus"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"
import { packSalePriceCents, packBonusHours } from "@/lib/campaigns/rules"

// Sale state can flip at any minute (lib/campaigns), so render per request.
export const dynamic = "force-dynamic"
import Link from "next/link"

export const metadata: Metadata = {
  title: "Golf Gift Cards | Tee365 Indoor Golf Simulator South Bend",
  description: "Give the gift of indoor golf in Mishawaka. Tee365 gift cards are delivered instantly by email and redeemable on any bay booking.",
  alternates: {
    canonical: "https://tee365.org/gift-cards",
  },
  openGraph: {
    type: "website",
    title: "Golf Gift Cards | Tee365 Indoor Golf Simulator South Bend",
    description: "Give the gift of indoor golf in Mishawaka. Tee365 gift cards are delivered instantly by email and redeemable on any bay booking.",
    url: "https://tee365.org/gift-cards",
    images: [{ url: "https://tee365.org/hero.jpg" }],
    siteName: "Tee365",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    title: "Golf Gift Cards | Tee365 Indoor Golf Simulator South Bend",
    description: "Give the gift of indoor golf in Mishawaka. Tee365 gift cards are delivered instantly by email and redeemable on any bay booking.",
    images: ["https://tee365.org/hero.jpg"],
  },
}

export default async function GiftCardsPage() {
  // Read from the same row the charge uses (see /admin/discounts), so the
  // page can never advertise a sale that checkout isn't giving. The previous
  // hardcoded "20% off through opening day" copy outlived the discount by
  // 11 days.
  const live = await getLiveSale({ includePreview: await viewerIsAdmin() })
  const g = live?.sale.giftCards?.on ? live.sale.giftCards : null
  const discountPercent = g?.mode === "percent" ? Number(g.percent) || 0 : 0
  const offer = live && g?.mode === "bonus" && Number(g.bonusPer) > 0 && Number(g.bonusAmount) > 0
    ? {
        per: Number(g.bonusPer), amount: Number(g.bonusAmount), name: live.campaign.name,
        rules: bonusRulesText({ bonusFrom: g.bonusValidFrom ?? undefined, bonusTo_date: g.bonusValidTo ?? undefined, bonusDays: g.bonusDays?.length && g.bonusDays.length < 7 ? g.bonusDays.join(",") : undefined }),
      }
    : null
  const ends = live ? endsWord(live.campaign.ends_at) : ""
  const packSale = live?.sale.hourPacks?.on ? live.sale.hourPacks : null
  const packLine = packSale
    ? HOUR_PACKS.map((p) => {
        const s = packSalePriceCents(packSale, p)
        const b = packBonusHours(packSale, p.id)
        return s ? `${p.hours} hours for $${s / 100} (normally $${p.priceCents / 100})` : b ? `${p.hours} hours + ${b} free` : null
      }).filter(Boolean).join(", ")
    : ""

  return (
    <main className="mx-auto max-w-2xl px-4 py-16">
      <div className="text-center mb-10">
        <p className="text-sm font-semibold tracking-widest uppercase text-brand mb-2">Gift Cards</p>
        <h1 className="text-3xl font-bold text-white mb-3">Give the Gift of Golf</h1>
        <p className="text-neutral-400 text-base max-w-md mx-auto">
          The perfect gift for any golfer. Delivered instantly by email, redeemable on any Tee365 bay booking.
        </p>
        {discountPercent > 0 && (
          <p
            className="mt-4 inline-flex items-center rounded-full px-4 py-1.5 text-xs font-bold uppercase tracking-wider text-black"
            style={{ backgroundColor: "var(--brand)" }}
          >
            {discountPercent}% off gift cards right now
          </p>
        )}
        {offer && (
          <div className="mt-5 rounded-xl border border-brand/40 bg-brand/10 px-4 py-3 text-sm">
            <p className="font-bold text-white">{offer.name}: get a ${offer.amount} bonus card for every ${offer.per}</p>
            <p className="mt-1 text-neutral-300">Keep it for yourself or add it to the gift. {offer.rules} Ends {ends}.</p>
            {packLine && <p className="mt-2 text-neutral-300">Also on sale: <Link href="/hour-packs" className="font-semibold text-brand hover:underline">hour packs</Link>, {packLine}.</p>}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 md:p-8 mb-10">
        <h2 className="text-lg font-semibold text-white mb-6">Purchase a gift card</h2>
        <PurchaseForm discountPercent={discountPercent} offer={offer} />
      </div>

      <Link href="/hour-packs" className="mb-10 block rounded-2xl border border-white/10 bg-white/5 p-6 md:p-8 transition hover:border-white/30">
        <p className="text-sm font-semibold tracking-widest uppercase text-brand mb-1">New: Hour packs</p>
        <p className="text-lg font-semibold text-white">{packLine ? `On sale through ${ends}: ${packLine}.` : `${HOUR_PACKS.map((p) => `${p.hours} hours for $${p.priceCents / 100}`).join(" or ")}.`}</p>
        <p className="mt-1 text-sm text-neutral-300">Prepaid golf at a lower hourly rate than booking by the hour.</p>
        <p className="mt-1 text-sm text-neutral-400">Good any day, any time, for 6 months. For you or as a gift.</p>
      </Link>

      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 md:p-8">
        <h2 className="text-lg font-semibold text-white mb-2">Check your balance</h2>
        <p className="text-sm text-neutral-400 mb-5">Enter your gift card code to see the remaining balance.</p>
        <BalanceChecker />
      </div>
    </main>
  )
}
