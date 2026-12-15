/**
 * Starting 9-hole handicap from what a player told us at signup
 * (rules: lib/league/rules.ts, "Handicaps").
 *
 *   An 18-hole handicap index  -> half of it.
 *   A typical 18-hole score    -> (score - 72) / 2, never below 0.
 *
 * Capped at 27 strokes over 9 holes (3 a hole; Jerrod 2026-12-15, so true
 * beginners shooting 60s and 70s for nine get a fair match), rounded to one decimal. The commissioner
 * can adjust any starting handicap afterwards.
 */
export function startingNineHoleHandicap(basis: unknown, raw: unknown): { basis: "index" | "typical_score"; value: number; nine: number } | null {
  const value = Number(raw)
  if (!Number.isFinite(value)) return null
  if (basis === "index") {
    if (value < -5 || value > 54) return null
    return { basis, value, nine: round1(Math.min(NINE_MAX, value / 2)) }
  }
  if (basis === "typical_score") {
    if (value < 55 || value > 160) return null
    return { basis, value, nine: round1(Math.min(NINE_MAX, Math.max(0, (value - 72) / 2))) }
  }
  return null
}

export const NINE_MAX = 27

function round1(n: number): number {
  return Math.round(n * 10) / 10
}
