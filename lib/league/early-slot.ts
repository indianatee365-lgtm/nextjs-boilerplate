import type { SupabaseClient } from "@supabase/supabase-js"
import { LEAGUE_SLUG, signupClosesAt, teeTimeLabel, normalizeTeeTime, type League } from "@/lib/league"
import { SEASON } from "@/lib/league/season"
import { sendLeaguePlayerText } from "@/lib/telnyx/sms"
import { sendLeagueCancelledEmail } from "@/lib/resend/email"
import { logEvent, notifyOwner } from "@/lib/observability/notify"

/**
 * Early tee time go/no-go (Jerrod 2026-12-30: "5:30 should auto cancel under
 * 4 teams. I'm not showing up for one bay and 2 teams to play each other for
 * 8 weeks."). Runs from the league-close-out cron the morning after signups
 * close. The waitlist is left alone (Jerrod, same day).
 *
 * Four or more teams at the early tee time (confirmed or waiting on a
 * partner): it runs, nothing changes.
 * Fewer:
 *   1. those teams withdrawn (players too), so they are never scheduled or
 *      charged (charges only run on league-night mornings)
 *   2. each player gets one text (email when there is no phone)
 *   3. every remaining all-bay Thursday league block starts 30 min before the
 *      late tee time instead, so the early hours sell again (also with 0 teams)
 * Every step checks what is already done, so a rerun never repeats one.
 */

export const EARLY_MIN_TEAMS = 4
const DONE_EVENT = `league-early-slot-decided-${SEASON.key}`
const MSG_EVENT = `league-early-slot-message-${SEASON.key}`
const BLOCK_REASON = "Thursday Night League"
const TZ = "America/Indiana/Indianapolis"

type Team = { id: string; name: string; tee_time: string; status: string; invite_token: string | null }

