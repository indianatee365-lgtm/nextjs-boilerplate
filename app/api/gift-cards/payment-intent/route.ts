import { NextRequest, NextResponse } from "next/server"
import { isBonusLive } from "@/lib/promos/holiday-bonus-rules"
import Stripe from "stripe"
import { logFailure } from "@/lib/observability/notify"
import { createServiceClient } from "@/lib/supabase/server"
import { checkoutRatelimit } from "@/lib/ratelimit"
import { getLiveSale, viewerIsAdmin } from "@/lib/campaigns/server"
import { giftCardBonus, giftCardChargeCents } from "@/lib/campaigns/rules"
import { bonusMetadata } from "@/lib/campaigns/gift-bonus"
import { parseDeliverOn } from "@/lib/gifts/deliver-date"

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
  })
}

export async function POST(request: NextRequest) {
  try {
    const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0] ?? "anonymous"
    const { success } = await checkoutRatelimit.limit(ip)
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 })

    const { amountCents, recipientName, recipientEmail, senderName, senderEmail, bonusTo, deliverOn } = await request.json()

    if (!amountCents || !recipientName || !recipientEmail || !senderName) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 })
    }
    // Buyer's email: Stripe receipt, and where a kept Black Friday bonus card goes.
    const buyerEmail = String(senderEmail ?? "").trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyerEmail)) {
      return NextResponse.json({ error: "Your email is required" }, { status: 400 })
    }
    if (typeof amountCents !== "number" || amountCents < 1000 || amountCents > 50000) {
      return NextResponse.json({ error: "Amount must be between $10 and $500" }, { status: 400 })
    }
    // Optional delivery date (lib/gifts): empty = email it right away.
    let deliverOnKey: string | null
    try {
      deliverOnKey = parseDeliverOn(deliverOn)
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "Pick a valid delivery date" }, { status: 400 })
    }

    // Admin-controlled sale (see /admin/discounts). amountCents stays the
    // card's face value, only what we charge moves - a discounted $100 card
    // still loads $100 of balance. Was a hardcoded "before Sept 1 2026" date
    // check, which expired silently while the site kept advertising 20% off.
    // Campaign sale (Admin > Campaigns, lib/campaigns): percent off the
    // charge, or a bonus card whose rules ride in the payment's metadata.
    const live = await getLiveSale({ includePreview: await viewerIsAdmin() })
    const giftSale = live?.sale.giftCards
    const chargeAmount = giftCardChargeCents(giftSale, amountCents)
    const campaignBonus = live && giftSale ? giftCardBonus(giftSale, amountCents / 100) : 0

    const paymentIntent = await getStripe().paymentIntents.create({
      amount: chargeAmount,
      currency: "usd",
      payment_method_types: ["card", "cashapp"],
      metadata: {
        type: "gift_card",
        recipientName,
        recipientEmail,
        senderName,
        senderEmail: buyerEmail,
        bonusTo: bonusTo === "gift" ? "gift" : "me",
        amountCents: String(amountCents),
        ...(deliverOnKey ? { deliverOn: deliverOnKey } : {}),
        ...(live && giftSale && campaignBonus > 0 ? bonusMetadata(live.campaign.id, live.campaign.name, giftSale, campaignBonus) : {}),
      },
      receipt_email: buyerEmail,
      description: `Tee365 Gift Card $${(amountCents / 100).toFixed(2)} for ${recipientName}`,
    })

    return NextResponse.json({
      clientSecret: paymentIntent.client_secret,
      bonusLive: isBonusLive(new Date(paymentIntent.created * 1000)) || campaignBonus > 0,
      bonusAmount: campaignBonus,
      chargeCents: chargeAmount,
    })
  } catch (err) {
    try {
      const sc = await createServiceClient()
      await logFailure(sc, "gift-card-checkout-API-FAILED",
        `err=${String(err).slice(0, 300)}`,
        `ALERT /api/gift-cards/payment-intent failed, customer hit Buy and our API errored. Reason: ${String(err).slice(0, 150)}.`)
    } catch { /* best-effort */ }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
