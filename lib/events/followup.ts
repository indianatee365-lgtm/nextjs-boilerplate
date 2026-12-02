import type { SupabaseClient } from "@supabase/supabase-js"
import { sendFounderMessage } from "@/lib/resend/email"
import { sendEventText } from "@/lib/telnyx/sms"
import { logEvent } from "@/lib/observability/notify"
import type { EventRow } from "./index"

// Thank-you after a private event (2026-12-01, Jerrod: "I want it automatic").
// Sent by the events-daily cron the morning after (9 AM), or by hand from
// /admin/events/<id>. Asks for a Google review and for THEM to post photos
// and tag us: Tee365 never takes or keeps photos of guests (kids especially).
// Event bookings are skipped by the generic post-session feedback email, so
// this is the only ask they get.

export const GOOGLE_REVIEW_URL = "https://g.page/r/Cfqp3OPwaMWgEBM/review"
const HANDLE = "@tee365.mishawaka"

export function eventFollowupEmail(e: EventRow, reviewed: boolean) {
  return {
    subject: "Thanks for celebrating with us!",
    heading: "Thanks for coming out!",
    paragraphs: [
      `Thanks for having ${e.title} at Tee365. We hope everyone had a great time.`,
      ...(reviewed ? [] : ["If you have a minute, a Google review helps a small local business more than anything."]),
      `Got photos? We'd love to see them. Post them and tag ${HANDLE} on Instagram or Facebook.`,
      "Want to do it again? Just reply to this email and we'll set it up.",
    ],
    ctaText: reviewed ? undefined : "Leave a review",
    ctaUrl: reviewed ? undefined : GOOGLE_REVIEW_URL,
  }
}

export async function sendEventFollowup(
  db: SupabaseClient,
  e: EventRow,
  opts: { previewTo?: string } = {},
): Promise<{ ok: boolean; error?: string; to?: string; texted?: boolean }> {
  const to = opts.previewTo ?? e.contact_email ?? undefined
  const { data: prof } = await db.from("profiles").select("google_review_at, review_sms_sent_at").eq("id", e.user_id).maybeSingle()
  const p = prof as { google_review_at: string | null; review_sms_sent_at: string | null } | null
  const reviewed = Boolean(p?.google_review_at)
  const first = e.contact_name.split(" ")[0]
  let emailed = false
  if (to) {
    const m = eventFollowupEmail(e, reviewed)
    try {
      await sendFounderMessage({
        to,
        firstName: first,
        kind: opts.previewTo ? "event-followup-preview" : "event-followup",
        subject: opts.previewTo ? `[PREVIEW] ${m.subject}` : m.subject,
        heading: m.heading,
        paragraphs: m.paragraphs,
        ...(m.ctaUrl ? { ctaText: m.ctaText, ctaUrl: m.ctaUrl } : {}),
        replyTo: "info@tee365.org",
      })
      emailed = true
    } catch (err) {
      await logEvent(db, "event-followup-FAILED", `event=${e.id} to=${to} err=${String(err).slice(0, 200)}`)
      if (opts.previewTo) return { ok: false, error: "The email did not send." }
    }
  }
  if (opts.previewTo) {
    await logEvent(db, "event-followup-preview", `event=${e.id} to=${to}`)
    return { ok: true, to }
  }
  // One review text per customer, ever (same rule as the post-session text):
  // only when texts are OK, they haven't reviewed, and never had one. Claim first.
  let texted = false
  if (e.sms_ok && e.contact_phone && !reviewed && !p?.review_sms_sent_at) {
    const { data: claimed } = await db.from("profiles").update({ review_sms_sent_at: new Date().toISOString() })
      .eq("id", e.user_id).is("review_sms_sent_at", null).select("id")
    if (claimed?.length) {
      try {
        await sendEventText({
          to: e.contact_phone,
          kind: "event-followup-text",
          body: `Hi ${first}, it's jerrod at Tee365. Thanks for coming out for ${e.title}! If you have a sec, a quick Google review would mean a lot: ${GOOGLE_REVIEW_URL} - jerrod`,
        })
        texted = true
      } catch (err) {
        await logEvent(db, "event-followup-text-FAILED", `event=${e.id} err=${String(err).slice(0, 200)}`)
      }
    }
  }
  if (!emailed && !texted) return { ok: false, error: "Nothing sent (no email, and no review text due)." }
  await db.from("events").update({ followup_sent_at: new Date().toISOString() }).eq("id", e.id)
  await logEvent(db, "event-followup-sent", `event=${e.id} to=${to ?? "-"} emailed=${emailed} texted=${texted}`)
  return { ok: true, to: to ?? e.contact_phone ?? undefined, texted }
}
