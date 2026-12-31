import { SEASON, finaleWeek, firstNight, LEARNING_WEEKS } from "@/lib/league/season"
import { addDaysToDateKey, easternDateKey } from "@/lib/time/eastern"

/**
 * Things that must happen by a date, checked once a day by
 * /api/cron/due-checks. Anything overdue texts Jerrod (one text per item per
 * day) until it is done or no longer matters.
 *
 * Why (2026-12-15): the winter 2027 league members email (due 12/11) and
 * public email (due 12/14) never went out. Nothing was wrong with the code;
 * the send was simply never switched on, and nothing noticed. Add a check here
 * for any future one-time send or deadline that a person has to remember.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export type DueResult = { id: string; message: string }

type DueCheck = (db: Db, now: Date) => Promise<DueResult[]>

/** Grace after a window opens before the send counts as missed. */
const GRACE_MS = 3 * 60 * 60 * 1000

async function eventCount(db: Db, event: string): Promise<number> {
  const { count } = await db.from("admin_logs").select("id", { count: "exact", head: true }).eq("event", event)
  return count ?? 0
}

/** Each league signup window that has opened needs its announcement sent. */
const leagueAnnouncements: DueCheck = async (db, now) => {
  const { data: league } = await db.from("leagues")
    .select("active, founders_opens_at, members_opens_at, public_opens_at")
    .eq("slug", "thursday-night").maybeSingle()
  if (!league?.active) return []
  // After signup closes an announcement no longer helps.
  if (now.getTime() > new Date(`${SEASON.signupClosesOn}T23:59:59-05:00`).getTime()) return []

  const windows = [
    { name: "founders", opensAt: league.founders_opens_at, event: `league-founders-announcement-sent-${SEASON.key}`, how: "league-founders-announcement" },
    { name: "members", opensAt: league.members_opens_at, event: `league-members-announcement-email-sent-${SEASON.key}`, how: "league-announcement?audience=members (approval switch on /admin/league)" },
    { name: "public", opensAt: league.public_opens_at, event: `league-public-announcement-email-sent-${SEASON.key}`, how: "league-announcement?audience=public (approval switch on /admin/league)" },
  ]
  const out: DueResult[] = []
  for (const w of windows) {
    if (!w.opensAt) continue
    const opens = new Date(w.opensAt)
    if (now.getTime() < opens.getTime() + GRACE_MS) continue
    if ((await eventCount(db, w.event)) > 0) continue
    const day = opens.toLocaleDateString("en-US", { month: "numeric", day: "numeric", timeZone: "America/Indiana/Indianapolis" })
    out.push({
      id: `league-${w.name}-${SEASON.key}`,
      message: `League ${w.name} announcement (${SEASON.key}) was due ${day} and has not gone out. Send: ${w.how}.`,
    })
  }
  return out
}

/**
 * League season steps a person has to do (audit 2026-12-15):
 *  - free agents still unpaired in the last 3 days before signup closes
 *  - schedule not generated after signups close
 *  - a week's course still "To be picked" 14 days out
 *  - a week's scorecard (par + hole handicap, all 9 holes) missing 7 days out
 *  - finale not built the day after the last regular week
 */
