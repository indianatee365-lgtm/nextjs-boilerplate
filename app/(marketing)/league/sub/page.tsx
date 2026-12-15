import type { Metadata } from "next"
import Link from "next/link"
import { redirect } from "next/navigation"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { LEAGUE_SLUG, teeTimeLabel } from "@/lib/league"
import { easternDateKey } from "@/lib/time/eastern"
import SubInvite from "./SubInvite"

export const dynamic = "force-dynamic"
export const metadata: Metadata = { title: "Send a sub | Tee365 League", robots: { index: false } }

const dayLabel = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })

/** A player sends a sub ahead of time: pick the night, send the link (lib/league/subs.ts). */
export default async function SendSubPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect(`/login?return=${encodeURIComponent("/league/sub")}`)
  // League tables are newer than lib/supabase/types.ts, so this client is untyped.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const { data: league } = await db.from("leagues").select("id").eq("slug", LEAGUE_SLUG).single()
  const leagueId = (league as { id: string }).id
  const { data: part } = await db.from("league_participants").select("team_id").eq("league_id", leagueId).eq("user_id", user.id).maybeSingle()
  const teamId = (part as { team_id: string | null } | null)?.team_id ?? null

  const today = easternDateKey(new Date())
  type M = { id: string; tee_time: string; home_team_id: string; away_team_id: string | null; league_weeks: { week_no: number; play_date: string; course: string; cancelled: boolean }; league_results: { status: string } | { status: string }[] | null }
  const { data: ms } = teamId
    ? await db.from("league_matches").select("id, tee_time, home_team_id, away_team_id, league_weeks!inner(week_no, play_date, course, cancelled), league_results(status)")
      .or(`home_team_id.eq.${teamId},away_team_id.eq.${teamId}`).gte("league_weeks.play_date", today)
    : { data: [] }
  const matches = ((ms ?? []) as M[])
    .filter((m) => !m.league_weeks.cancelled && m.league_weeks.week_no >= 1 && m.away_team_id)
    .filter((m) => (Array.isArray(m.league_results) ? m.league_results[0]?.status : m.league_results?.status) !== "confirmed")
    .sort((a, b) => a.league_weeks.play_date.localeCompare(b.league_weeks.play_date))
  const teamIds = [...new Set(matches.flatMap((m) => [m.home_team_id, m.away_team_id!]))]
  const { data: teams } = teamIds.length ? await db.from("league_teams").select("id, name").in("id", teamIds) : { data: [] }
  const tname = (id: string) => ((teams ?? []) as { id: string; name: string }[]).find((t) => t.id === id)?.name ?? "Team"
  const { data: subs } = matches.length
    ? await db.from("league_subs").select("match_id, signed_at, profiles!league_subs_sub_user_id_fkey(first_name, last_name)")
      .in("match_id", matches.map((m) => m.id)).eq("for_user_id", user.id).is("cancelled_at", null)
    : { data: [] }
  type S = { match_id: string; signed_at: string | null; profiles: { first_name: string; last_name: string } | null }
  const subFor = (id: string) => ((subs ?? []) as S[]).find((s) => s.match_id === id)
  const { data: me } = await db.from("profiles").select("first_name").eq("id", user.id).single()
  const myFirst = (me as { first_name: string } | null)?.first_name ?? "you"

  return (
    <main className="mx-auto max-w-xl px-4 py-12">
      <p className="text-xs font-semibold uppercase tracking-wider text-brand">Thursday Night League</p>
      <h1 className="mt-2 text-2xl font-semibold text-white">Send a sub</h1>
      <p className="mt-3 text-sm leading-relaxed text-neutral-300">
        Can&apos;t make a night? Pick it below and send the link to whoever is filling in. They sign in (or make a free account), agree to the waiver,
        and they&apos;re on the score card in your spot, with the door code and score card link sent to them. Subs play free; your card is still charged that night.
        {" "}<Link href="/league/rules" className="underline">Sub rules</Link>
      </p>

      {!teamId && <p className="mt-8 text-sm text-neutral-300">You&apos;re not on a league team.</p>}
      {teamId && !matches.length && <p className="mt-8 text-sm text-neutral-300">No upcoming nights yet. Your schedule shows up here once it&apos;s set.</p>}
      <div className="mt-6 space-y-4">
        {matches.map((m) => {
          const s = subFor(m.id)
          const opp = m.home_team_id === teamId ? tname(m.away_team_id!) : tname(m.home_team_id)
          const date = `${dayLabel(m.league_weeks.play_date)} at ${teeTimeLabel(m.tee_time)}`
          return (
            <div key={m.id} className="rounded-2xl border border-white/10 bg-white/5 p-4">
              <p className="font-semibold text-white">Week {m.league_weeks.week_no}: {date}</p>
              <p className="text-xs text-neutral-400">vs {opp} · {m.league_weeks.course}</p>
              {s?.signed_at ? (
                <p className="mt-2 text-sm text-brand">{`${s.profiles?.first_name ?? "Your sub"} ${s.profiles?.last_name ?? ""}`.trim()} is playing for you (waiver signed).</p>
              ) : s ? (
                <p className="mt-2 text-xs text-amber-300">Link sent, not signed yet.</p>
              ) : null}
              <div className="mt-3"><SubInvite matchId={m.id} forUserId={user.id} forFirst={myFirst} dateLabel={`on ${date}`} /></div>
            </div>
          )
        })}
      </div>
      <Link href="/league/play" className="mt-8 inline-block text-sm text-brand underline">Score card</Link>
    </main>
  )
}
