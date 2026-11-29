"use client"

import { deliverDateLabel, GIFT_DELIVER_TIME_LABEL, maxDeliverDate, minDeliverDate } from "@/lib/gifts/deliver-date"

export type DeliverMode = "now" | "date"

/**
 * "When should it arrive?" for gift cards and gifted hour packs (2026-11-28).
 * Right away, or 7 AM Eastern on a picked day.
 */
export function DeliverWhen({ mode, setMode, date, setDate, submitted }: {
  mode: DeliverMode
  setMode: (m: DeliverMode) => void
  date: string
  setDate: (d: string) => void
  submitted: boolean
}) {
  return (
    <div>
      <p className="label mb-2">When should it arrive?</p>
      <div className="flex flex-wrap gap-3">
        {([["now", "Right away"], ["date", "On a date"]] as const).map(([m, label]) => (
          <button key={m} type="button" onClick={() => setMode(m)}
            className={["rounded-xl border px-5 py-2.5 text-sm font-semibold transition",
              mode === m ? "border-brand bg-brand/20 text-brand" : "border-white/10 text-neutral-300 hover:border-white/30"].join(" ")}>
            {label}
          </button>
        ))}
      </div>
      {mode === "date" && (
        <input type="date" value={date} min={minDeliverDate()} max={maxDeliverDate()}
          onChange={(e) => setDate(e.target.value)} className="input mt-3 max-w-xs" aria-label="Delivery date" />
      )}
      {mode === "date" && submitted && !date ? (
        <p className="mt-1 text-xs text-red-400">Pick the day it should arrive</p>
      ) : (
        <p className="mt-2 text-xs leading-relaxed text-neutral-400">
          {mode === "now"
            ? "We email them the gift as soon as your payment goes through, and email you to confirm it was delivered."
            : date
              ? `We email them the gift on ${deliverDateLabel(date)} at ${GIFT_DELIVER_TIME_LABEL} Eastern. Nothing is sent to them before then. You get a confirmation now, and another the moment it's delivered.`
              : `Pick the day. We email them at ${GIFT_DELIVER_TIME_LABEL} Eastern that morning, and nothing is sent to them before then.`}
        </p>
      )}
    </div>
  )
}
