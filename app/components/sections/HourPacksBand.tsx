import Link from "next/link"
import { HOUR_PACKS, HOUR_PACK_VALID_MONTHS, offerPriceCents, offerSavings } from "@/lib/hour-packs/packs"
import { currentPackOffers } from "@/lib/campaigns/packs"
import { getWinterRates } from "@/lib/hour-packs/rates"

const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`

// Home page hour packs card, right under the hero (Jerrod, 2026-12-01).
// Always on. Prices follow the Black Friday window in packs.ts; the crossed-out
// regular rates and "save up to" come live from pricing_rules (rates.ts), so a
// price change in /admin/pricing shows up here within the page's revalidate.
export default async function HourPacksBand() {
  const offers = await currentPackOffers()
  const rates = await getWinterRates()
  const lowestHourly = Math.min(...HOUR_PACKS.map((p) => offerPriceCents(p, offers) / (p.hours + (offers.bonus[p.id] ?? 0))))

  return (
    <section className="rounded-2xl border border-brand/40 bg-brand/10 p-6 md:p-10">
      <p className="text-sm font-extrabold tracking-[0.2em] uppercase text-brand">Hour Packs</p>
      <h2 className="mt-2 text-3xl md:text-4xl font-bold text-white">Prepay and golf for {money(Math.round(lowestHourly))} an hour</h2>
      <p className="mt-2 text-neutral-300">
        Use your hours any day, any time, even prime weekend nights, for {HOUR_PACK_VALID_MONTHS} months.
        For yourself or as a gift.
      </p>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {[...HOUR_PACKS].reverse().map((p) => {
          const price = offerPriceCents(p, offers)
          const savings = offerSavings(p, offers, rates.high)
          return (
            <Link key={p.id} href="/hour-packs" className="rounded-xl border border-white/10 bg-black/30 p-5 transition hover:border-brand">
              {savings > 0 && (
                <span className="mb-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-black" style={{ backgroundColor: "var(--brand)" }}>
                  Save up to ${savings}
                </span>
              )}
              <p className="text-sm font-semibold text-neutral-400">{p.hours}-hour pack</p>
              <p className="mt-1 text-3xl font-bold text-white">
                {money(price)}
                {price < p.priceCents && <span className="ml-2 text-base font-normal text-neutral-500 line-through">{money(p.priceCents)}</span>}
              </p>
              <p className="mt-1 text-sm font-semibold text-white">Just {money(Math.round(price / p.hours))} an hour</p>
              <p className="mt-0.5 text-xs text-neutral-400">
                Regular winter rates: <span className="line-through">${rates.low} to ${rates.high} an hour</span>
              </p>
            </Link>
          )
        })}
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <Link href="/hour-packs" className="btn-primary px-5 py-2.5">Get an hour pack</Link>
        <Link href="/gift-cards" className="btn-secondary px-5 py-2.5">Shop gift cards</Link>
      </div>
    </section>
  )
}
