import { LEARNING_WEEKS } from "@/lib/league/season"
import { scoredStrokes, type Hole } from "@/lib/league/points"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseClient = any

/**
 * League handicaps (rules: lib/league/rules.ts, "Handicaps"). 9-hole numbers.
 *
 *   Weeks 1-2 (and test night): everyone plays to their starting handicap.
 *   Week 3 on: 90% of the average of the best 2 of the player's last 4
 *   counting rounds, each measured against par, never more than 3 strokes
 *   above the starting handicap and never above 27 (3 a hole).
 *
 * A counting round: a confirmed result from an earlier league week (1 and up,
 * not cancelled), the player's own full card (not a sub's), no holes lost to a
 * bay problem. Each hole is capped at net double bogey using the handicap the
 * player played to that night (stored on the result when it was confirmed).
 *
 * Fewer than 2 counting rounds: the starting handicap stays (Claude's call
 * 2026-12-15; a single round is too thin to move anyone).
 *
 * Missed nights never hurt a handicap: they just aren't rounds.
 */
export const HANDICAP = { lastRounds: 4, best: 2, factor: 0.9, maxRise: 3, maxNine: 27 } as const

export interface CountingRound { weekNo: number; holes: Hole[]; strokes: number[]; handicapUsed: number }

export interface LeagueHandicap {
  value: number                 // the 9-hole handicap played to
  source: "starting" | "league"
  starting: number
  rounds: number                // counting rounds before this week
  used: number[]                // the differentials averaged (best 2), oldest first in week order
  raised: boolean               // the +3 cap held it down
}

const round1 = (n: number) => Math.round(n * 10) / 10

/** Strokes over par for one round, holes capped at net double bogey. Null if the pars aren't known. */
export function roundDifferential(r: CountingRound): number | null {
  if (r.holes.length !== 9 || r.holes.some((h) => !(h.par > 0))) return null
  const scored = scoredStrokes(r.holes, { userId: "", strokes: r.strokes, handicap: r.handicapUsed })
  if (!scored) return null
  const par = r.holes.reduce((t, h) => t + h.par, 0)
  return scored.reduce((t, s) => t + s, 0) - par
}

/** The handicap a player plays to in week `weekNo`, from rounds in earlier weeks. Pure. */
export function leagueHandicap(starting: number, weekNo: number, rounds: CountingRound[]): LeagueHandicap {
  const start = Number.isFinite(starting) ? starting : 0
  const earlier = rounds.filter((r) => r.weekNo >= 1 && r.weekNo < weekNo).sort((a, b) => a.weekNo - b.weekNo)
  const diffs = earlier.map(roundDifferential).filter((d): d is number => d !== null)
  const base: LeagueHandicap = { value: start, source: "starting", starting: start, rounds: diffs.length, used: [], raised: false }
  if (weekNo <= LEARNING_WEEKS || diffs.length < HANDICAP.best) return base
  const recent = diffs.slice(-HANDICAP.lastRounds)
  const best = [...recent].sort((a, b) => a - b).slice(0, HANDICAP.best)
  const raw = round1((HANDICAP.factor * best.reduce((t, d) => t + d, 0)) / best.length)
  const ceiling = Math.min(HANDICAP.maxNine, round1(start + HANDICAP.maxRise))
  return { ...base, value: Math.min(raw, ceiling), source: "league", used: best, raised: raw > ceiling }
}

type Card = { match_id: string; user_id: string; strokes: number[] | null; sub_name: string | null }
type Match = {
  id: string
  unplayed_holes: number[] | null
  league_weeks: { week_no: number; holes: Hole[] | null; cancelled: boolean } | null
  league_results: { status: string; handicaps: Record<string, number> | null } | { status: string; handicaps: Record<string, number> | null }[] | null
}

/** Every counting round in the league, per player, plus starting handicaps. */
export async function loadCountingRounds(db: SupabaseClient, leagueId: string, userIds?: string[]): Promise<{
  starting: Map<string, number>
  rounds: Map<string, CountingRound[]>
}> {
  let pq = db.from("league_participants").select("user_id, starting_handicap").eq("league_id", leagueId)
  if (userIds) pq = pq.in("user_id", userIds)
  const [{ data: parts }, { data: matches }] = await Promise.all([
    pq,
    db.from("league_matches").select("id, unplayed_holes, league_weeks(week_no, holes, cancelled), league_results(status, handicaps)").eq("league_id", leagueId),
  ])
  const starting = new Map(((parts ?? []) as { user_id: string; starting_handicap: number | null }[]).map((p) => [p.user_id, Number(p.starting_handicap ?? 0)]))
  const rounds = new Map<string, CountingRound[]>()
  const counting = new Map<string, { weekNo: number; holes: Hole[]; handicaps: Record<string, number> }>()
  for (const m of (matches ?? []) as Match[]) {
    const w = m.league_weeks
    const r = Array.isArray(m.league_results) ? m.league_results[0] : m.league_results
    if (!w || w.week_no < 1 || w.cancelled || !r || r.status !== "confirmed") continue
    if ((m.unplayed_holes ?? []).length) continue // bay problem: the round doesn't count
    counting.set(m.id, { weekNo: w.week_no, holes: w.holes ?? [], handicaps: r.handicaps ?? {} })
  }
  if (!counting.size) return { starting, rounds }
  let cq = db.from("league_scorecards").select("match_id, user_id, strokes, sub_name").in("match_id", [...counting.keys()])
  if (userIds) cq = cq.in("user_id", userIds)
  const { data: cards } = await cq
  for (const c of (cards ?? []) as Card[]) {
    const m = counting.get(c.match_id)
    if (!m || c.sub_name) continue
    const s = c.strokes
    if (!Array.isArray(s) || s.length !== 9 || !s.every((x) => Number.isInteger(x) && x > 0)) continue
    const list = rounds.get(c.user_id) ?? []
    list.push({ weekNo: m.weekNo, holes: m.holes, strokes: s, handicapUsed: Number(m.handicaps[c.user_id] ?? starting.get(c.user_id) ?? 0) })
    rounds.set(c.user_id, list)
  }
  return { starting, rounds }
}

