import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { loadMatch } from "@/lib/league/matches"
import { teeTimeLabel } from "@/lib/league"
import { easternDateKey, addDaysToDateKey } from "@/lib/time/eastern"
import type { SubRow } from "@/lib/league/subs"
import SubAcceptForm from "./SubAcceptForm"

export const dynamic = "force-dynamic"
export const metadata: Metadata = { title: "League sub | Tee365", robots: { index: false } }

const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })

/** The page a sub opens: sign in, agree to the waiver, take the spot (lib/league/subs.ts). */
export default async function SubPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  // League tables are newer than lib/supabase/types.ts, so this client is untyped.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const { data } = await db.from("league_subs").select("*").eq("token", token).maybeSingle()
  const row = data as SubRow | null
  if (!row) notFound()
  const view = await loadMatch(db, row.match_id)
  if (!view) notFound()
  const players = [...view.home.players.map((p) => ({ ...p, team: view.home.name })), ...(view.away?.players ?? []).map((p) => ({ ...p, team: view.away!.name }))]
  const forP = players.find((p) => p.userId === row.for_user_id)
  const forFirst = forP?.name.split(" ")[0] ?? "a player"

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  type State = "sign_in" | "cancelled" | "final" | "in_match" | "taken" | "ready" | "signed"
  let state: State = "ready"
  if (row.cancelled_at) state = "cancelled"
  else if (row.sub_user_id && user && row.sub_user_id === user.id) state = "signed"
  else if (view.result?.status === "confirmed") state = "final"
  else if (row.sub_user_id) state = "taken"
  else if (!user) state = "sign_in"
  else if (players.some((p) => p.userId === user.id)) state = "in_match"

  // Door code: the night's shared code, once it exists (Wednesday 6pm), only to the signed sub.
  let pin: string | null = null
  if (state === "signed") {
    const today = easternDateKey(new Date())
    if (view.week.playDate === today || view.week.playDate === addDaysToDateKey(today, 1)) {
      const { data: n } = await db.from("league_nights").select("door_pin, door_revoked_at").eq("week_id", view.week.id).maybeSingle()
      const night = n as { door_pin: string | null; door_revoked_at: string | null } | null
      pin = night && !night.door_revoked_at ? night.door_pin : null
    }
  }
  const { data: disclosures } = state === "ready"
    ? await db.from("disclosures").select("id, title, body").eq("active", true).order("created_at")
    : { data: [] }

  return (
    <main className="mx-auto max-w-xl px-4 py-12">
      <p className="text-xs font-semibold uppercase tracking-wider text-brand">Thursday Night League sub</p>
      <h1 className="mt-2 text-2xl font-semibold text-white">Play for {forP?.name ?? "a player"}</h1>
      <p className="mt-3 text-sm leading-relaxed text-neutral-300">
        {dayLabel(view.week.playDate)}, {teeTimeLabel(view.teeTime)}{view.bayNumber ? `, Bay ${view.bayNumber}` : ""}. {forP?.team ?? view.home.name} vs {forP?.team === view.home.name ? view.away?.name ?? "bye" : view.home.name}.
        {" "}{view.week.course}, {view.week.nine}. Subs play free. Please arrive 15 minutes early.
      </p>
      <p className="mt-2 text-xs leading-relaxed text-neutral-400">
        You play at {forFirst}&apos;s handicap, but only get as many strokes as it takes to bring your round back to par.
        {" "}<Link href="/league/rules" className="underline">League rules</Link>
      </p>

      <div className="mt-8 rounded-2xl border border-white/10 bg-white/5 p-6 text-sm text-neutral-300">
        {state === "sign_in" && (
          <div className="space-y-3">
            <p>Sign in or create a free Tee365 account, then agree to the waiver. Everyone who plays here needs both. It takes about a minute.</p>
            <a href={`/login?return=${encodeURIComponent(`/league/sub/${token}`)}`} className="btn-primary inline-flex px-5 py-2.5">Sign in or create an account</a>
          </div>
        )}
        {state === "ready" && <SubAcceptForm token={token} forFirst={forFirst} disclosures={(disclosures ?? []) as { id: string; title: string; body: string }[]} />}
        {state === "signed" && (
          <div className="space-y-3">
            <p className="font-semibold text-brand">You&apos;re in. Thanks for filling in for {forFirst}.</p>
            {pin ? (
              <p className="rounded-xl border border-brand/30 bg-brand/10 p-4 text-white">
                Door code: <strong className="text-lg tracking-widest">{pin}</strong>
                <span className="block text-xs text-neutral-300">Works 5:00 to 9:45pm on league night only.</span>
              </p>
            ) : (
              <p>Your door code shows here the night before, and comes by text if your account has texts turned on.</p>
            )}
            <p>Your team keeps the score card. <Link href={`/league/play?match=${row.match_id}`} className="text-brand underline">Open the score card</Link> (it works any time; you only need it if you keep score).</p>
          </div>
        )}
        {state === "in_match" && <p>You&apos;re already playing in this match, so you can&apos;t sub in it. Send this link to whoever is filling in for {forFirst}.</p>}
        {state === "taken" && <p>Someone already took this spot. If that seems wrong, ask {forFirst}.</p>}
        {state === "cancelled" && <p>This sub link was cancelled. If you&apos;re still playing, ask {forFirst} for a new one.</p>}
        {state === "final" && <p>This match is over and the scores are final.</p>}
      </div>
    </main>
  )
}
