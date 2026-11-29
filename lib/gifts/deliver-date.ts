import { addDaysToDateKey, easternDateKey, easternTimeUtc } from "@/lib/time/eastern"

/**
 * Gift delivery dates (Jerrod, 2026-11-28). A gift card or gifted hour pack
 * can go out right away or on a date the buyer picks, so a Christmas gift
 * bought in November doesn't land in November. Safe to import in the
 * browser: dates only. Sending lives in ./delivery.ts.
 *
 * A dated gift goes out at 7 AM Eastern that morning.
 */
export const GIFT_DELIVER_TIME = "07:00"
export const GIFT_DELIVER_TIME_LABEL = "7 AM"
const MAX_DAYS_OUT = 365

/** Earliest pickable date (tomorrow, Eastern). Today means "right away". */
export function minDeliverDate(now: Date = new Date()): string {
  return addDaysToDateKey(easternDateKey(now), 1)
}

export function maxDeliverDate(now: Date = new Date()): string {
  return addDaysToDateKey(easternDateKey(now), MAX_DAYS_OUT)
}

/**
 * A valid future delivery date as YYYY-MM-DD, or null for "send right away".
 * Throws on a date that is malformed, today or earlier, or over a year out.
 */
export function parseDeliverOn(value: unknown, now: Date = new Date()): string | null {
  const s = String(value ?? "").trim()
  if (!s) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`))) {
    throw new Error("Pick a valid delivery date")
  }
  if (s < minDeliverDate(now)) throw new Error("Pick a delivery date after today, or choose Right away")
  if (s > maxDeliverDate(now)) throw new Error("Pick a delivery date within the next year")
  return s
}

/** When a dated gift is sent: 7 AM Eastern on that day. */
export function deliverAt(dateKey: string): Date {
  return easternTimeUtc(dateKey, GIFT_DELIVER_TIME)
}

/** "Thursday, December 25" */
export function deliverDateLabel(dateKey: string): string {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", timeZone: "UTC",
  })
}
