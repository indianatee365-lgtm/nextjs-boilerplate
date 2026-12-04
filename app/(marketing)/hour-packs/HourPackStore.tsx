"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { loadStripe } from "@stripe/stripe-js"
import { Elements, PaymentElement, useStripe, useElements } from "@stripe/react-stripe-js"
import { ArrowLeft } from "lucide-react"
import { HOUR_PACKS, HOUR_PACK_VALID_MONTHS, offerPriceCents, offerSavings, type PackOffers, type RegularRates } from "@/lib/hour-packs/packs"
import { clarityPaid } from "@/lib/clarity"
import { DeliverWhen, type DeliverMode } from "@/app/components/gifts/DeliverWhen"
import { deliverDateLabel, GIFT_DELIVER_TIME_LABEL } from "@/lib/gifts/deliver-date"

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!)
const fmt = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`

type Mode = "self" | "gift"

interface Order {
  packId: string
  mode: Mode
  recipientName: string
  recipientEmail: string
  senderName: string
  /** YYYY-MM-DD for a dated gift, or null for right away. */
  deliverOn: string | null
  credited: boolean
  /** What the server charges. Can differ from the page if the sale ended while it was open. */
  amountCents: number
  bonusHours?: number
}

function PaymentStep({ order, onBack, offers }: { order: Order; onBack: () => void; offers: PackOffers }) {
  const stripe = useStripe()
  const elements = useElements()
  const router = useRouter()
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const pack = HOUR_PACKS.find((p) => p.id === order.packId)!
  const price = order.amountCents
  const onSale = price < pack.priceCents
  const saleLive = Boolean(offers.name)
  const bonus = order.bonusHours ?? 0

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!stripe || !elements) return
    setSubmitting(true)
    setError(null)
    try {
      const { error: stripeError, paymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: `${window.location.origin}/hour-packs/success` },
        redirect: "if_required",
      })
      if (stripeError) {
        setError(stripeError.message ?? "Payment failed. Please try again.")
        setSubmitting(false)
      } else if (paymentIntent) {
        clarityPaid("hourpack_paid", paymentIntent.id)
        router.push(`/hour-packs/success?payment_intent=${paymentIntent.id}&redirect_status=succeeded`)
      }
    } catch {
      setError("Something went wrong. Please try again.")
      setSubmitting(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-sm text-neutral-400 hover:text-white transition-colors">
        <ArrowLeft size={14} /> Back
      </button>
      <div className="rounded-xl border border-white/10 bg-white/5 p-4 space-y-2 text-sm">
        <div className="flex justify-between"><span className="text-neutral-400">Pack</span><span className="text-white font-semibold">{pack.hours} hours</span></div>
        <div className="flex justify-between">
          <span className="text-neutral-400">{onSale ? `${offers.name ?? "Sale"} price` : "Price"}</span>
          <span className="text-white font-semibold">
            {onSale && <span className="mr-2 font-normal text-neutral-500 line-through">{fmt(pack.priceCents)}</span>}
            {fmt(price)}
          </span>
        </div>
        {bonus > 0 && (
          <div className="flex justify-between"><span className="text-neutral-400">{offers.name ?? "Sale"} bonus</span><span className="font-semibold" style={{ color: "var(--brand)" }}>+{bonus} hour{bonus === 1 ? "" : "s"}</span></div>
        )}
        {order.mode === "gift" ? (
          <>
            <div className="flex justify-between"><span className="text-neutral-400">To</span><span className="text-white">{order.recipientName}</span></div>
            <div className="flex justify-between"><span className="text-neutral-400">Code emailed to</span><span className="text-white">{order.recipientEmail}</span></div>
            <div className="flex justify-between"><span className="text-neutral-400">Arrives</span><span className="text-white">{order.deliverOn ? `${deliverDateLabel(order.deliverOn)}, ${GIFT_DELIVER_TIME_LABEL} Eastern` : "Right away, when you pay"}</span></div>
            <div className="flex justify-between"><span className="text-neutral-400">From</span><span className="text-white">{order.senderName}</span></div>
          </>
        ) : order.credited ? (
          <div className="flex justify-between"><span className="text-neutral-400">Goes to</span><span className="text-white">Your account, right away</span></div>
        ) : (
          <div className="flex justify-between"><span className="text-neutral-400">Code emailed to</span><span className="text-white">{order.recipientEmail}</span></div>
        )}
      </div>
      {saleLive && !onSale && bonus === 0 && (
        <p className="text-sm text-yellow-300">The sale has ended, so this is the regular price.</p>
      )}
      <div>
        <p className="label mb-2">Payment</p>
        <PaymentElement
          options={{ wallets: { applePay: "auto", googlePay: "auto", link: "never" } as never }}
          onLoadError={() => setError("Payment form unavailable. Please refresh the page and try again.")}
        />
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <button type="submit" disabled={!stripe || submitting} className="btn-primary w-full py-3 text-base">
        {submitting ? "Processing..." : `Pay ${fmt(price)} for ${pack.hours + bonus} hours`}
      </button>
      <p className="text-center text-xs text-neutral-500">Payment processed securely by Stripe. Hours are good for {HOUR_PACK_VALID_MONTHS} months.</p>
    </form>
  )
}

export function HourPackStore({ signedInName, signedInEmail, offers, rates }: { signedInName: string | null; signedInEmail: string | null; offers: PackOffers; rates: RegularRates }) {
  const [packId, setPackId] = useState<string>(HOUR_PACKS[HOUR_PACKS.length - 1].id)
  const [mode, setMode] = useState<Mode>("gift")
  const [recipientName, setRecipientName] = useState("")
  const [recipientEmail, setRecipientEmail] = useState("")
  const [senderName, setSenderName] = useState(signedInName ?? "")
  const [buyerEmail, setBuyerEmail] = useState("")
  const [deliverMode, setDeliverMode] = useState<DeliverMode>("now")
  const [deliverOn, setDeliverOn] = useState("")
  const [submitted, setSubmitted] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  const [order, setOrder] = useState<Order | null>(null)

  // Gifts need it too now, for the "your gift is scheduled" confirmation.
  const needsBuyerEmail = !signedInEmail
  const deliverOnValue = mode === "gift" && deliverMode === "date" ? deliverOn : null
  const valid = senderName.trim() !== "" && (!needsBuyerEmail || buyerEmail.trim() !== "") &&
    (mode === "gift" ? recipientName.trim() !== "" && recipientEmail.trim() !== "" && (deliverMode === "now" || deliverOn !== "") : true)

  async function handleContinue(e: React.FormEvent) {
    e.preventDefault()
    setSubmitted(true)
    if (!valid) return
    setLoading(true)
    setError("")
    try {
      const res = await fetch("/api/hour-packs/payment-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packId, mode, senderName: senderName.trim(),
          recipientName: recipientName.trim(), recipientEmail: recipientEmail.trim(), buyerEmail: buyerEmail.trim(),
          deliverOn: deliverOnValue ?? "",
        }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? "Something went wrong"); return }
      setOrder({
        packId, mode, senderName: senderName.trim(), credited: Boolean(data.credited), deliverOn: deliverOnValue,
        amountCents: Number(data.amountCents),
        bonusHours: Number(data.bonusHours) || 0,
        recipientName: mode === "gift" ? recipientName.trim() : senderName.trim(),
        recipientEmail: mode === "gift" ? recipientEmail.trim() : (signedInEmail ?? buyerEmail.trim()),
      })
      setClientSecret(data.clientSecret)
    } catch {
      setError("Something went wrong. Please try again.")
    } finally {
      setLoading(false)
    }
  }

  if (clientSecret && order) {
    return (
      <Elements stripe={stripePromise} options={{ clientSecret, appearance: { theme: "night" } }}>
        <PaymentStep order={order} offers={offers} onBack={() => { setClientSecret(null); setOrder(null) }} />
      </Elements>
    )
  }

  return (
    <form onSubmit={handleContinue} className="space-y-6">
      <div>
        <p className="label mb-2">Pick a pack</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {HOUR_PACKS.map((p) => {
            const price = offerPriceCents(p, offers)
            const extra = offers.bonus[p.id] ?? 0
            return (
              <button key={p.id} type="button" onClick={() => setPackId(p.id)}
                className={["rounded-xl border px-5 py-4 text-left transition",
                  packId === p.id ? "border-brand bg-brand/20" : "border-white/10 hover:border-white/30"].join(" ")}>
                <span className="mb-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-black" style={{ backgroundColor: "var(--brand)" }}>
                  Save up to ${offerSavings(p, offers, rates.high)}
                </span>
                <span className={["block text-lg font-bold", packId === p.id ? "text-brand" : "text-white"].join(" ")}>{p.hours} hours</span>
                <span className="block text-2xl font-bold text-white mt-1">
                  {fmt(price)}
                  {price < p.priceCents && <span className="ml-2 text-base font-normal text-neutral-500 line-through">{fmt(p.priceCents)}</span>}
                </span>
                {offers.name && (price < p.priceCents || extra > 0) && (
                  <span className="block text-xs font-bold uppercase tracking-wide text-brand mt-1">{offers.name}{extra > 0 ? `: +${extra} free hour${extra === 1 ? "" : "s"}` : " price"}</span>
                )}
                <span className="block text-sm font-semibold text-white mt-1">Just {fmt(Math.round(price / (p.hours + extra)))} an hour</span>
                <span className="block text-xs text-neutral-400 mt-0.5">
                  Regular winter rates: <span className="line-through">${rates.low} to ${rates.high} an hour</span>
                </span>
                <span className="block text-xs text-neutral-400 mt-0.5">Any day, any time</span>
              </button>
            )
          })}
        </div>
      </div>

      <div>
        <p className="label mb-2">Who is it for?</p>
        <div className="flex gap-3">
          {([["gift", "A gift"], ["self", "Me"]] as const).map(([m, label]) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={["rounded-xl border px-5 py-2.5 text-sm font-semibold transition",
                mode === m ? "border-brand bg-brand/20 text-brand" : "border-white/10 text-neutral-300 hover:border-white/30"].join(" ")}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {mode === "gift" ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="hpRecipientName">Recipient name</label>
            <input id="hpRecipientName" type="text" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} placeholder="Jane Doe" className="input mt-1" />
            {submitted && recipientName.trim() === "" && <p className="mt-1 text-xs text-red-400">Recipient name is required</p>}
          </div>
          <div>
            <label className="label" htmlFor="hpRecipientEmail">Recipient email</label>
            <input id="hpRecipientEmail" type="email" value={recipientEmail} onChange={(e) => setRecipientEmail(e.target.value)} placeholder="jane@example.com" className="input mt-1" />
            {submitted && recipientEmail.trim() === ""
              ? <p className="mt-1 text-xs text-red-400">Recipient email is required</p>
              : <p className="mt-1 text-xs text-neutral-500">We email them a code to add the hours to their account.</p>}
          </div>
          <div className="sm:col-span-2">
            <DeliverWhen mode={deliverMode} setMode={setDeliverMode} date={deliverOn} setDate={setDeliverOn} submitted={submitted} />
          </div>
          {needsBuyerEmail && (
            <div className="sm:col-span-2">
              <label className="label" htmlFor="hpGiftBuyerEmail">Your email</label>
              <input id="hpGiftBuyerEmail" type="email" value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} placeholder="you@example.com" className="input mt-1" />
              {submitted && buyerEmail.trim() === ""
                ? <p className="mt-1 text-xs text-red-400">Your email is required</p>
                : <p className="mt-1 text-xs text-neutral-500">We email you when your gift is delivered{deliverMode === "date" ? ", plus a confirmation now" : ""}.</p>}
            </div>
          )}
        </div>
      ) : signedInEmail ? (
        <p className="rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-neutral-300">
          The hours go straight onto your account ({signedInEmail}) and apply automatically when you book.
        </p>
      ) : (
        <div>
          <label className="label" htmlFor="hpBuyerEmail">Your email</label>
          <input id="hpBuyerEmail" type="email" value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} placeholder="you@example.com" className="input mt-1" />
          {submitted && buyerEmail.trim() === ""
            ? <p className="mt-1 text-xs text-red-400">Your email is required</p>
            : <p className="mt-1 text-xs text-neutral-500">We email you a code to add the hours to your account. <a href="/login?return=/hour-packs" className="underline hover:text-white">Sign in</a> first and they go straight on.</p>}
        </div>
      )}

      <div>
        <label className="label" htmlFor="hpSenderName">Your name</label>
        <input id="hpSenderName" type="text" value={senderName} onChange={(e) => setSenderName(e.target.value)}
          placeholder={mode === "gift" ? "How your name appears on the gift" : "Your name"} className="input mt-1" />
        {submitted && senderName.trim() === "" && <p className="mt-1 text-xs text-red-400">Your name is required</p>}
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}
      <button type="submit" disabled={loading} className="btn-primary w-full py-3 text-base">
        {loading ? "Loading payment..." : "Continue to payment"}
      </button>
    </form>
  )
}
