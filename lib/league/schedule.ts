/**
 * Season schedule for the Thursday Night League (rules: lib/league/rules.ts).
 *
 * Each tee time is its own pod of up to 8 teams. Every week before the
 * finale is a round robin inside the pod (circle method); the admin page
 * passes the week count from lib/league/season.ts (winter 2027: weeks 1 to 7,
 * which is exactly one full round robin for 8 teams). Smaller pods repeat the
 * rotation. With an odd count one team sits out each week (a bye,
 * away = null). The finale (position round) is built from the standings
 * after the last regular week by buildFinale.
 *
 * Two teams share a bay. Bays rotate week to week so nobody is parked on the
 * same bay all season. Pure functions, no database.
 */
export interface Pairing {
  home: string
  away: string | null // null = bye
}

/** Round robin rounds for these team ids. Each round pairs everyone once. */
export function roundRobin(teamIds: string[]): Pairing[][] {
  const ids: (string | null)[] = [...teamIds]
  if (ids.length < 2) return ids.length === 1 ? [[{ home: ids[0]!, away: null }]] : []
  if (ids.length % 2 === 1) ids.push(null)
  const n = ids.length
  const rounds: Pairing[][] = []
  const rot = ids.slice(1)
  for (let r = 0; r < n - 1; r++) {
    const order = [ids[0], ...rot]
    const round: Pairing[] = []
    for (let i = 0; i < n / 2; i++) {
      const a = order[i]
      const b = order[n - 1 - i]
      // Alternate home/away by round so it evens out.
      const [home, away] = r % 2 === 0 ? [a, b] : [b, a]
      if (home === null && away === null) continue
      if (home === null) round.push({ home: away!, away: null })
      else round.push({ home, away })
    }
    rounds.push(round)
    rot.unshift(rot.pop()!)
  }
  return rounds
}

export interface ScheduledMatch {
  weekNo: number
  teeTime: string
  bayNumber: number | null
  home: string
  away: string | null
}

/**
 * Weeks 1..weeks for every tee time. Bays: the real matches in a pod are
 * spread over bays 1-4 and shifted by one each week.
 */
export function buildSeason(teamsByTeeTime: Record<string, string[]>, weeks: number, bays = 4): ScheduledMatch[] {
  const out: ScheduledMatch[] = []
  for (const [teeTime, teamIds] of Object.entries(teamsByTeeTime)) {
    const rounds = roundRobin(teamIds)
    if (rounds.length === 0) continue
    for (let w = 0; w < weeks; w++) {
      const round = rounds[w % rounds.length]
      let slot = 0
      for (const p of round) {
        const bayNumber = p.away === null ? null : ((slot + w) % bays) + 1
        if (p.away !== null) slot++
        out.push({ weekNo: w + 1, teeTime, bayNumber, home: p.home, away: p.away })
      }
    }
  }
  return out
}

/**
 * Finale (position round) for one tee time. rankedTeamIds is in standings
 * order: 1st plays 2nd, 3rd plays 4th, and so on. With an odd count the
 * last team gets a bye. Matches go on bays 1-4 in order.
 */
export function buildFinale(teeTime: string, rankedTeamIds: string[], weekNo: number, bays = 4): ScheduledMatch[] {
  const out: ScheduledMatch[] = []
  for (let i = 0; i < rankedTeamIds.length; i += 2) {
    const away = rankedTeamIds[i + 1] ?? null
    out.push({ weekNo, teeTime, bayNumber: away === null ? null : (Math.floor(i / 2) % bays) + 1, home: rankedTeamIds[i], away })
  }
  return out
}
