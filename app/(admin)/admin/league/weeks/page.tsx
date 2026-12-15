import { redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import Link from "next/link"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import Stripe from "stripe"
import { LEAGUE_SLUG } from "@/lib/league"
import { leagueHandicap, loadCountingRounds } from "@/lib/league/handicaps"
import { easternDateKey } from "@/lib/time/eastern"
import { logFailure, notifyOwner } from "@/lib/observability/notify"

export const dynamic = "force-dynamic"
export const metadata = { title: "League weeks | Tee365 Admin" }

async function requireAdmin() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  // League tables are newer than lib/supabase/types.ts, so this client is untyped.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service: any = await createServiceClient()
  const { data: profile } = await service.from("profiles").select("role").eq("id", user.id).single()
  if ((profile as { role: string } | null)?.role !== "admin") redirect("/account")
  return service
}

// Saves one week: course, nine, the nine holes' par and hole handicap (from
// the GSPro scorecard), and whether the night is cancelled.
async function saveWeek(formData: FormData) {
  "use server"
  const service = await requireAdmin()
  const id = String(formData.get("id") ?? "")
  const holes = Array.from({ length: 9 }, (_, i) => ({
    n: i + 1,
    par: Number(formData.get(`par${i}`)) || null,
    hcp: Number(formData.get(`hcp${i}`)) || null,
  }))
  const complete = holes.every((h) => h.par && h.hcp)
  const cancelled = formData.get("cancelled") === "on"
  const { data: before } = await service.from("league_weeks").select("cancelled, week_no").eq("id", id).single()
  await service.from("league_weeks").update({
    course: String(formData.get("course") ?? "").trim(),
    nine: String(formData.get("nine") ?? "Front 9"),
    holes: complete ? holes : holes.filter((h) => h.par || h.hcp).length ? holes : [],
    cancelled,
  }).eq("id", id)

  // Rules: if Tee365 cancels a night, nobody pays for it. If that morning's
  // charges already ran, refund every one of them now.
  if (cancelled && !(before as { cancelled: boolean }).cancelled) {
    const { data: paid } = await service.from("league_charges").select("id, stripe_payment_intent_id, amount").eq("week_id", id).eq("status", "succeeded")
    const rows = (paid ?? []) as { id: string; stripe_payment_intent_id: string | null; amount: number }[]
    if (rows.length) {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { httpClient: Stripe.createFetchHttpClient() })
      let refunded = 0
      for (const c of rows) {
        try {
          if (c.stripe_payment_intent_id) await stripe.refunds.create({ payment_intent: c.stripe_payment_intent_id }, { idempotencyKey: `league-refund-${c.id}` })
          await service.from("league_charges").update({ status: "refunded", updated_at: new Date().toISOString() }).eq("id", c.id)
          refunded++
        } catch (e) {
          await logFailure(service, "league-cancel-refund-FAILED", `charge=${c.id} err=${String(e).slice(0, 200)}`,
            `League night cancelled but a $${Number(c.amount).toFixed(2)} refund FAILED (charge ${c.id}). Refund it by hand in Stripe.`)
        }
      }
      await notifyOwner(`League week ${(before as { week_no: number }).week_no} cancelled: ${refunded} of ${rows.length} charges refunded automatically.`)
    }
  }
  revalidatePath("/admin/league/weeks")
}

