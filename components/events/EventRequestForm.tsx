"use client"

import { useState } from "react"
import { BAY_CHOICES, HOST_CHOICES, HOUR_CHOICES, OCCASIONS, REACH_CHOICES, START_TIMES } from "@/lib/events/request"

// Event request form (2026-12-04): on /events and at /events/request, the link
// Jerrod texts customers so they answer everything at once.

const field = "mt-1 w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2.5 text-sm text-white focus:border-[#00A651] focus:outline-none"
const label = "block text-sm font-medium text-neutral-200"

function Choices({ name, value, options, onChange }: {
  name: string; value: string; options: readonly { value: string; label: string }[]; onChange: (v: string) => void
}) {
  return (
    <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-full border px-4 py-2 text-sm transition ${value === o.value
            ? "border-[#00A651] bg-[#00A651]/20 text-white"
            : "border-white/15 bg-black/20 text-neutral-300 hover:border-white/30"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function todayEastern(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" })
}

export default function EventRequestForm() {
  const [f, setF] = useState({
    name: "", phone: "", email: "", reachBy: "text",
    occasion: "", eventName: "", date: "", startTime: "", hours: "2",
    bays: "", host: "", tables: "", notes: "", website: "",
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [sent, setSent] = useState(false)
  const set = (k: keyof typeof f) => (v: string) => setF((p) => ({ ...p, [k]: v }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    if (!f.occasion) return setError("Please pick the occasion.")
    if (!f.bays) return setError("Please pick how many bays (\"Not sure yet\" is fine).")
    if (!f.host) return setError("Please answer the host question.")
    if (!f.tables) return setError("Please answer the tables question.")
    setBusy(true)
    const res = await fetch("/api/events/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(f),
    }).catch(() => null)
    setBusy(false)
    const body = res ? await res.json().catch(() => ({})) : {}
    if (!res?.ok) return setError(body.error || "Something went wrong. Please try again, or call (574) 444-9365.")
    setSent(true)
  }

  if (sent) {
    return (
      <div className="rounded-2xl border border-[#00A651]/40 bg-[#00A651]/10 p-6">
        <p className="text-lg font-semibold text-white">Got it, thanks {f.name.split(" ")[0]}!</p>
        <p className="mt-2 text-sm leading-relaxed text-neutral-300">
          Your answers went straight to the owner. We&apos;ll reach out by {f.reachBy} with a price and next steps.
        </p>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={`${label} sm:col-span-2`}>Your name
          <input required autoComplete="name" value={f.name} onChange={(e) => set("name")(e.target.value)} className={field} />
        </label>
        <label className={label}>Mobile phone
          <input required type="tel" autoComplete="tel" inputMode="tel" value={f.phone} onChange={(e) => set("phone")(e.target.value)} className={field} />
        </label>
        <label className={label}>Email
          <input required type="email" autoComplete="email" value={f.email} onChange={(e) => set("email")(e.target.value)} className={field} />
        </label>
      </div>

      <div>
        <p className={label}>Best way to reach you</p>
        <Choices name="Best way to reach you" value={f.reachBy} options={REACH_CHOICES} onChange={set("reachBy")} />
      </div>

      <div>
        <p className={label}>What&apos;s the occasion?</p>
        <Choices name="Occasion" value={f.occasion} options={OCCASIONS.map((o) => ({ value: o, label: o }))} onChange={set("occasion")} />
        <input
          placeholder="Name for the event (optional), e.g. Sam's 40th"
          value={f.eventName}
          onChange={(e) => set("eventName")(e.target.value)}
          className={`${field} mt-3`}
          aria-label="Name for the event"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <label className={label}>Date
          <input required type="date" min={todayEastern()} value={f.date} onChange={(e) => set("date")(e.target.value)} className={field} />
        </label>
        <label className={label}>Start time
          <select required value={f.startTime} onChange={(e) => set("startTime")(e.target.value)} className={field}>
            <option value="" disabled>Pick a time</option>
            {START_TIMES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <label className={label}>How long
          <select value={f.hours} onChange={(e) => set("hours")(e.target.value)} className={field}>
            {HOUR_CHOICES.map((h) => <option key={h} value={h}>{h} hours</option>)}
          </select>
        </label>
      </div>

      <div>
        <p className={label}>How many bays?</p>
        <Choices name="Bays" value={f.bays} options={BAY_CHOICES} onChange={set("bays")} />
      </div>

      <div>
        <p className={label}>Want someone from Tee365 there to help run things?</p>
        <p className="mt-1 text-xs text-neutral-500">Optional, extra cost. Most groups run it themselves.</p>
        <Choices name="Host" value={f.host} options={HOST_CHOICES} onChange={set("host")} />
      </div>

      <div>
        <p className={label}>Need tables for food or cake?</p>
        <Choices name="Tables" value={f.tables} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} onChange={set("tables")} />
      </div>

      <label className={label}>Anything else we should know? Questions?
        <textarea rows={4} value={f.notes} onChange={(e) => set("notes")(e.target.value)} className={field} />
      </label>

      <input
        type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true"
        value={f.website} onChange={(e) => set("website")(e.target.value)}
        className="absolute -left-[9999px] h-0 w-0 opacity-0"
      />

      {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
      <button type="submit" disabled={busy} className="btn-primary w-full py-3 text-base disabled:opacity-60 sm:w-auto sm:px-8">
        {busy ? "Sending..." : "Send"}
      </button>
    </form>
  )
}
