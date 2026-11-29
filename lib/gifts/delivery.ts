import { sendFounderMessage, sendGiftCardEmail } from "@/lib/resend/email"
import { logEvent, logFailure, notifyOwner } from "@/lib/observability/notify"
import { deliverAt, deliverDateLabel, GIFT_DELIVER_TIME_LABEL } from "@/lib/gifts/deliver-date"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

/**
 * Dated gift emails (2026-11-28). The card or hours are created the moment
 * the buyer pays (so the money is never in limbo); only the recipient's email
 * waits. It sits in gift_deliveries until /api/cron/gift-deliveries sends it
 * at 7 AM Eastern on the chosen day. One row per payment (unique
 * stripe_payment_id), so a webhook retry can't schedule it twice.
 */
export type GiftEmail = (
  | { template: "gift_card"; args: Parameters<typeof sendGiftCardEmail>[0] }
  | { template: "founder"; args: Parameters<typeof sendFounderMessage>[0] }
) & {
  /** When set, the buyer is told once the gift has been delivered. */
  notice?: { buyerName: string; recipientName: string; what: string }
}

export interface DeliveredNotice {
  buyerEmail: string
  buyerName: string
  recipientName: string
  recipientEmail: string
  what: string // "a $100 Tee365 gift card", "10 hours of golf"
  /** True when it went out on a date the buyer picked. */
  scheduled: boolean
}

/**
 * Tells the buyer their gift just reached the recipient's inbox (right-away
 * gifts and dated ones alike). Skipped when they bought it for themselves.
 * Best effort: never throws.
 */
export async function sendGiftDeliveredNotice(db: Db, n: DeliveredNotice): Promise<void> {
  if (n.buyerEmail.trim().toLowerCase() === n.recipientEmail.trim().toLowerCase()) return
  try {
    await sendFounderMessage({
      to: n.buyerEmail,
      firstName: n.buyerName,
      subject: `Your gift was delivered to ${n.recipientName}`,
      heading: "Your gift was delivered",
      paragraphs: [
        `We just emailed ${n.recipientName} (${n.recipientEmail}) ${n.what} from you${n.scheduled ? ", right on schedule" : ""}.`,
        "If they can't find it, ask them to check spam or promotions for an email from Tee365. Or just reply here and we'll resend it.",
      ],
      replyTo: "info@tee365.org",
      kind: "gift-delivered",
    })
  } catch (e) {
    await logFailure(db, "gift-delivered-notice-FAILED", `to=${n.buyerEmail} err=${String(e).slice(0, 200)}`,
      `The "your gift was delivered" email to ${n.buyerEmail} failed. The gift itself did go out to ${n.recipientEmail}.`)
  }
}

async function sendGiftEmail(email: GiftEmail): Promise<void> {
  if (email.template === "gift_card") await sendGiftCardEmail(email.args)
  else await sendFounderMessage(email.args)
}

/**
 * Queues a gift email for its delivery date. Returns true when it was newly
 * queued, false when this payment was already queued (webhook retry).
 * Alerts Jerrod and returns false if the row could not be saved.
 */
export async function scheduleGiftDelivery(db: Db, d: {
  kind: "gift_card" | "hour_pack"
  stripePaymentId: string
  deliverOn: string
  recipientEmail: string
  buyerEmail?: string | null
  email: GiftEmail
}): Promise<boolean> {
  const { error } = await db.from("gift_deliveries").insert({
    kind: d.kind,
    stripe_payment_id: d.stripePaymentId,
    send_at: deliverAt(d.deliverOn).toISOString(),
    recipient_email: d.recipientEmail,
    buyer_email: d.buyerEmail ?? null,
    payload: d.email,
  })
  if (error) {
    if ((error as { code?: string }).code === "23505") return false
    await logFailure(db, "gift-delivery-schedule-FAILED", `pi=${d.stripePaymentId} to=${d.recipientEmail} on=${d.deliverOn} err=${JSON.stringify(error).slice(0, 200)}`,
      `ALERT A gift for ${d.recipientEmail} was paid for and created, but its ${deliverDateLabel(d.deliverOn)} email could NOT be scheduled (pi ${d.stripePaymentId}). Send it by hand on that day.`)
    return false
  }
  await logEvent(db, "gift-delivery-scheduled", `pi=${d.stripePaymentId} kind=${d.kind} to=${d.recipientEmail} on=${d.deliverOn}`)
  return true
}

