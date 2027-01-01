/**
 * The current Thursday Night League season, in one place. Every date, price
 * and week count that customers read (rules, league page, texts, emails,
 * announcements) comes from here, so next season is a change to this file
 * plus a new leagues row. The money actually charged comes from the leagues
 * row (price_per_session, prize_pool_per_session); keep the two in step.
 *
 * Winter 2027, decided by Jerrod 2026-12-07: first Thursday of January,
 * 8 weeks, $25 a player a night ($20 bay, $5 pot), signup closes the Monday
 * before week one.
 */
export const SEASON = {
  /** Used to key one-time announcement sends, so a new season sends again. */
  key: "winter-2027",
  /** Shown at the top of /league. */
  label: "Winter 2027",
  nights: [
    "2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28",
    "2027-02-04", "2027-02-11", "2027-02-18", "2027-02-25",
  ],
  /** Nights skipped inside the run (holidays). Shown on the rules page. */
  skipNote: "",
  signupClosesOn: "2027-01-04",
  pricePerNight: 25,
  bayShare: 20,
  potShare: 5,
  /** Free-hour prizes expire on this date. */
  prizeHoursGoodThrough: "2027-08-31",
  /** Low gross prize: rounds a team must play with both rostered players. */
  lowGrossMinRounds: 6,
} as const

export const LEARNING_WEEKS = 2
export const seasonWeeks = SEASON.nights.length
export const finaleWeek = seasonWeeks

function fmt(dateKey: string, opts: Intl.DateTimeFormatOptions): string {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts })
}

/** "Jan 7" */
export const shortDay = (d: string) => fmt(d, { month: "short", day: "numeric" })
/** "January 7" */
export const longDay = (d: string) => fmt(d, { month: "long", day: "numeric" })
/** "Thursday, January 7" */
export const weekdayDay = (d: string) => fmt(d, { weekday: "long", month: "long", day: "numeric" })

export const firstNight = SEASON.nights[0]
export const lastNight = SEASON.nights[SEASON.nights.length - 1]

/** "eight", for copy. */
export function weeksWord(n: number = seasonWeeks): string {
  return ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"][n] ?? String(n)
}

export const price = `$${SEASON.pricePerNight}`
export const priceForTwo = `$${SEASON.pricePerNight * 2}`
