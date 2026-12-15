import { NextRequest, NextResponse } from "next/server"
import QRCode from "qrcode"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { loadMatch } from "@/lib/league/matches"
import { recordLeagueWaiver } from "@/lib/league/waiver"
import { ensureSubInvite, subUrl, type SubRow } from "@/lib/league/subs"
import { sendLeaguePlayerText } from "@/lib/telnyx/sms"
import { teeTimeLabel } from "@/lib/league"
import { logEvent, logFailure, notifyOwner } from "@/lib/observability/notify"

/**
 * League subs (lib/league/subs.ts).
 *   action=invite  {matchId, forUserId}  a player in the match (for themselves
 *                  or anyone in it, e.g. the scorekeeper on the night) or an
 *                  admin gets the sub link. Returns the link and a QR code.
 *   action=cancel  {token}               same people; frees the spot.
 *   action=accept  {token, agreedToWaiver}  the signed-in sub takes the spot.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 })
  const body = await request.json().catch(() => ({}))
  // League tables are newer than lib/supabase/types.ts, so this client is untyped.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const { data: prof } = await db.from("profiles").select("role, first_name, last_name, phone, sms_consent").eq("id", user.id).single()
  const me = prof as { role: string; first_name: string; last_name: string; phone: string | null; sms_consent: boolean }
  const isAdmin = me?.role === "admin"

  if (body.action === "invite" || body.action === "cancel") {
    let matchId = typeof body.matchId === "string" ? body.matchId : ""
    let forUserId = typeof body.forUserId === "string" ? body.forUserId : ""
    let row: SubRow | null = null
    if (body.action === "cancel") {
      const { data } = await db.from("league_subs").select("*").eq("token", String(body.token ?? "")).maybeSingle()
      row = data as SubRow | null
      if (!row || row.cancelled_at) return NextResponse.json({ error: "That sub link isn't active" }, { status: 404 })
      matchId = row.match_id
      forUserId = row.for_user_id
    }
    const view = await loadMatch(db, matchId)
    if (!view) return NextResponse.json({ error: "Match not found" }, { status: 404 })
    const players = [...view.home.players, ...(view.away?.players ?? [])]
    if (!players.some((p) => p.userId === forUserId)) return NextResponse.json({ error: "That player isn't in this match" }, { status: 400 })
    if (!isAdmin && !players.some((p) => p.userId === user.id)) return NextResponse.json({ error: "You're not in this match" }, { status: 403 })
    if (view.result?.status === "confirmed") return NextResponse.json({ error: "This match is already final" }, { status: 409 })
    if (view.week.cancelled) return NextResponse.json({ error: "This league night was cancelled" }, { status: 400 })

    if (body.action === "cancel") {
      await db.from("league_subs").update({ cancelled_at: new Date().toISOString() }).eq("id", row!.id)
      await logEvent(db, "league-sub-cancelled", `match=${matchId} for=${forUserId} by=${user.id}`)
      return NextResponse.json({ ok: true })
    }
    const { data: m } = await db.from("league_matches").select("league_id").eq("id", matchId).single()
    const inv = await ensureSubInvite(db, { leagueId: (m as { league_id: string }).league_id, matchId, forUserId, createdBy: user.id })
    const url = `https://${subUrl(inv.token)}`
    const qr = await QRCode.toString(url, { type: "svg", margin: 1, color: { dark: "#000000", light: "#ffffff" } })
    return NextResponse.json({ ok: true, token: inv.token, url: subUrl(inv.token), qr, signed: Boolean(inv.signed_at) })
  }

  if (body.action === "accept") {
    if (body.agreedToWaiver !== true) return NextResponse.json({ error: "Agree to the waiver to continue" }, { status: 400 })
    const { data } = await db.from("league_subs").select("*").eq("token", String(body.token ?? "")).maybeSingle()
    const row = data as SubRow | null
    if (!row || row.cancelled_at) return NextResponse.json({ error: "This sub link isn't active anymore. Ask for a new one." }, { status: 404 })
    if (row.sub_user_id && row.sub_user_id !== user.id) return NextResponse.json({ error: "Someone else already took this spot." }, { status: 409 })
    const view = await loadMatch(db, row.match_id)
    if (!view) return NextResponse.json({ error: "Match not found" }, { status: 404 })
    if (view.result?.status === "confirmed") return NextResponse.json({ error: "This match is already final" }, { status: 409 })
    const players = [...view.home.players, ...(view.away?.players ?? [])]
    if (players.some((p) => p.userId === user.id)) return NextResponse.json({ error: "You're already playing in this match, so you can't sub in it." }, { status: 400 })

    await recordLeagueWaiver(db, user.id)
    const { data: upd } = await db.from("league_subs").update({ sub_user_id: user.id, signed_at: new Date().toISOString() })
      .eq("id", row.id).is("cancelled_at", null).or(`sub_user_id.is.null,sub_user_id.eq.${user.id}`).select("id")
    if (!upd?.length) return NextResponse.json({ error: "Someone else already took this spot." }, { status: 409 })

    const forP = players.find((p) => p.userId === row.for_user_id)
    const subName = `${me.first_name} ${me.last_name}`.trim()
    await logEvent(db, "league-sub-signed", `match=${row.match_id} for=${row.for_user_id} sub=${user.id}`)
    await notifyOwner(`League sub: ${subName} signed the waiver to play for ${forP?.name ?? "a player"} (${view.home.name} vs ${view.away?.name ?? "bye"}, ${view.week.playDate}).`)
    // Let the player who's out know their spot is covered. A failed text never fails the accept.
    try {
      const { data: fp } = await db.from("profiles").select("first_name, phone, sms_consent").eq("id", row.for_user_id).single()
      const f = fp as { first_name: string; phone: string | null; sms_consent: boolean } | null
      if (f?.phone && f.sms_consent) {
        const day = new Date(`${view.week.playDate}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" })
        await sendLeaguePlayerText({ to: f.phone, body: `Hi ${f.first_name}, ${me.first_name} signed in as your league sub for ${day} at ${teeTimeLabel(view.teeTime)}. They'll get the door code and the score card link.\n- jerrod`, kind: "league-sub-signed" })
      }
    } catch (e) {
      await logFailure(db, "league-sub-text-FAILED", `match=${row.match_id} err=${String(e).slice(0, 200)}`)
    }
    return NextResponse.json({ ok: true })
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 })
}
