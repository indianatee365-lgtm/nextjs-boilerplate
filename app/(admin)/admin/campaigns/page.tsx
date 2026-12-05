import Link from "next/link"
import { requireAdmin } from "@/lib/admin/guard"
import { campaignState, describeSale, endsWord, type CampaignRow, type CampaignState } from "@/lib/campaigns/rules"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"
import { createCampaign } from "./actions"

export const metadata = { title: "Campaigns | Tee365 Admin" }
export const dynamic = "force-dynamic"

const ORDER: CampaignState[] = ["live", "scheduled", "draft", "template", "ended"]
const LABEL: Record<CampaignState, string> = {
  live: "Live now", scheduled: "Switched on, starts later", draft: "Drafts (off)", template: "Templates", ended: "Ended",
}
const PILL: Record<CampaignState, string> = {
  live: "bg-green-500/20 text-green-400", scheduled: "bg-blue-500/20 text-blue-300", draft: "bg-neutral-500/20 text-neutral-300",
  template: "bg-purple-500/20 text-purple-300", ended: "bg-neutral-700/40 text-neutral-400",
}

function dt(iso: string) {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })
}

export default async function CampaignsPage() {
  const { serviceClient } = await requireAdmin()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (serviceClient as any).from("campaigns").select("*").neq("kind", "league").order("starts_at", { ascending: false }).limit(100)
  const rows = (data ?? []) as CampaignRow[]
  const groups = ORDER.map((st) => ({ st, items: rows.filter((r) => campaignState(r) === st) })).filter((g) => g.items.length)

  return (
    <main className="mx-auto max-w-4xl px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-white">Campaigns</h1>
          <p className="mt-1 text-sm text-neutral-400">
            Sales and notices. Set it up, switch it on, and it goes live on the site, at checkout and on the phone at its start time, then turns itself off at its end time.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/admin/campaigns/quick" className="btn-primary px-4 py-2">Quick sale (easy)</Link>
          <form action={createCampaign}><input type="hidden" name="kind" value="sale" /><button className="btn-secondary px-4 py-2">New sale (full form)</button></form>
          <form action={createCampaign}><input type="hidden" name="kind" value="notice" /><button className="btn-secondary px-4 py-2">New notice</button></form>
        </div>
      </div>

      {groups.length === 0 && <p className="mt-10 text-neutral-400">No campaigns yet.</p>}
      {groups.map(({ st, items }) => (
        <section key={st} className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-400">{LABEL[st]}</h2>
          <div className="mt-3 space-y-3">
            {items.map((c) => (
              <Link key={c.id} href={`/admin/campaigns/${c.id}`} className="block rounded-xl border border-white/10 bg-white/5 p-4 transition hover:border-white/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-white">{c.name} <span className="ml-1 text-xs font-normal text-neutral-500">{c.kind}</span></p>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${PILL[st]}`}>{LABEL[st]}</span>
                </div>
                {st !== "template" && <p className="mt-1 text-xs text-neutral-400">{dt(c.starts_at)} to {dt(c.ends_at)}{st === "live" ? ` · ends ${endsWord(c.ends_at)}` : ""}</p>}
                {c.kind === "sale" && <p className="mt-1 text-sm text-neutral-300">{describeSale(c, HOUR_PACKS).join(" · ") || "Nothing set up yet"}</p>}
                {c.kind === "notice" && c.banner_text && <p className="mt-1 text-sm text-neutral-300">{c.banner_text}</p>}
              </Link>
            ))}
          </div>
        </section>
      ))}
    </main>
  )
}
