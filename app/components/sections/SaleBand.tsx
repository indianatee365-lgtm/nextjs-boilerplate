import Link from "next/link"
import { getLiveCampaigns } from "@/lib/campaigns/server"
import { describeSale, endsWord } from "@/lib/campaigns/rules"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"

// Home page band for a live campaign sale (Admin > Campaigns). Renders
// nothing unless a sale is live and has a band headline, so it switches off
// on the sale's end date with no one touching it.
export default async function SaleBand() {
  const c = (await getLiveCampaigns()).find((x) => x.kind === "sale" && x.band_title)
  if (!c) return null
  const lines = describeSale(c, HOUR_PACKS)
  return (
    <section className="rounded-2xl border border-brand/60 bg-brand/15 p-6 md:p-10">
      <p className="text-sm font-extrabold tracking-[0.2em] uppercase text-brand">{c.name} · ends {endsWord(c.ends_at)}</p>
      <h2 className="mt-2 text-3xl md:text-4xl font-bold text-white">{c.band_title}</h2>
      {c.band_body && <p className="mt-2 text-neutral-200">{c.band_body}</p>}
      {lines.length > 0 && (
        <ul className="mt-4 space-y-1 text-neutral-200">
          {lines.map((l) => <li key={l}>• {l.charAt(0).toUpperCase() + l.slice(1)}</li>)}
        </ul>
      )}
      <div className="mt-6 flex flex-wrap gap-3">
        <Link href={c.link_path || "/book"} className="btn-primary px-5 py-2.5">Get the deal</Link>
      </div>
    </section>
  )
}
