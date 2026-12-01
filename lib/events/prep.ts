import type { SupabaseClient } from "@supabase/supabase-js"
import { sendFounderMessage } from "@/lib/resend/email"
import { sendEventText } from "@/lib/telnyx/sms"
import { logEvent } from "@/lib/observability/notify"
import { DEFAULT_HOST_RATE, EVENT_BAYS_EARLY_MIN, EVENT_BUFFER_MIN, eventBayNames, eventUrl, money, whenLabel, type EventRow } from "./index"

// What-to-expect email for a private event (2026-12-01). Before this, an
// event customer got a payment link, a receipt and a door code, and nothing
// that told them how the night works or asked what they needed. Sent by hand
// by the events-daily cron 7 days before (or the first morning after booking,
// if booked later), or by hand from /admin/events/<id>.
// The host question is optional: leave it off when a host is already booked
// or Jerrod is going to be there anyway.

const TZ = "America/Indiana/Indianapolis"
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })

export function eventPrepEmail(e: EventRow, bays: string[], askHost: boolean) {
  const start = new Date(e.starts_at).getTime()
  const end = new Date(e.ends_at).getTime()
  const opens = clock(start - EVENT_BUFFER_MIN * 60000)
  const closes = clock(end + EVENT_BUFFER_MIN * 60000)
  const bayText = bays.length === 1
    ? bays[0]
    : bays.length === 4 ? "all 4 bays are yours" : `${bays.length} bays (${bays.join(", ")})`
  const rate = Number(e.host_rate) || DEFAULT_HOST_RATE
  const b = (lines: string[]) => lines.map((l) => `&bull; ${l}`).join("<br>")

  const questions = [
    "Bringing food or a cake? Let us know if you'd like a few tables set out.",
    ...(askHost
      ? [`Would you like a host for part of the event? A host runs the bays and helps everyone get going. It's ${money(rate)} an hour.`]
      : []),
    "Anything else that would make it a great time?",
  ]

  return {
    subject: `Getting ready for ${e.title} at Tee365`,
    heading: "Getting ready for your event",
    paragraphs: [
      `We're looking forward to ${e.title}! Here's what to expect, plus a few quick questions so everything is ready when you arrive.`,
      `<strong style="color:#fff;">The basics</strong><br>` + b([
        `${whenLabel(e.starts_at, e.ends_at)}, ${bayText}.`,
        `Doors open at ${opens} so you can set up, and the bays turn on at ${clock(start - EVENT_BAYS_EARLY_MIN * 60000)} so you can start playing early. You have until ${closes} to pack up.`,
        "Your door code comes by text and email about an hour before your start. There's no staff on site, so if you need anything, call (574) 444-9365.",
        "Pick the driving range or a course right on each bay's screen. Up to 4 players per bay works best.",
      ]),
      `<strong style="color:#fff;">Good to know</strong><br>` + b([
        "Clubs: bring your own, or use our free loaner sets at Clubbie Corner, including left-handed and kids' clubs. Loaner sets are shared.",
        "Food and cake are welcome. We don't have a fridge, so bring a cooler for drinks. No glass bottles and no alcohol, please.",
        "Please no confetti or glitter, and nothing taped or stuck to the walls or screens.",
        "Kids under 16 need an adult there for the whole event.",
        "Before you head out, please toss your trash and pick up tees and balls. With no staff on site, the next group walks into the room you leave behind.",
      ]),
      `<strong style="color:#fff;">A few quick questions</strong> (just reply to this email)<br>` +
        questions.map((q, i) => `${i + 1}. ${q}`).join("<br>"),
    ],
    ctaText: "Your event details",
    ctaUrl: eventUrl(e.token),
  }
}

export async function sendEventPrep(
  db: SupabaseClient,
  e: EventRow,
  opts: { askHost: boolean; previewTo?: string },
): Promise<{ ok: boolean; error?: string; to?: string; texted?: boolean }> {
  const to = opts.previewTo ?? e.contact_email
  if (!to) return { ok: false, error: "No email on this event." }
  const bays = await eventBayNames(db, e.id)
  const m = eventPrepEmail(e, bays, opts.askHost)
  const first = e.contact_name.split(" ")[0]
  try {
    await sendFounderMessage({
      to,
      firstName: first,
      kind: opts.previewTo ? "event-prep-preview" : "event-prep",
      subject: opts.previewTo ? `[PREVIEW] ${m.subject}` : m.subject,
      heading: m.heading,
      paragraphs: m.paragraphs,
      ctaText: m.ctaText,
      ctaUrl: m.ctaUrl,
      replyTo: "info@tee365.org",
    })
  } catch (err) {
    await logEvent(db, "event-prep-FAILED", `event=${e.id} to=${to} err=${String(err).slice(0, 200)}`)
    return { ok: false, error: "The email did not send." }
  }
  let texted = false
  if (!opts.previewTo) {
    await db.from("events").update({ prep_sent_at: new Date().toISOString() }).eq("id", e.id)
    // Designed emails tend to land in Gmail's Promotions tab or spam, so a
    // short text points them at it (2026-12-01, Jerrod). Only with texts OK.
    if (e.sms_ok && e.contact_phone) {
      const day = new Date(e.starts_at).toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "short", day: "numeric" })
      try {
        await sendEventText({
          to: e.contact_phone,
          kind: "event-prep-text",
          body: `Hi ${first}, it's jerrod at Tee365. I just emailed you a what-to-expect for ${e.title} on ${day}, with a couple quick questions. If you don't see it, check your Promotions or spam folder. - jerrod`,
        })
        texted = true
      } catch (err) {
        await logEvent(db, "event-prep-text-FAILED", `event=${e.id} err=${String(err).slice(0, 200)}`)
      }
    }
  }
  await logEvent(db, opts.previewTo ? "event-prep-preview" : "event-prep-sent", `event=${e.id} to=${to} askHost=${opts.askHost} texted=${texted}`)
  return { ok: true, to, texted }
}