/** Tells the buyer their gift is set for its date. Best effort. */
export async function sendGiftScheduledNotice(db: Db, n: {
  buyerEmail: string
  buyerName: string
  recipientName: string
  recipientEmail: string
  what: string // "a $100 gift card", "10 hours of golf"
  code: string | null
  deliverOn: string
}): Promise<void> {
  const when = `${deliverDateLabel(n.deliverOn)} at ${GIFT_DELIVER_TIME_LABEL} Eastern`
  try {
    await sendFounderMessage({
      to: n.buyerEmail,
      firstName: n.buyerName,
      subject: `Your gift for ${n.recipientName} arrives ${deliverDateLabel(n.deliverOn)}`,
      heading: "Your gift is scheduled",
      paragraphs: [
        `Thanks! Here's exactly what happens: on ${when}, we email ${n.recipientName} (${n.recipientEmail}) ${n.what} from you. Nothing is sent to them before then.`,
        "We'll email you again the moment it's delivered.",
        ...(n.code ? [`Want to hand it over in person instead? Their code is ${n.code}. It already works, so keep it somewhere safe.`] : []),
        "Need to change the date or the email address? Just reply to this email.",
      ],
      replyTo: "info@tee365.org",
      kind: "gift-scheduled",
    })
  } catch (e) {
    await logFailure(db, "gift-scheduled-notice-FAILED", `to=${n.buyerEmail} err=${String(e).slice(0, 200)}`,
      `The "your gift is scheduled" email to ${n.buyerEmail} failed. The gift itself is still scheduled for ${deliverDateLabel(n.deliverOn)}.`)
  }
}

type DueRow = { id: string; kind: string; stripe_payment_id: string; recipient_email: string; buyer_email: string | null; attempts: number; payload: GiftEmail }

/**
 * Sends every queued gift whose time has come. Each row is claimed first
 * (attempts+1 while unsent), so two overlapping cron runs can't both send it.
 */
export async function sendDueGiftDeliveries(db: Db, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  const { data: due, error } = await db
    .from("gift_deliveries")
    .select("id, kind, stripe_payment_id, recipient_email, buyer_email, attempts, payload")
    .is("sent_at", null)
    .lte("send_at", now.toISOString())
    .lt("attempts", 5)
    .order("send_at")
    .limit(50)
  if (error) throw new Error(`gift_deliveries read failed: ${error.message}`)

  let sent = 0
  let failed = 0
  for (const row of (due ?? []) as DueRow[]) {
    const { data: claimed } = await db
      .from("gift_deliveries")
      .update({ attempts: row.attempts + 1 })
      .eq("id", row.id)
      .eq("attempts", row.attempts)
      .is("sent_at", null)
      .select("id")
    if (!claimed?.length) continue
    try {
      await sendGiftEmail(row.payload)
      await db.from("gift_deliveries").update({ sent_at: new Date().toISOString(), last_error: null }).eq("id", row.id)
      await logEvent(db, "gift-delivery-sent", `pi=${row.stripe_payment_id} kind=${row.kind} to=${row.recipient_email}`)
      sent++
      const notice = row.payload.notice
      if (notice && row.buyer_email) {
        await sendGiftDeliveredNotice(db, { ...notice, buyerEmail: row.buyer_email, recipientEmail: row.recipient_email, scheduled: true })
      }
    } catch (e) {
      failed++
      const msg = String(e).slice(0, 300)
      await db.from("gift_deliveries").update({ last_error: msg }).eq("id", row.id)
      if (row.attempts + 1 === 3) {
        await notifyOwner(`ALERT Scheduled gift email to ${row.recipient_email} failed 3 times (pi ${row.stripe_payment_id}). Last error: ${msg.slice(0, 120)}`)
      }
    }
  }
  return { sent, failed }
}