/** The handicap each player plays to in week `weekNo`. */
export async function handicapsForWeek(db: SupabaseClient, leagueId: string, userIds: string[], weekNo: number): Promise<Map<string, LeagueHandicap>> {
  const { starting, rounds } = await loadCountingRounds(db, leagueId, userIds)
  return new Map(userIds.map((u) => [u, leagueHandicap(starting.get(u) ?? 0, weekNo, rounds.get(u) ?? [])]))
}

/**
 * A/B for one team (rules: after week 2 the lower league handicap is A, fixed
 * for the season). Uses the week-3 handicaps; a tie goes to the lower starting
 * handicap, then a fixed id order so the result never flips.
 */
export function pickAB(players: { userId: string; hcp: LeagueHandicap }[]): Record<string, "A" | "B"> {
  if (players.length !== 2) return {}
  const [x, y] = [...players].sort((p, q) => p.hcp.value - q.hcp.value || p.hcp.starting - q.hcp.starting || p.userId.localeCompare(q.userId))
  return { [x.userId]: "A", [y.userId]: "B" }
}

/**
 * Locks A/B for every confirmed two-player team that has none yet. Runs once
 * every learning-week result is confirmed (or the first match week is here).
 * Never changes a team that already has A/B. Returns the teams it set.
 */
export async function lockAB(db: SupabaseClient, leagueId: string, today: string): Promise<{ locked: string[]; waiting: string | null }> {
  const { data: weeks } = await db.from("league_weeks").select("id, week_no, play_date, cancelled").eq("league_id", leagueId).gte("week_no", 1).order("week_no")
  const ws = (weeks ?? []) as { id: string; week_no: number; play_date: string; cancelled: boolean }[]
  const learning = ws.filter((w) => w.week_no <= LEARNING_WEEKS)
  const firstMatch = ws.find((w) => w.week_no === LEARNING_WEEKS + 1)
  if (!learning.length || !firstMatch) return { locked: [], waiting: "weeks not set up" }
  const lastLearning = learning[learning.length - 1]
  if (lastLearning.play_date >= today) return { locked: [], waiting: "learning weeks not played yet" }
  const { data: lm } = await db.from("league_matches").select("id, week_id, league_results(status)").eq("league_id", leagueId).in("week_id", learning.filter((w) => !w.cancelled).map((w) => w.id))
  const open = ((lm ?? []) as { league_results: { status: string } | { status: string }[] | null }[])
    .filter((m) => (Array.isArray(m.league_results) ? m.league_results[0]?.status : m.league_results?.status) !== "confirmed").length
  // Wait for every learning-week result, unless the first match week is today or past.
  if (open && firstMatch.play_date > today) return { locked: [], waiting: `${open} learning-week result${open === 1 ? "" : "s"} not confirmed` }

  const { data: teams } = await db.from("league_teams").select("id").eq("league_id", leagueId).eq("status", "confirmed")
  const { data: parts } = await db.from("league_participants").select("user_id, team_id, ab").eq("league_id", leagueId)
  const byTeam = new Map<string, { user_id: string; ab: string | null }[]>()
  for (const p of (parts ?? []) as { user_id: string; team_id: string | null; ab: string | null }[]) {
    if (!p.team_id) continue
    byTeam.set(p.team_id, [...(byTeam.get(p.team_id) ?? []), p])
  }
  const hcp = await handicapsForWeek(db, leagueId, ((parts ?? []) as { user_id: string }[]).map((p) => p.user_id), LEARNING_WEEKS + 1)
  const locked: string[] = []
  for (const t of (teams ?? []) as { id: string }[]) {
    const ps = byTeam.get(t.id) ?? []
    if (ps.length !== 2 || ps.some((p) => p.ab)) continue
    const ab = pickAB(ps.map((p) => ({ userId: p.user_id, hcp: hcp.get(p.user_id)! })))
    for (const [userId, v] of Object.entries(ab)) {
      await db.from("league_participants").update({ ab: v }).eq("league_id", leagueId).eq("user_id", userId)
    }
    locked.push(t.id)
  }
  return { locked, waiting: null }
}