export function earlySlotCancelText(firstName: string, teamName: string, early: string): string {
  return `Hi ${firstName}, the ${early} Thursday Night League tee time didn't get the 4 teams it needs, so it won't run this season. ${teamName} is off the list and nothing was charged. Thanks for signing up, and sorry it didn't come together. - jerrod, Tee365`
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
const localHm = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

export async function runEarlySlotCheck(db: SupabaseClient, opts: { dry: boolean; now?: Date }) {
  const now = opts.now ?? new Date()
  const steps: string[] = []

  const { data: leagueRow } = await db.from("leagues").select("*").eq("slug", LEAGUE_SLUG).single()
  const league = leagueRow as (League & { id: string }) | null
  if (!league?.active) return { decision: "no-active-league", steps }

  const closes = signupClosesAt(league)
  if (!closes || now < closes) return { decision: "signups-still-open", closesAt: closes?.toISOString() ?? null, steps }

  const { data: done } = await db.from("admin_logs").select("id").eq("event", DONE_EVENT).limit(1)
  if ((done ?? []).length > 0) return { decision: "already-done", steps }

  const times = (league.tee_times ?? []).map(normalizeTeeTime).sort()
  if (times.length < 2) return { decision: "one-tee-time", steps }
  const early = times[0]
  const late = times[times.length - 1]

  const { data: teamRows } = await db.from("league_teams").select("id, name, tee_time, status, invite_token").eq("league_id", league.id)
  const earlyTeams = ((teamRows ?? []) as Team[]).filter((t) =>
    normalizeTeeTime(t.tee_time) === early && ["confirmed", "pending_partner"].includes(t.status)
    && !(t.invite_token ?? "").startsWith("rehearsal-"))

  if (earlyTeams.length >= EARLY_MIN_TEAMS) {
    steps.push(`go: ${earlyTeams.length} teams at ${teeTimeLabel(early)}`)
    if (!opts.dry) {
      await logEvent(db, DONE_EVENT, `decision=go teams=${earlyTeams.length}`)
      await notifyOwner(`League: ${teeTimeLabel(early)} has ${earlyTeams.length} teams, so it runs.`)
    }
    return { decision: "go", teams: earlyTeams.length, steps }
  }
  steps.push(`no-go: ${earlyTeams.length} teams at ${teeTimeLabel(early)} (needs ${EARLY_MIN_TEAMS})`)

  // Players on those teams.
  const teamIds = earlyTeams.map((t) => t.id)
  const { data: partRows } = teamIds.length
    ? await db.from("league_participants").select("user_id, team_id").in("team_id", teamIds).neq("status", "withdrawn")
    : { data: [] }
  const parts = (partRows ?? []) as { user_id: string; team_id: string }[]
  const { data: profRows } = parts.length
    ? await db.from("profiles").select("id, first_name, phone").in("id", parts.map((p) => p.user_id))
    : { data: [] }
  const profs = new Map(((profRows ?? []) as { id: string; first_name: string | null; phone: string | null }[]).map((p) => [p.id, p]))

  // 1. Withdraw the early teams and their players.
  steps.push(`withdraw: ${earlyTeams.map((t) => t.name).join(", ") || "none"}`)
  if (!opts.dry && teamIds.length) {
    await db.from("league_teams").update({ status: "withdrawn" }).in("id", teamIds)
    await db.from("league_participants").update({ status: "withdrawn" }).in("team_id", teamIds)
  }

  // 2. One message each (mark written before sending, removed on failure).
  const { data: sentRows } = await db.from("admin_logs").select("detail").eq("event", MSG_EVENT)
  const sent = new Set(((sentRows ?? []) as { detail: string }[]).map((r) => r.detail.split(" ")[0]))
  let messages = 0
  const noContact: string[] = []
  for (const p of parts) {
    const mark = `u=${p.user_id}`
    if (sent.has(mark)) continue
    const prof = profs.get(p.user_id)
    const firstName = (prof?.first_name ?? "").trim() || "there"
    const team = earlyTeams.find((t) => t.id === p.team_id)
    const body = earlySlotCancelText(firstName, team?.name ?? "Your team", teeTimeLabel(early))
    let email: string | null = null
    if (!prof?.phone) {
      const { data: au } = await db.auth.admin.getUserById(p.user_id)
      email = au?.user?.email ?? null
    }
    steps.push(`${prof?.phone ? "text" : email ? "email" : "NO CONTACT"} to ${firstName}`)
    if (!prof?.phone && !email) { noContact.push(firstName); continue }
    if (opts.dry) continue
    const { data: markRow } = await db.from("admin_logs").insert({ event: MSG_EVENT, detail: `${mark} via=${prof?.phone ? "sms" : "email"}` }).select("id").single()
    try {
      if (prof?.phone) await sendLeaguePlayerText({ to: prof.phone, body, kind: "league-early-slot-cancelled" })
      else await sendLeagueCancelledEmail({ to: email!, firstName, body, subject: "Thursday Night League update" })
      messages++
    } catch (e) {
      if (markRow) await db.from("admin_logs").delete().eq("id", (markRow as { id: string }).id)
      await logEvent(db, "league-early-slot-message-FAILED", `${mark} err=${String(e).slice(0, 200)}`)
    }
  }

  // 3. Thursday blocks start 30 min before the late tee time. Only blocks that
  // still start before that move, so a rerun moves nothing twice.
  const shift = minutes(late) - minutes(early)
  const newStartHm = minutes(late) - 30
  const { data: blockRows } = await db.from("blocked_times").select("id, starts_at, ends_at").is("bay_id", null).eq("reason", BLOCK_REASON).gte("starts_at", now.toISOString())
  const blocks = ((blockRows ?? []) as { id: string; starts_at: string; ends_at: string }[])
    .filter((b) => minutes(localHm(b.starts_at)) < newStartHm)
  steps.push(`${blocks.length} Thursday blocks now start ${teeTimeLabel(`${String(Math.floor(newStartHm / 60)).padStart(2, "0")}:${String(newStartHm % 60).padStart(2, "0")}`)}`)
  if (!opts.dry) {
    for (const b of blocks) {
      const moved = new Date(new Date(b.starts_at).getTime() + shift * 60_000)
      if (moved.getTime() < new Date(b.ends_at).getTime()) await db.from("blocked_times").update({ starts_at: moved.toISOString() }).eq("id", b.id)
    }
    await logEvent(db, DONE_EVENT, `decision=no-go teams=${earlyTeams.length} messages=${messages} blocks=${blocks.length}`)
    await notifyOwner(
      `League: ${teeTimeLabel(early)} had ${earlyTeams.length} team${earlyTeams.length === 1 ? "" : "s"} (needs ${EARLY_MIN_TEAMS}), so it's off. ` +
      (earlyTeams.length ? `Withdrawn and told (${messages} sent): ${earlyTeams.map((t) => t.name).join(", ")}. ` : "") +
      (noContact.length ? `No phone or email for: ${noContact.join(", ")}. ` : "") +
      `${blocks.length} Thursday blocks now start at ${teeTimeLabel(`${String(Math.floor(newStartHm / 60)).padStart(2, "0")}:${String(newStartHm % 60).padStart(2, "0")}`)}, so the early hours sell.`,
    )
  }
  return { decision: "no-go", teams: earlyTeams.length, steps }
}
