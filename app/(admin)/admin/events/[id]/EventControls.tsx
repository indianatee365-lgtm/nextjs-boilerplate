"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { cancelEventAction, manualPaymentAction, resendLinkAction, sendFollowupAction, sendPrepAction, setFollowupAutoAction, setHostAction } from "../actions"
import { hostAmountFor, hostBlocks } from "@/lib/events/host"

const field = "rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm text-white"

export default function EventControls({ eventId, url, cancelled, stripePayments, askHostDefault, prepSentAt, hasEmail, prepAuto, followupSentAt, followupAuto, startsAt, durationMinutes, hostRate, hostHours }: {
  eventId: string; url: string; cancelled: boolean; stripePayments: { id: string; label: string }[]
  askHostDefault: boolean; prepSentAt: string | null; hasEmail: boolean
  prepAuto: boolean; followupSentAt: string | null; followupAuto: boolean; startsAt: string; durationMinutes: number; hostRate: number; hostHours: number[]
}) {
  const router = useRouter()
  const [msg, setMsg] = useState("")
  const [busy, setBusy] = useState(false)
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [cancelling, setCancelling] = useState(false)
  const [refund, setRefund] = useState<string[]>(stripePayments.map((p) => p.id))
  const [askHost, setAskHost] = useState(askHostDefault)
  const [confirmPrep, setConfirmPrep] = useState(false)
  const [confirmFu, setConfirmFu] = useState(false)
  const [hostOpen, setHostOpen] = useState(false)
  const [hRate, setHRate] = useState(String(hostRate || 50))
  const [hHours, setHHours] = useState<number[]>(hostHours)
  const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/Indiana/Indianapolis", hour: "numeric", minute: "2-digit" })
  const startMs = new Date(startsAt).getTime()

  async function run(fn: () => Promise<string>) {
    setBusy(true)
    setMsg("")
    try { setMsg(await fn()) } catch (e) { setMsg(String(e)) }
    setBusy(false)
    router.refresh()
  }

  if (cancelled) return <p className="mt-6 text-sm text-neutral-500">This event is cancelled. The bays are free again.</p>

  return (
    <div className="mt-6 space-y-5">
      <div>
        <p className="text-xs text-neutral-400">Payment link</p>
        <div className="mt-1 flex gap-2">
          <input readOnly value={url} onFocus={(e) => e.target.select()} className={`${field} w-full`} aria-label="Payment link" />
          <button type="button" className="btn-secondary px-3 text-xs" onClick={() => navigator.clipboard.writeText(url)}>Copy</button>
        </div>
        <button type="button" disabled={busy} className="mt-2 text-sm text-brand underline"
          onClick={() => run(async () => { const s = await resendLinkAction(eventId); return s.email || s.sms ? `Sent${s.email ? " by email" : ""}${s.sms ? " by text" : ""}.` : "Nothing sent (nothing left to pay, or no email/texts)." })}>
          Send the link again
        </button>
      </div>

      <div>
        <p className="text-xs text-neutral-400">
          What-to-expect email{prepSentAt
            ? ` (sent ${new Date(prepSentAt).toLocaleString("en-US", { timeZone: "America/Indiana/Indianapolis", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })})`
            : prepAuto ? " (sends by itself at 9 AM, 7 days before; host question included when no host is booked)" : " (not sent, and won't send by itself)"}
        </p>
        {!hasEmail ? (
          <p className="mt-1 text-sm text-neutral-500">No email on this event.</p>
        ) : (
          <>
            <label className="mt-1 flex items-center gap-2 text-sm text-neutral-200">
              <input type="checkbox" checked={askHost} onChange={() => setAskHost(!askHost)} />
              Ask if they want a host
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
              <button type="button" disabled={busy} className="text-brand underline"
                onClick={() => run(() => sendPrepAction(eventId, askHost, true))}>
                Send me a preview
              </button>
              {!confirmPrep ? (
                <button type="button" disabled={busy} className="text-brand underline" onClick={() => setConfirmPrep(true)}>
                  {prepSentAt ? "Send to customer again..." : "Send to customer..."}
                </button>
              ) : (
                <>
                  <button type="button" disabled={busy} className="rounded-lg bg-brand px-3 py-1.5 font-semibold text-black"
                    onClick={() => run(async () => { setConfirmPrep(false); return sendPrepAction(eventId, askHost, false) })}>
                    Yes, email the customer
                  </button>
                  <button type="button" className="text-neutral-400 underline" onClick={() => setConfirmPrep(false)}>Not yet</button>
                </>
              )}
            </div>
          </>
        )}
      </div>

      <div>
        <p className="text-xs text-neutral-400">
          Thank-you email{followupSentAt
            ? ` (sent ${new Date(followupSentAt).toLocaleString("en-US", { timeZone: "America/Indiana/Indianapolis", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })})`
            : followupAuto ? " (sends by itself at 9 AM the morning after: thanks, Google review, post photos and tag us)" : " (won't send by itself)"}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          {hasEmail && (
            <button type="button" disabled={busy} className="text-brand underline"
              onClick={() => run(() => sendFollowupAction(eventId, true))}>
              Send me a preview
            </button>
          )}
          {!followupSentAt && (
            <button type="button" disabled={busy} className="text-brand underline"
              onClick={() => run(() => setFollowupAutoAction(eventId, !followupAuto))}>
              {followupAuto ? "Don't send it automatically" : "Send it automatically"}
            </button>
          )}
          {!confirmFu ? (
            <button type="button" disabled={busy} className="text-brand underline" onClick={() => setConfirmFu(true)}>
              {followupSentAt ? "Send again now..." : "Send now..."}
            </button>
          ) : (
            <>
              <button type="button" disabled={busy} className="rounded-lg bg-brand px-3 py-1.5 font-semibold text-black"
                onClick={() => run(async () => { setConfirmFu(false); return sendFollowupAction(eventId, false) })}>
                Yes, send the thank-you
              </button>
              <button type="button" className="text-neutral-400 underline" onClick={() => setConfirmFu(false)}>Not yet</button>
            </>
          )}
        </div>
      </div>

      <div>
        <p className="text-xs text-neutral-400">Host</p>
        {!hostOpen ? (
          <button type="button" className="mt-1 text-sm text-brand underline" onClick={() => setHostOpen(true)}>
            {hostHours.length ? "Change the host hours..." : "Add a host..."}
          </button>
        ) : (
          <div className="mt-1 space-y-2 text-sm text-neutral-300">
            <p>
              Rate $<input inputMode="decimal" value={hRate} onChange={(ev) => setHRate(ev.target.value)} className="w-16 rounded border border-white/15 bg-black/30 px-2 py-1 text-sm text-white" aria-label="Host rate per hour" /> per hour. Tick the hours:
            </p>
            <div className="flex flex-wrap gap-2">
              {hostBlocks(durationMinutes).map((b) => {
                const on = hHours.includes(b.offset)
                return (
                  <label key={b.offset} className={`cursor-pointer rounded-lg border px-3 py-1.5 ${on ? "border-brand bg-brand/20 text-white" : "border-white/15 text-neutral-400"}`}>
                    <input type="checkbox" className="sr-only" checked={on} onChange={() => setHHours(on ? hHours.filter((x) => x !== b.offset) : [...hHours, b.offset])} />
                    {clock(startMs + b.offset * 60000)} to {clock(startMs + (b.offset + b.minutes) * 60000)}
                  </label>
                )
              })}
            </div>
            <p>Host ${hostAmountFor(Number(hRate) || 0, hHours, durationMinutes).toFixed(2).replace(/\.00$/, "")}</p>
            <div className="flex gap-3">
              <button type="button" disabled={busy} className="rounded-lg bg-brand px-3 py-1.5 font-semibold text-black"
                onClick={() => run(async () => { const m = await setHostAction(eventId, Number(hRate), hHours); setHostOpen(false); return m })}>
                Save host
              </button>
              <button type="button" className="text-neutral-400 underline" onClick={() => { setHostOpen(false); setHHours(hostHours) }}>Never mind</button>
            </div>
          </div>
        )}
      </div>

      <div>
        <p className="text-xs text-neutral-400">Paid some other way (cash, check)?</p>
        <div className="mt-1 flex gap-2">
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="$" className={`${field} w-24`} aria-label="Amount" />
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note, e.g. cash at the door" className={`${field} flex-1`} aria-label="Note" />
          <button type="button" disabled={busy || !amount} className="btn-secondary px-3 text-xs"
            onClick={() => run(async () => { const r = await manualPaymentAction(eventId, Number(amount), note); if (r.ok) { setAmount(""); setNote("") } return r.ok ? "Recorded." : r.error ?? "Failed." })}>
            Record
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-red-500/30 p-3">
        {!cancelling ? (
          <button type="button" className="text-sm text-red-400 underline" onClick={() => setCancelling(true)}>Cancel this event...</button>
        ) : (
          <div className="space-y-2 text-sm">
            <p className="text-white">Cancel the event? Every bay is freed and the door code is cancelled.</p>
            {stripePayments.length > 0 && (
              <div>
                <p className="text-neutral-400">Refund to their card (untick anything you&apos;re keeping, e.g. a non-refundable deposit):</p>
                {stripePayments.map((p) => (
                  <label key={p.id} className="mt-1 flex items-center gap-2 text-neutral-200">
                    <input type="checkbox" checked={refund.includes(p.id)} onChange={() => setRefund(refund.includes(p.id) ? refund.filter((x) => x !== p.id) : [...refund, p.id])} />
                    {p.label}
                  </label>
                ))}
              </div>
            )}
            <div className="flex gap-3">
              <button type="button" disabled={busy} className="rounded-lg bg-red-600 px-3 py-2 text-white"
                onClick={() => run(async () => { const r = await cancelEventAction(eventId, refund); return `Cancelled.${r.refunded ? ` Refunded $${r.refunded}.` : ""}${r.failed ? ` ${r.failed} refund(s) FAILED: do them in Stripe.` : ""}` })}>
                Yes, cancel the event
              </button>
              <button type="button" className="text-neutral-400 underline" onClick={() => setCancelling(false)}>Keep it</button>
            </div>
          </div>
        )}
      </div>
      {msg && <p className="text-sm text-neutral-300">{msg}</p>}
    </div>
  )
}
