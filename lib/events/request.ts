// Event request form (2026-12-04): shared options + validation for the public
// form (/events, /events/request), its API route and the admin list.

export const OCCASIONS = ["Birthday", "Corporate / team", "Bachelor / bachelorette", "Holiday party", "Group outing", "Other"] as const
export const BAY_CHOICES = [
  { value: "1", label: "1 bay" },
  { value: "2", label: "2 bays" },
  { value: "3", label: "3 bays" },
  { value: "4", label: "All 4 bays" },
  { value: "not_sure", label: "Not sure yet" },
] as const
export const HOST_CHOICES = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No, we've got it" },
  { value: "maybe", label: "Maybe, tell me more" },
] as const
export const REACH_CHOICES = [
  { value: "text", label: "Text" },
  { value: "call", label: "Call" },
  { value: "email", label: "Email" },
] as const
export const HOUR_CHOICES = ["1", "1.5", "2", "2.5", "3", "3.5", "4", "5", "6"]

/** Half-hour start times, 24h values with 12h labels. */
export const START_TIMES: { value: string; label: string }[] = Array.from({ length: 48 }, (_, i) => {
  const h = Math.floor(i / 2)
  const m = i % 2 ? "30" : "00"
  const h12 = h % 12 === 0 ? 12 : h % 12
  return { value: `${String(h).padStart(2, "0")}:${m}`, label: `${h12}:${m} ${h < 12 ? "AM" : "PM"}` }
})

export type EventRequestInput = {
  name: string; phone: string; email: string; reachBy: string
  occasion: string; eventName: string; date: string; startTime: string; hours: string
  bays: string; host: string; tables: string; notes: string
}

export type EventRequestRow = {
  id: string; created_at: string; name: string; phone: string; email: string; reach_by: string
  occasion: string; event_name: string | null; event_date: string; start_time: string; hours: number
  bays: string; host: string; tables: string; notes: string | null; handled_at: string | null
}

const clean = (s: unknown, max: number) => (typeof s === "string" ? s.trim().slice(0, max) : "")

/** Returns the row to insert, or an error message for the customer. */
export function validateEventRequest(raw: Record<string, unknown>, todayIso: string):
  { ok: true; row: Omit<EventRequestRow, "id" | "created_at" | "handled_at"> } | { ok: false; error: string } {
  const name = clean(raw.name, 120)
  const email = clean(raw.email, 200)
  const phoneDigits = clean(raw.phone, 40).replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "")
  const date = clean(raw.date, 10)
  if (!name) return { ok: false, error: "Please add your name." }
  if (phoneDigits.length !== 10) return { ok: false, error: "Please add a 10-digit phone number." }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Please check your email address." }
  if (!/^\d{4}-\d\d-\d\d$/.test(date)) return { ok: false, error: "Please pick a date." }
  if (date < todayIso) return { ok: false, error: "That date has already passed." }
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(v as T) ? (v as T) : fallback
  const occasion = pick(raw.occasion, OCCASIONS, "Other")
  const startTime = pick(raw.startTime, START_TIMES.map((t) => t.value), "")
  if (!startTime) return { ok: false, error: "Please pick a start time." }
  return {
    ok: true,
    row: {
      name, email,
      phone: `+1${phoneDigits}`,
      reach_by: pick(raw.reachBy, REACH_CHOICES.map((c) => c.value), "text"),
      occasion,
      event_name: clean(raw.eventName, 120) || null,
      event_date: date,
      start_time: startTime,
      hours: Number(pick(raw.hours, HOUR_CHOICES, "2")),
      bays: pick(raw.bays, BAY_CHOICES.map((c) => c.value), "not_sure"),
      host: pick(raw.host, HOST_CHOICES.map((c) => c.value), "maybe"),
      tables: pick(raw.tables, ["yes", "no"], "no"),
      notes: clean(raw.notes, 2000) || null,
    },
  }
}

export function timeLabel(hhmm: string): string {
  return START_TIMES.find((t) => t.value === hhmm)?.label ?? hhmm
}

export function dateLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
}

export function baysLabel(v: string): string {
  return BAY_CHOICES.find((c) => c.value === v)?.label ?? v
}

export function hostLabel(v: string): string {
  return v === "yes" ? "yes" : v === "no" ? "no" : "maybe, wants details"
}

/** One text to Jerrod with every answer, so he can reply without opening the admin. */
export function ownerTextFor(r: Omit<EventRequestRow, "id" | "created_at" | "handled_at">): string {
  const p = r.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3")
  return [
    `📋 Event request: ${r.name} · ${p}`,
    `${r.occasion}${r.event_name ? ` (${r.event_name})` : ""}`,
    `${dateLabel(r.event_date)} ${timeLabel(r.start_time)}, ${r.hours} hr · ${baysLabel(r.bays)}`,
    `Host: ${hostLabel(r.host)} · Tables: ${r.tables}`,
    `Reach by ${r.reach_by} · ${r.email}`,
    r.notes ? `Notes: ${r.notes.slice(0, 300)}` : null,
    "tee365.org/admin/events",
  ].filter(Boolean).join("\n")
}