export default async function LeagueWeeksPage() {
  const service = await requireAdmin()
  const { data: league } = await service.from("leagues").select("id").eq("slug", LEAGUE_SLUG).single()
  const { data: weeks } = await service.from("league_weeks").select("*").eq("league_id", (league as { id: string }).id).order("week_no")
  type Week = { id: string; week_no: number; play_date: string; kind: string; course: string; nine: string; holes: { par: number | null; hcp: number | null }[]; cancelled: boolean }

  // Handicaps for the next league night (or the last one once the season is over).
  const leagueId = (league as { id: string }).id
  const today = easternDateKey(new Date())
  const real = ((weeks ?? []) as Week[]).filter((w) => w.week_no >= 1)
  const nextWeek = real.find((w) => !w.cancelled && w.play_date >= today) ?? real[real.length - 1]
  const [{ data: parts }, { data: teams }, counted] = await Promise.all([
    service.from("league_participants").select("user_id, team_id, ab, starting_handicap, profiles!league_participants_user_id_fkey(first_name, last_name)").eq("league_id", leagueId).not("team_id", "is", null),
    service.from("league_teams").select("id, name, tee_time").eq("league_id", leagueId).eq("status", "confirmed"),
    loadCountingRounds(service, leagueId),
  ])
  const teamById = new Map(((teams ?? []) as { id: string; name: string; tee_time: string }[]).map((t) => [t.id, t]))
  type HP = { user_id: string; team_id: string; ab: string | null; starting_handicap: number | null; profiles: { first_name: string; last_name: string } | null }
  const hcpRows = ((parts ?? []) as HP[]).filter((p) => teamById.has(p.team_id)).map((p) => ({
    name: p.profiles ? `${p.profiles.first_name} ${p.profiles.last_name}`.trim() : "Player",
    team: teamById.get(p.team_id)!,
    ab: p.ab,
    h: leagueHandicap(Number(p.starting_handicap ?? 0), nextWeek?.week_no ?? 1, counted.rounds.get(p.user_id) ?? []),
  })).sort((a, b) => a.team.tee_time.localeCompare(b.team.tee_time) || a.team.name.localeCompare(b.team.name) || (a.ab ?? "Z").localeCompare(b.ab ?? "Z"))

  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <Link href="/admin/league" className="text-sm text-neutral-400 hover:text-white">&larr; League</Link>
      <h1 className="mt-2 text-2xl font-semibold text-white">Weeks and courses</h1>
      <p className="mt-1 text-sm text-neutral-400">
        Enter each nine&apos;s par and hole handicap from the GSPro scorecard (the hole handicap is the 1 to 18 difficulty number on the card).
        Needed before week 3, when handicap strokes start. Cancelling a night means nobody is charged and no points are awarded.
      </p>
      <div className="mt-6 space-y-4">
        {((weeks ?? []) as Week[]).map((w) => {
          const filled = (w.holes ?? []).filter((h) => h.par && h.hcp).length
          return (
            <form key={w.id} action={saveWeek} className={`rounded-xl border p-4 ${w.cancelled ? "border-red-500/40 bg-red-500/5" : "border-white/10 bg-white/5"}`}>
              <input type="hidden" name="id" value={w.id} />
              <div className="flex flex-wrap items-end gap-3">
                <div className="text-sm font-semibold text-white">
                  {w.week_no === 0 ? "Test night (no charges, not in standings)" : w.kind === "finale" ? "Finale" : `Week ${w.week_no}`} &middot; {new Date(`${w.play_date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
                  <div className="text-xs font-normal text-neutral-500">{w.kind === "learning" ? "Learning week" : w.kind === "finale" ? "Position round" : "A/B match play"} &middot; holes entered: {filled}/9</div>
                </div>
                <label className="text-xs text-neutral-400">Course
                  <input name="course" defaultValue={w.course} className="input mt-1 w-56" />
                </label>
                <label className="text-xs text-neutral-400">Nine
                  <select name="nine" defaultValue={w.nine} className="input mt-1 w-28">
                    <option>Front 9</option><option>Back 9</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-xs text-red-300">
                  <input type="checkbox" name="cancelled" defaultChecked={w.cancelled} className="h-4 w-4" /> Night cancelled
                </label>
                <button className="btn-primary ml-auto px-4 py-2 text-sm">Save</button>
              </div>
              <div className="mt-3 overflow-x-auto">
                <table className="text-xs text-neutral-300">
                  <tbody>
                    <tr><td className="pr-2 text-neutral-500">Hole</td>{Array.from({ length: 9 }, (_, i) => <td key={i} className="px-1 text-center">{w.nine === "Back 9" ? i + 10 : i + 1}</td>)}</tr>
                    <tr><td className="pr-2 text-neutral-500">Par</td>{Array.from({ length: 9 }, (_, i) => (
                      <td key={i} className="px-1"><input name={`par${i}`} inputMode="numeric" aria-label={`Par hole ${i + 1}`} defaultValue={w.holes?.[i]?.par ?? ""} className="w-11 rounded border border-white/10 bg-black/30 px-1 py-1 text-center text-white" /></td>
                    ))}</tr>
                    <tr><td className="pr-2 text-neutral-500">Hcp</td>{Array.from({ length: 9 }, (_, i) => (
                      <td key={i} className="px-1"><input name={`hcp${i}`} inputMode="numeric" aria-label={`Handicap hole ${i + 1}`} defaultValue={w.holes?.[i]?.hcp ?? ""} className="w-11 rounded border border-white/10 bg-black/30 px-1 py-1 text-center text-white" /></td>
                    ))}</tr>
                  </tbody>
                </table>
              </div>
            </form>
          )
        })}
      </div>

      <section className="mt-10">
        <h2 className="text-lg font-semibold text-white">Handicaps{nextWeek ? ` for week ${nextWeek.week_no}` : ""}</h2>
        <p className="mt-1 text-xs text-neutral-400">
          9-hole numbers. Weeks 1 and 2 use the starting handicap. From week 3: 90% of the best 2 of the last 4 counting rounds against par, capped at starting + 3.
          Under 2 counting rounds keeps the starting handicap. Sub rounds, missed nights and bay-problem rounds don&apos;t count. A/B locks itself once weeks 1 and 2 are confirmed.
          To change someone, adjust their starting handicap.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm text-neutral-300">
            <thead className="text-xs text-neutral-500">
              <tr><th className="py-1 pr-3">Player</th><th className="pr-3">Team</th><th className="pr-3">A/B</th><th className="pr-3">Starting</th><th className="pr-3">Plays to</th><th className="pr-3">Rounds</th><th>Best 2 (over par)</th></tr>
            </thead>
            <tbody>
              {hcpRows.map((r, i) => (
                <tr key={i} className="border-t border-white/5">
                  <td className="py-1 pr-3 text-white">{r.name}</td>
                  <td className="pr-3">{r.team.name} <span className="text-neutral-500">{r.team.tee_time.slice(0, 5)}</span></td>
                  <td className="pr-3">{r.ab ?? "-"}</td>
                  <td className="pr-3">{r.h.starting}</td>
                  <td className="pr-3 text-white">{r.h.value}{r.h.source === "starting" ? <span className="text-neutral-500"> (starting)</span> : null}{r.h.raised ? <span className="text-amber-300"> (+3 cap)</span> : null}</td>
                  <td className="pr-3">{r.h.rounds}</td>
                  <td>{r.h.used.length ? r.h.used.map((d) => (d > 0 ? `+${d}` : d)).join(", ") : "-"}</td>
                </tr>
              ))}
              {!hcpRows.length && <tr><td colSpan={7} className="py-2 text-neutral-500">No confirmed teams yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  )
}
