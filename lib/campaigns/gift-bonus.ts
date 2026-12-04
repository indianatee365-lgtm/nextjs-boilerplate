import { randomBytes } from "crypto"
import { sendGiftCardEmail } from "@/lib/resend/email"
import { logEvent, logFailure } from "@/lib/observability/notify"
import { scheduleGiftDelivery } from "@/lib/gifts/delivery"
import { easternWallToUtc } from "@/lib/events"
import { DAY_NAMES, dateWord, type GiftCardSale } from "./rules"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

/**
 * Gift card bonus from a campaign sale (Admin > Campaigns), the reusable
 * version of the 2026 Black Friday bonus (lib/promos/holiday-bonus.ts).
 *
 * The rules travel in the Stripe payment's metadata, stamped when the buyer
 * started checkout, so the card is issued on the terms the buyer saw even if
 * the sale ends or is edited before the payment clears.
 */

export function bonusMetadata(campaignId: string, campaignName: string, g: GiftCardSale, bonusDollars: number): Record<string, string> {
  if (bonusDollars <= 0) return {}
  return {
    campaignId,
    bonusAmount: String(bonusDollars),
    bonusName: campaignName.slice(0, 80),
    ...(g.bonusValidFrom ? { bonusFrom: g.bonusValidFrom } : {}),
    ...(g.bonusValidTo ? { bonusTo_date: g.bonusValidTo } : {}),
    ...(g.bonusDays?.length && g.bonusDays.length < 7 ? { bonusDays: g.bonusDays.join(",") } : {}),
  }
}

export function bonusRulesText(m: { bonusFrom?: string; bonusTo_date?: string; bonusDays?: string }): string {
  const parts: string[] = []
  if (m.bonusFrom || m.bonusTo_date) {
    parts.push(`Good for sessions ${m.bonusFrom ? dateWord(m.bonusFrom) : "now"} to ${m.bonusTo_date ? dateWord(m.bonusTo_date) : "any time"}`)
  }
  if (m.bonusDays) {
    parts.push(m.bonusDays.split(",").map((d) => DAY_NAMES[Number(d)]).join(", ") + " only")
  }
  return parts.length ? parts.join(", ") + "." : "Good on any booking."
}

/** Issues the bonus card once per payment (keyed on `<pi>-bonus`, so retries do nothing). */
export async function issueCampaignBonusCard(
  db: Db,
  pi: { id: string; metadata: Record<string, string> },
  card: { recipientName: string; recipientEmail: string; senderName: string; senderEmail?: string; bonusTo?: string; deliverOn?: string },
): Promise<void> {
  const m = pi.metadata ?? {}
  const bonus = Number(m.bonusAmount)
  if (!m.campaignId || !(bonus > 0)) return

  const toBuyer = card.bonusTo !== "gift" && Boolean(card.senderEmail)
  const toName = toBuyer ? card.senderName : card.recipientName
  const toEmail = toBuyer ? card.senderEmail! : card.recipientEmail
  const rules = bonusRulesText(m)
  const name = m.bonusName || "Sale"

  const code = randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g)!.join("-")
  const { error } = await db.from("gift_cards").insert({
    code,
    original_amount: bonus,
    balance: bonus,
    active: true,
    recipient_name: toName,
    recipient_email: toEmail,
    purchased_by: `${name} bonus (${card.senderName}, ${toBuyer ? "kept" : "gifted"})`,
    stripe_payment_id: `${pi.id}-bonus`,
    valid_from: m.bonusFrom ? easternWallToUtc(m.bonusFrom, 0).toISOString() : null,
    // Through the end of the last day (Eastern).
    expires_at: m.bonusTo_date ? new Date(easternWallToUtc(m.bonusTo_date, 0).getTime() + 86400000).toISOString() : null,
    days_allowed: m.bonusDays ? m.bonusDays.split(",").map(Number) : null,
    campaign_id: m.campaignId,
  })
  if (error) {
    if ((error as { code?: string }).code === "23505") return
    await logFailure(db, "campaign-bonus-insert-FAILED", `pi=${pi.id} err=${JSON.stringify(error).slice(0, 200)}`,
      `${name} bonus card NOT created (bonus $${bonus} for ${toEmail}). Issue it by hand.`)
    return
  }
  const emailArgs = {
    recipientEmail: toEmail,
    recipientName: toName,
    senderName: toBuyer ? "Tee365" : card.senderName,
    code,
    amount: bonus,
    note: toBuyer
      ? `Thanks for buying a gift card. This ${name} bonus card is yours to keep. ${rules}`
      : `This ${name} bonus card came with your gift. ${rules}`,
  }
  if (!toBuyer && card.deliverOn) {
    await scheduleGiftDelivery(db, {
      kind: "gift_card", stripePaymentId: `${pi.id}-bonus`, deliverOn: card.deliverOn, recipientEmail: toEmail,
      buyerEmail: card.senderEmail ?? null, email: { template: "gift_card", args: emailArgs },
    })
    await logEvent(db, "campaign-bonus-created", `code=${code} to=${toEmail} amt=$${bonus} gifted on=${card.deliverOn} pi=${pi.id}`)
    return
  }
  try {
    await sendGiftCardEmail(emailArgs)
    await logEvent(db, "campaign-bonus-created", `code=${code} to=${toEmail} amt=$${bonus} ${toBuyer ? "kept" : "gifted"} pi=${pi.id}`)
  } catch (e) {
    await logFailure(db, "campaign-bonus-email-FAILED", `code=${code} to=${toEmail} err=${String(e).slice(0, 200)}`,
      `${name} bonus card ${code} ($${bonus}) was created but the email to ${toEmail} FAILED. Send it by hand.`)
  }
}
