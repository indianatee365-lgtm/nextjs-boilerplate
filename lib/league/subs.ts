import { randomBytes } from "crypto"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SupabaseClient = any

/**
 * League subs (Jerrod 2026-12-15). A sub needs a Tee365 account and the
 * waiver, like every player. Two ways in, same link:
 *
 *   Ahead of time  the player opens tee365.org/league/sub, picks the night and
 *                  sends the link to whoever is filling in.
 *   On the night   the scorekeeper picks "Sub played" on the score card, which
 *                  shows the same link (and a QR code) for the sub to open.
 *
 * The sub signs in or creates an account, agrees to the waiver, and takes the
 * player's spot for that one match: the score card marks them as the sub
 * with a check, they get the night-before and card texts (door code, score
 * card link), and their sub page shows the door code once it exists.
 *
 * One live invite per player per match (league_subs_one_live). Cancelling
 * frees it. Service role only.
 */
export interface SubRow {
  id: string
  league_id: string
  match_id: string
  for_user_id: string
  token: string
  sub_user_id: string | null
  signed_at: string | null
  cancelled_at: string | null
}

export interface SignedSub { forUserId: string; subUserId: string; name: string; firstName: string }

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"
export function newSubToken(): string {
  const bytes = randomBytes(10)
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("")
}

export const subPath = (token: string) => `/league/sub/${token}`
export const subUrl = (token: string) => `tee365.org/league/sub/${token}`

/** The live invite for this player in this match, made if there isn't one. */
export async function ensureSubInvite(db: SupabaseClient, a: { leagueId: string; matchId: string; forUserId: string; createdBy: string }): Promise<SubRow> {
  const live = await liveInvite(db, a.matchId, a.forUserId)
  if (live) return live
  const { data, error } = await db.from("league_subs").insert({
    league_id: a.leagueId, match_id: a.matchId, for_user_id: a.forUserId, token: newSubToken(), created_by: a.createdBy,
  }).select("*").single()
  if (error) {
    // Two taps at once: the unique index let one through; use it.
    const again = await liveInvite(db, a.matchId, a.forUserId)
    if (again) return again
    throw new Error(error.message)
  }
  return data as SubRow
}

export async function liveInvite(db: SupabaseClient, matchId: string, forUserId: string): Promise<SubRow | null> {
  const { data } = await db.from("league_subs").select("*").eq("match_id", matchId).eq("for_user_id", forUserId).is("cancelled_at", null).maybeSingle()
  return (data as SubRow | null) ?? null
}

/** Signed subs for these matches: matchId -> forUserId -> sub. */
export async function signedSubs(db: SupabaseClient, matchIds: string[]): Promise<Map<string, Map<string, SignedSub>>> {
  const out = new Map<string, Map<string, SignedSub>>()
  if (!matchIds.length) return out
  const { data } = await db.from("league_subs")
    .select("match_id, for_user_id, sub_user_id, profiles!league_subs_sub_user_id_fkey(first_name, last_name)")
    .in("match_id", matchIds).is("cancelled_at", null).not("signed_at", "is", null)
  type R = { match_id: string; for_user_id: string; sub_user_id: string; profiles: { first_name: string; last_name: string } | null }
  for (const r of (data ?? []) as R[]) {
    const m = out.get(r.match_id) ?? new Map<string, SignedSub>()
    const first = r.profiles?.first_name ?? "Sub"
    m.set(r.for_user_id, { forUserId: r.for_user_id, subUserId: r.sub_user_id, firstName: first, name: `${first} ${r.profiles?.last_name ?? ""}`.trim() })
    out.set(r.match_id, m)
  }
  return out
}

/** The team a signed sub plays for in this match, or null. */
export async function subTeamFor(db: SupabaseClient, matchId: string, userId: string): Promise<string | null> {
  const { data } = await db.from("league_subs").select("for_user_id").eq("match_id", matchId).eq("sub_user_id", userId)
    .is("cancelled_at", null).not("signed_at", "is", null).maybeSingle()
  const forUser = (data as { for_user_id: string } | null)?.for_user_id
  if (!forUser) return null
  const { data: m } = await db.from("league_matches").select("league_id").eq("id", matchId).single()
  const { data: p } = await db.from("league_participants").select("team_id").eq("league_id", (m as { league_id: string }).league_id).eq("user_id", forUser).maybeSingle()
  return (p as { team_id: string | null } | null)?.team_id ?? null
}

/** A signed sub's match for today (Eastern), for the score card page. */
export async function subMatchToday(db: SupabaseClient, userId: string, today: string): Promise<string | null> {
  const { data } = await db.from("league_subs").select("match_id, league_matches!inner(league_weeks!inner(play_date))")
    .eq("sub_user_id", userId).is("cancelled_at", null).not("signed_at", "is", null)
  type R = { match_id: string; league_matches: { league_weeks: { play_date: string } } }
  const rows = (data ?? []) as R[]
  return rows.find((r) => r.league_matches.league_weeks.play_date === today)?.match_id
    ?? rows.filter((r) => r.league_matches.league_weeks.play_date < today).sort((a, b) => b.league_matches.league_weeks.play_date.localeCompare(a.league_matches.league_weeks.play_date))[0]?.match_id
    ?? null
}
