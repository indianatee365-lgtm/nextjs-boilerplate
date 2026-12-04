import type { Metadata } from "next"
import Link from "next/link"
import { HourPackStore } from "./HourPackStore"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { HOUR_PACKS, HOUR_PACK_VALID_MONTHS, offerPriceCents, offerSavings } from "@/lib/hour-packs/packs"
import { currentPackOffers } from "@/lib/campaigns/packs"
import { getWinterRates } from "@/lib/hour-packs/rates"

const TITLE = "Golf Simulator Hour Packs | Tee365 Indoor Golf Mishawaka"
const DESCRIPTION = "Prepay for simulator time at Tee365 and save. 5 and 10 hour packs, for you or as a gift, good any day and any time."

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "https://tee365.org/hour-packs" },
  openGraph: {
    type: "website", title: TITLE, description: DESCRIPTION, url: "https://tee365.org/hour-packs",
    images: [{ url: "https://tee365.org/hero.jpg" }], siteName: "Tee365", locale: "en_US",
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: ["https://tee365.org/hero.jpg"] },
}

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`

export default async function HourPacksPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  let signedInName: string | null = null
  if (user) {
    const serviceClient = await createServiceClient()
    const { data: profile } = await serviceClient.from("profiles").select("first_name, last_name").eq("id", user.id).maybeSingle()
    const p = profile as { first_name: string | null; last_name: string | null } | null
    signedInName = [p?.first_name, p?.last_name].filter(Boolean).join(" ") || null
  }

  const offers = await currentPackOffers({ checkAdmin: true })
  const saleLive = Boolean(offers.name)
  const rates = await getWinterRates()
  const lowestHourly = Math.min(...HOUR_PACKS.map((p) => offerPriceCents(p, offers) / (p.hours + (offers.bonus[p.id] ?? 0))))
  const bestSavings = Math.max(...HOUR_PACKS.map((p) => offerSavings(p, offers, rates.high)))

  return (
    <main className="mx-auto max-w-2xl px-4 py-16">
      <div className="text-center mb-10">
        {saleLive ? (
          <p className="mb-3 inline-flex items-center rounded-full px-4 py-1.5 text-xs font-extrabold uppercase tracking-[0.2em] text-black" style={{ backgroundColor: "var(--brand)" }}>
            {offers.name}, ends {offers.ends}
          </p>
        ) : (
          <p className="text-sm font-semibold tracking-widest uppercase text-brand mb-2">Hour Packs</p>
        )}
        <h1 className="text-3xl font-bold text-white mb-3">Golf for as little as {money(Math.round(lowestHourly))} an hour</h1>
        <p className="text-neutral-300 text-base max-w-md mx-auto">
          Our regular winter rates run ${rates.low} to ${rates.high} an hour. Prepay and save up to
          <strong className="text-white"> ${bestSavings}</strong>.
        </p>
        {saleLive && (
          <p className="text-white text-sm font-semibold max-w-md mx-auto mt-3">
            {offers.name} through {offers.ends}: {HOUR_PACKS.map((p) => `${p.hours}${offers.bonus[p.id] ? ` + ${offers.bonus[p.id]} free` : ""} hours for ${money(offerPriceCents(p, offers))}`).join(", ")}.
            After that, {HOUR_PACKS.map((p) => `${p.hours} hours for ${money(p.priceCents)}`).join(" and ")}.
          </p>
        )}
        <p className="text-neutral-400 text-sm max-w-md mx-auto mt-2">
          Use your hours any day, any time, for {HOUR_PACK_VALID_MONTHS} months, even prime weekend nights. For yourself or as a gift.
          They come off your booking automatically.
        </p>
      </div>

      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 md:p-8 mb-8">
        <HourPackStore signedInName={signedInName} signedInEmail={user?.email ?? null} offers={offers} rates={rates} />
      </div>

      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 md:p-8 text-sm text-neutral-400 space-y-2">
        <h2 className="text-base font-semibold text-white">How it works</h2>
        <p>Hours are used by the hour on any bay booking, up to 4 players per bay.</p>
        <p>Gifts arrive by email with a code. The recipient signs in at tee365.org, opens Account, and enters the code under Free hours.</p>
        <p>Rather give a dollar amount? <Link href="/gift-cards" className="text-brand hover:underline">Buy a gift card</Link>.</p>
      </div>
    </main>
  )
}
