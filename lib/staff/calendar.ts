// Read-only bay schedule for cleaning staff (2026-11-28).
// Reached by a secret link (/schedule/<token>); only a SHA-256 hash of the
// token is stored (staff_calendar_links). Shows when bays are busy, never
// who, what they paid, codes, notes, or anything an admin can change.
import { createHash, randomBytes } from "crypto"
import { easternDateKey, easternMidnightUtc, addDaysToDateKey } from "@/lib/time/eastern"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export const BUSINESS_TZ = "America/Indiana/Indianapolis"

export function hashStaffToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

export function newStaffToken(): string {
  return randomBytes(32).toString("base64url")
}

export async function verifyStaffToken(db: Db, token: string | undefined): Promise<boolean> {
  if (!token || token.length < 20 || token.length > 100) return false
  const { data } = await db
    .from("staff_calendar_links")
    .select("id")
    .eq("token_hash", hashStaffToken(token))
    .is("revoked_at", null)
    .maybeSingle()
  return Boolean(data)
}

export interface Span { bayId: string | null; start: number; end: number } // ms epoch; bayId null = all bays
export interface Bay { id: string; name: string }

/** Busy spans (bookings + blocks) overlapping [from, to). Only times and bays. */
export async function getBusySpans(db: Db, from: Date, to: Date): Promise<{ bays: Bay[]; booked: Span[]; blocked: Span[] }> {
  const [{ data: bays }, { data: bookings }, { data: blocks }] = await Promise.all([
    db.from("bays").select("id, name").eq("active", true).order("number"),
    db.from("bookings").select("bay_id, starts_at, ends_at")
      .eq("status", "confirmed")
      .lt("starts_at", to.toISOString()).gt("ends_at", from.toISOString()),
    db.from("blocked_times").select("bay_id, starts_at, ends_at")
      .lt("starts_at", to.toISOString()).gt("ends_at", from.toISOString()),
  ])
  const toSpan = (r: { bay_id: string | null; starts_at: string; ends_at: string }): Span => ({
    bayId: r.bay_id, start: new Date(r.starts_at).getTime(), end: new Date(r.ends_at).getTime(),
  })
  return {
    bays: ((bays ?? []) as Bay[]).map((b) => ({ id: b.id, name: b.name })),
    booked: ((bookings ?? []) as { bay_id: string; starts_at: string; ends_at: string }[]).map(toSpan),
    blocked: ((blocks ?? []) as { bay_id: string | null; starts_at: string; ends_at: string }[]).map(toSpan),
  }
}

export function dayBounds(key: string): { start: number; end: number } {
  return { start: easternMidnightUtc(key).getTime(), end: easternMidnightUtc(addDaysToDateKey(key, 1)).getTime() }
}

export function todayKey(): string {
  return easternDateKey(new Date())
}

/** Spans where EVERY bay is free for at least minMinutes, within [start, end). */
export function allBaysFreeWindows(spans: Span[], start: number, end: number, minMinutes = 60): { start: number; end: number }[] {
  const busy = spans
    .map((s) => ({ start: Math.max(s.start, start), end: Math.min(s.end, end) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start)
  const free: { start: number; end: number }[] = []
  let cursor = start
  for (const b of busy) {
    if (b.start > cursor) free.push({ start: cursor, end: b.start })
    cursor = Math.max(cursor, b.end)
  }
  if (cursor < end) free.push({ start: cursor, end })
  return free.filter((f) => f.end - f.start >= minMinutes * 60000)
}

/** Booked minutes on one Eastern day, summed across bays. */
export function bookedMinutesOn(spans: Span[], key: string): number {
  const { start, end } = dayBounds(key)
  let ms = 0
  for (const s of spans) ms += Math.max(0, Math.min(s.end, end) - Math.max(s.start, start))
  return Math.round(ms / 60000)
}

export function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: BUSINESS_TZ })
}

/** Minutes after Eastern midnight of `key` (handles DST days via real instants). */
export function minutesIntoDay(ms: number, key: string): number {
  return (ms - easternMidnightUtc(key).getTime()) / 60000
}
