import { redirect } from "next/navigation"
import { deliverDateLabel, GIFT_DELIVER_TIME_LABEL } from "@/lib/gifts/deliver-date"
import Link from "next/link"
import Stripe from "stripe"
import { createServiceClient } from "@/lib/supabase/server"
import { randomBytes } from "crypto"
import { bonusRulesText } from "@/lib/campaigns/gift-bonus"
import { GaPurchase } from "@/app/components/GaPurchase"
import { recordSale } from "@/lib/attribution"

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
  })
}

function generateCode(): string {
  return randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g)!.join("-")
}

export default async function GiftCardSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ payment_intent?: string; redirect_status?: string }>
}) {
  const { payment_intent, redirect_status } = await searchParams
  if (!payment_intent || redirect_status !== "succeeded") redirect("/gift-cards")

  let pi: Stripe.PaymentIntent
  try {
    pi = await getStripe().paymentIntents.retrieve(payment_intent)
  } catch {
    redirect("/gift-cards")
  }

  if (pi.status !== "succeeded" || pi.metadata?.type !== "gift_card") redirect("/gift-cards")

  const { recipientName, recipientEmail, senderName, amountCents, senderEmail, bonusTo, deliverOn } = pi.metadata!
  const arrives = deliverOn ? `${deliverDateLabel(deliverOn)} at ${GIFT_DELIVER_TIME_LABEL} Eastern` : null
  const amount = parseInt(amountCents) / 100
  // Sale bonus card stamped on the payment by Admin > Sales (lib/campaigns).
  const bonus = Number(pi.metadata?.bonusAmount) || 0
  const bonusName = pi.metadata?.bonusName || "sale"
  const bonusRules = bonusRulesText(pi.metadata as Record<string, string>)
  const bonusEmail = bonusTo !== "gift" && senderEmail ? senderEmail : recipientEmail
  const stripePaymentId = pi.id
  // Which ad (if any) led to it, for /admin/ad-returns. Never throws.
  await recordSale({ kind: "gift_card", ref: pi.id })

  const supabase = await createServiceClient()

  const { data: existing } = await supabase
    .from("gift_cards")
    .select("code, balance")
    .eq("stripe_payment_id", stripePaymentId)
    .single()

  let code: string
  let balance: number

  if (existing) {
    code = existing.code
    balance = Number(existing.balance)
  } else {
    code = generateCode()
    await supabase.from("gift_cards").insert({
      code,
      original_amount: amount,
      balance: amount,
      active: true,
      recipient_name: recipientName,
      recipient_email: recipientEmail,
      purchased_by: senderName,
      stripe_payment_id: stripePaymentId,
    })

    balance = amount
  }

  return (
    <main className="mx-auto max-w-lg px-4 py-16 text-center">
      {/* What the card was actually charged, from Stripe. */}
      <GaPurchase transactionId={pi.id} value={pi.amount / 100} itemName="Gift card" itemCategory="gift_card" />
      <div className="rounded-2xl border border-green-500/30 bg-green-500/10 px-8 py-10 mb-6">
        <p className="text-4xl mb-4">🎁</p>
        <h1 className="text-2xl font-bold text-white mb-2">{arrives ? "Gift card scheduled!" : "Gift card sent!"}</h1>
        <p className="text-neutral-400 mb-8">
          {arrives
            ? <>A ${amount.toFixed(2)} gift card will be emailed to <strong className="text-white">{recipientEmail}</strong> on <strong className="text-white">{arrives}</strong>. Nothing is sent to them before then. We emailed you a confirmation{senderEmail ? <> at <strong className="text-white">{senderEmail}</strong></> : null}, and we&apos;ll email you again the moment it&apos;s delivered.</>
            : <>A ${amount.toFixed(2)} gift card is being emailed to <strong className="text-white">{recipientEmail}</strong> right now.{senderEmail && senderEmail.toLowerCase() !== recipientEmail.toLowerCase() ? <> We&apos;ll email you at <strong className="text-white">{senderEmail}</strong> once it&apos;s delivered.</> : null}</>}
        </p>
        {bonus > 0 && (
          <p className="text-neutral-300 -mt-4 mb-8 text-sm">
            Plus a ${bonus} {bonusName} bonus card, emailed to <strong className="text-white">{bonusEmail}</strong>{arrives && bonusEmail === recipientEmail ? " with the gift" : ""}. {bonusRules}
          </p>
        )}
        <div className="bg-black/30 rounded-xl px-6 py-5 mb-4">
          <p className="text-xs text-neutral-500 uppercase tracking-wider mb-2">Gift card code</p>
          <p className="text-2xl font-bold tracking-[6px] text-white font-mono">{code}</p>
          <p className="text-xs text-neutral-500 mt-2">Balance: ${balance.toFixed(2)}</p>
        </div>
        <p className="text-xs text-neutral-500">Save this code for your records. It can be entered at checkout on any Tee365 booking.</p>
      </div>
      <div className="flex gap-3 justify-center">
        <Link href="/gift-cards" className="btn-secondary px-5 py-2.5">Buy another</Link>
        <Link href="/book" className="btn-primary px-5 py-2.5">Book a bay</Link>
      </div>
    </main>
  )
}
