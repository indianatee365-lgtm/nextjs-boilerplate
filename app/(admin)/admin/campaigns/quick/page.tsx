import Link from "next/link"
import { requireAdmin } from "@/lib/admin/guard"
import { easternParts } from "@/lib/campaigns/rules"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"
import { quickSale } from "../actions"

export const metadata = { title: "Quick sale | Tee365 Admin" }
export const dynamic = "force-dynamic"

const box = "rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6 space-y-3"
const lbl = "block text-sm text-neutral-400"
const inp = "input mt-1 w-full"
const help = "text-xs text-neutral-500"

function addDays(dateKey: string, n: number): string {
  const d = new Date(dateKey + "T12:00:00Z")
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/**
 * The easy button (Jerrod 2026-12-05: "I'm 10 minutes into a christmas sale,
 * and don't really know what I'm doing"). A few plain questions with sensible
 * answers already filled in; the action writes the banner, home band and
 * phone wording, and saves it OFF. He reads "What people will see" and
 * switches it on. The full form is still there for anything unusual.
 */
export default async function QuickSalePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await requireAdmin()
  const sp = await searchParams
  const today = easternParts(new Date()).dateKey
  const [y, m, d] = today.split("-").map(Number)
  const christmas = m === 12 && d < 25
  const name = christmas ? "Christmas Sale" : m === 11 ? "Black Friday Sale" : ""
  const end = christmas ? `${y}-12-24` : addDays(today, 7)
  // Bonus cards are for later, slow days: the first three months after the sale, Monday to Thursday.
  const bonusFrom = christmas ? `${y + 1}-01-01` : addDays(end, 1)
  const bonusTo = christmas ? `${y + 1}-03-31` : addDays(end, 90)
  const regular = Object.fromEntries(HOUR_PACKS.map((p) => [p.id, p.priceCents / 100]))

  return (
    <main className="mx-auto max-w-2xl px-4 py-10 space-y-5">
      <Link href="/admin/campaigns" className="text-sm text-neutral-400 hover:text-white">← Sales</Link>
      <div>
        <h1 className="text-2xl font-semibold text-white">Quick sale</h1>
        <p className="mt-1 text-sm text-neutral-400">
          Answer these, press Set it up, and it writes the banner, home page and phone wording for you.
          Nothing goes live until you switch it on on the next screen.
        </p>
      </div>
      {sp.error && <p className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{sp.error}</p>}

      <form action={quickSale} className="space-y-5">
        <section className={box}>
          <h2 className="text-lg font-semibold text-white">1. Name and dates</h2>
          <label className={lbl}>Name (customers see it)<input name="name" defaultValue={name} placeholder="Christmas Sale" required className={inp} /></label>
          <div className="grid grid-cols-2 gap-3">
            <label className={lbl}>Starts<input type="date" name="start_date" defaultValue={today} required className={inp} /></label>
            <label className={lbl}>Last day<input type="date" name="end_date" defaultValue={end} required className={inp} /></label>
          </div>
          <p className={help}>It starts the moment you switch it on (or at midnight on the start day) and ends at 11:59 PM on the last day.</p>
        </section>

        <section className={box}>
          <h2 className="text-lg font-semibold text-white">2. Gift cards</h2>
          <label className="flex items-center gap-2 text-white"><input type="checkbox" name="gift_on" defaultChecked /> Give a bonus card with gift cards</label>
          <div className="grid grid-cols-2 gap-3">
            <label className={lbl}>Bonus $ for every $100<input type="number" name="gift_bonus" defaultValue={20} min={5} max={50} className={inp} /></label>
            <span className={help + " self-end"}>$20 is what Black Friday gave. The buyer pays full price and gets a separate bonus card.</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className={lbl}>Bonus card good from<input type="date" name="gift_from" defaultValue={bonusFrom} className={inp} /></label>
            <label className={lbl}>through<input type="date" name="gift_to" defaultValue={bonusTo} className={inp} /></label>
          </div>
          <label className="flex items-center gap-2 text-sm text-neutral-300"><input type="checkbox" name="gift_slow" defaultChecked /> Bonus card only good Monday to Thursday (fills slow days)</label>
        </section>

        <section className={box}>
          <h2 className="text-lg font-semibold text-white">3. Hour packs</h2>
          <label className="flex items-center gap-2 text-white"><input type="checkbox" name="pack_on" defaultChecked /> Put hour packs on sale</label>
          <div className="grid grid-cols-2 gap-3">
            <label className={lbl}>5 hours, sale price (normally ${regular["5h"]})<input type="number" name="pack_5h" defaultValue={150} className={inp} /></label>
            <label className={lbl}>10 hours, sale price (normally ${regular["10h"]})<input type="number" name="pack_10h" defaultValue={280} className={inp} /></label>
          </div>
          <p className={help}>$150 and $280 are the Black Friday prices ($30 and $28 an hour).</p>
        </section>

        <section className={box}>
          <h2 className="text-lg font-semibold text-white">4. Bay time (optional)</h2>
          <label className="flex items-center gap-2 text-white"><input type="checkbox" name="bay_on" /> Discount bay bookings too</label>
          <div className="grid grid-cols-2 gap-3">
            <label className={lbl}>Percent off<input type="number" name="bay_pct" defaultValue={20} min={5} max={40} className={inp} /></label>
            <span className={help + " self-end"}>Member and veteran discounts still stack on top.</span>
          </div>
          <label className="flex items-center gap-2 text-sm text-neutral-300"><input type="checkbox" name="bay_slow" defaultChecked /> Only weekday sessions before 4 PM (slow times)</label>
        </section>

        <button className="btn-primary w-full px-5 py-3 text-lg">Set it up (stays off)</button>
        <p className={help + " text-center"}>Need something unusual (members only, promo codes, limits)? Use New sale for the full form.</p>
      </form>
    </main>
  )
}
