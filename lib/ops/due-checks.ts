import { SEASON } from "@/lib/league/season"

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

export const DUE_CHECKS: DueCheck[] = [leagueAnnouncements]