const leagueMilestones: DueCheck = async (db, now) => {
  const { data: league } = await db.from("leagues").select("id, active").eq("slug", "thursday-night").maybeSingle()
  if (!league?.active) return []
  const today = easternDateKey(now)
  const out: DueResult[] = []
  const short = (k: string) => new Date(`${k}T12:00:00Z`).toLocaleDateString("en-US", { month: "numeric", day: "numeric", timeZone: "UTC" })

  if (today >= addDaysToDateKey(SEASON.signupClosesOn, -3) && today <= SEASON.signupClosesOn) {
    const { data: fa } = await db.from("league_free_agents").select("name").eq("league_id", league.id).eq("status", "waiting")
    const names = ((fa ?? []) as { name: string }[]).map((r) => r.name)
    if (names.length) out.push({ id: `league-free-agents-${SEASON.key}`, message: `League signup closes ${short(SEASON.signupClosesOn)} and ${names.length} free agent${names.length === 1 ? " is" : "s are"} still unpaired: ${names.join(", ")}. Pair or tell them on /admin/league.` })
  }

  if (today > SEASON.signupClosesOn && today < firstNight) {
    const { data: decided } = await db.from("admin_logs").select("id").eq("event", `league-early-slot-decided-${SEASON.key}`).limit(1)
    if ((decided ?? []).length === 0) out.push({ id: `league-early-slot-${SEASON.key}`, message: `League signups closed ${short(SEASON.signupClosesOn)} but the early tee time go/no-go (needs 4 teams) did not run. Check /api/cron/league-close-out?dry=1.` })
  }

  const { count: matchCount } = await db.from("league_matches").select("id", { count: "exact", head: true }).eq("league_id", league.id)
  if (today > SEASON.signupClosesOn && today < firstNight && (matchCount ?? 0) === 0) {
    out.push({ id: `league-schedule-${SEASON.key}`, message: `League signups closed ${short(SEASON.signupClosesOn)} but the schedule is not generated. Week 1 is ${short(firstNight)}. Press Generate schedule on /admin/league.` })
  }

  const { data: weeks } = await db.from("league_weeks").select("id, week_no, play_date, kind, course, holes, cancelled").eq("league_id", league.id).order("week_no")
  type W = { id: string; week_no: number; play_date: string; kind: string; course: string | null; holes: { par?: number | null; hcp?: number | null }[] | null; cancelled: boolean }
  const ws = (weeks ?? []) as W[]
  for (const w of ws) {
    if (w.cancelled || today >= w.play_date) continue
    if (today >= addDaysToDateKey(w.play_date, -14) && (!w.course || /to be picked/i.test(w.course))) {
      out.push({ id: `league-course-${w.id}`, message: `League week ${w.week_no} (${short(w.play_date)}) has no course picked. Install it on all 4 bays and set it on /admin/league/weeks.` })
    }
    const filled = (w.holes ?? []).filter((h) => h && h.par && h.hcp).length
    if (today >= addDaysToDateKey(w.play_date, -7) && filled < 9) {
      out.push({ id: `league-scorecard-${w.id}`, message: `League week ${w.week_no} (${short(w.play_date)}) scorecard: par + hole handicap entered for ${filled}/9 holes. Scoring needs all 9. Enter them on /admin/league/weeks.` })
    }
  }

  // A/B locks itself (hourly autoconfirm cron) once the learning weeks are
  // confirmed. If the first match week is a day out and a team still has no
  // A/B, something is stuck (an unconfirmed or disputed result).
  const firstMatch = ws.find((w) => w.week_no === LEARNING_WEEKS + 1)
  if (firstMatch && !firstMatch.cancelled && today >= addDaysToDateKey(firstMatch.play_date, -1) && today <= firstMatch.play_date) {
    const { data: teams } = await db.from("league_teams").select("id").eq("league_id", league.id).eq("status", "confirmed")
    const { data: parts } = await db.from("league_participants").select("team_id, ab").eq("league_id", league.id)
    const ids = new Set(((teams ?? []) as { id: string }[]).map((t) => t.id))
    const missing = new Set(((parts ?? []) as { team_id: string | null; ab: string | null }[]).filter((p) => p.team_id && ids.has(p.team_id) && !p.ab).map((p) => p.team_id))
    if (missing.size) out.push({ id: `league-ab-${SEASON.key}`, message: `League week ${firstMatch.week_no} (${short(firstMatch.play_date)}) starts A/B matches but ${missing.size} team${missing.size === 1 ? " has" : "s have"} no A/B yet. Usually a week 1-2 score card not confirmed: check /admin/league/weeks.` })
  }

  const fin = ws.find((w) => w.kind === "finale")
  const last = ws.filter((w) => fin && w.week_no < fin.week_no && !w.cancelled).pop()
  if (fin && last && today > last.play_date && today < fin.play_date) {
    const { count } = await db.from("league_matches").select("id", { count: "exact", head: true }).eq("week_id", fin.id)
    if ((count ?? 0) === 0) out.push({ id: `league-finale-${SEASON.key}`, message: `League finale (week ${finaleWeek}, ${short(fin.play_date)}) is not built. Press Build finale on /admin/league.` })
  }
  return out
}


/**
 * Fixed-date business deadlines (taxes, filings). Texts from `warnFrom` until
 * the deadline is marked done or `stopAfter` passes. Mark one done by adding
 * an admin_logs row with event `deadline-done-<id>` (Claude does this when
 * Jerrod says it is handled).
 *
 * Added 2026-12-29 with the monthly bookkeeping close: 1099s for 2026
 * payments are the first one. Payee list + amounts: ledger "1099 list" sheet
 * (vault projects/tee365/ledger). Threshold for 2026 payments is $2,000.
 */
const DEADLINES = [
  {
    id: "1099s-2026",
    warnFrom: "2027-01-25",
    due: "2027-02-01",
    stopAfter: "2027-03-31",
    message: "2026 1099-NEC/MISC forms are due to payees and the IRS by Mon 2/1 (landlord, contractors over $2,000 - see the ledger 1099 list). Tell Claude when they are filed.",
  },
]

const fixedDeadlines: DueCheck = async (db, now) => {
  const today = easternDateKey(now)
  const out: DueResult[] = []
  for (const d of DEADLINES) {
    if (today < d.warnFrom || today > d.stopAfter) continue
    if ((await eventCount(db, `deadline-done-${d.id}`)) > 0) continue
    out.push({ id: `deadline-${d.id}`, message: (today > d.due ? "OVERDUE: " : "") + d.message })
  }
  return out
}

export const DUE_CHECKS: DueCheck[] = [leagueAnnouncements, leagueMilestones, fixedDeadlines]
