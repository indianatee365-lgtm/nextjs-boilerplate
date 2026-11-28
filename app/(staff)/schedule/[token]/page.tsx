import Link from "next/link"
import { notFound } from "next/navigation"
import type { Metadata } from "next"
import { createServiceClient } from "@/lib/supabase/server"
import { addDaysToDateKey } from "@/lib/time/eastern"
import {
  verifyStaffToken, getBusySpans, dayBounds, todayKey, allBaysFreeWindows,
  bookedMinutesOn, fmtTime, minutesIntoDay, type Span,
} from "@/lib/staff/calendar"

// Cleaning staff schedule (2026-11-28). Read-only: month view, tap a day for
// the day view. No names, prices, codes, notes, or admin actions, ever.
export const dynamic = "force-dynamic"
export const metadata: Metadata = {
  title: "Bay schedule | Tee365",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
}

const KEY_RE = /^\d{4}-\d{2}-\d{2}$/
const MONTH_RE = /^\d{4}-\d{2}$/
const HOUR_PX = 44

function monthLabel(ym: string) {
  const [y, m] = ym.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
}
function dayLabel(key: string) {
  const [y, m, d] = key.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" })
}
function shiftMonth(ym: string, by: number) {
  const [y, m] = ym.split("-").map(Number)
  const t = y * 12 + (m - 1) + by
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`
}

export default async function StaffSchedulePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams: Promise<{ date?: string; month?: string }>
}) {
  const { token } = await params
  const sp = await searchParams
  const db = await createServiceClient()
  if (!(await verifyStaffToken(db, token))) notFound()

  const base = `/schedule/${token}`
  const today = todayKey()

  // ── Day view ──────────────────────────────────────────────────────────
  if (sp.date && KEY_RE.test(sp.date)) {
    const key = sp.date
    const { start, end } = dayBounds(key)
    const { bays, booked, blocked } = await getBusySpans(db, new Date(start), new Date(end))
    const dayMinutes = Math.round((end - start) / 60000) // 1380 / 1440 / 1500 on DST days
    const allSpans: Span[] = [...booked, ...blocked].flatMap((s) =>
      s.bayId === null ? bays.map((b) => ({ ...s, bayId: b.id })) : [s])
    const windows = allBaysFreeWindows(
      bays.length ? [...booked, ...blocked] : [], start, end, 60,
    )
    const hours = Array.from({ length: Math.ceil(dayMinutes / 60) }, (_, i) => i)
    const hourLabel = (h: number) => fmtTime(start + h * 3600000).replace(":00", "")
    const px = (min: number) => (min / 60) * HOUR_PX

    return (
      <main className="mx-auto max-w-xl px-3 py-5 text-white">
        <div className="flex items-center justify-between gap-2">
          <Link href={`${base}?date=${addDaysToDateKey(key, -1)}`} className="rounded-lg border border-white/10 px-3 py-2 text-sm">&larr;</Link>
          <div className="text-center">
            <div className="text-base font-semibold">{dayLabel(key)}</div>
            <Link href={`${base}?month=${key.slice(0, 7)}`} className="text-xs text-neutral-400 underline">Month</Link>
            {key !== today && <> <span className="text-neutral-600">·</span> <Link href={`${base}?date=${today}`} className="text-xs text-neutral-400 underline">Today</Link></>}
          </div>
          <Link href={`${base}?date=${addDaysToDateKey(key, 1)}`} className="rounded-lg border border-white/10 px-3 py-2 text-sm">&rarr;</Link>
        </div>

        <section className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
          <div className="text-sm font-semibold text-emerald-300">Best cleaning windows (all bays empty, 1 hr+)</div>
          {windows.length === 0
            ? <div className="mt-1 text-sm text-neutral-300">None today. Check single bays below.</div>
            : <ul className="mt-1 space-y-0.5 text-sm text-neutral-200">
                {windows.map((w) => <li key={w.start}>{fmtTime(w.start)} to {fmtTime(w.end)}</li>)}
              </ul>}
        </section>

        <div className="mt-4 flex text-xs text-neutral-400">
          <div style={{ width: 44 }} />
          {bays.map((b) => <div key={b.id} className="flex-1 text-center">{b.name}</div>)}
        </div>
        <div className="relative mt-1 flex" style={{ height: px(dayMinutes) }}>
          <div className="relative" style={{ width: 44 }}>
            {hours.map((h) => (
              <div key={h} className="absolute right-1 -translate-y-1/2 text-[10px] text-neutral-500" style={{ top: px(h * 60) }}>
                {h === 0 ? "" : hourLabel(h)}
              </div>
            ))}
          </div>
          {bays.map((b) => (
            <div key={b.id} className="relative flex-1 border-l border-white/10">
              {hours.map((h) => (
                <div key={h} className="absolute inset-x-0 border-t border-white/5" style={{ top: px(h * 60) }} />
              ))}
              {allSpans.filter((s) => s.bayId === b.id).map((s, i) => {
                const top = Math.max(0, minutesIntoDay(s.start, key))
                const bottom = Math.min(dayMinutes, minutesIntoDay(s.end, key))
                if (bottom <= top) return null
                const isBlock = blocked.some((x) => x.start === s.start && x.end === s.end && (x.bayId === s.bayId || x.bayId === null))
                return (
                  <div
                    key={i}
                    className={`absolute inset-x-0.5 overflow-hidden rounded px-1 shadow-sm text-[10px] leading-tight ${isBlock ? "border border-neutral-500/50 bg-[repeating-linear-gradient(135deg,rgba(115,115,115,0.25),rgba(115,115,115,0.25)_6px,rgba(115,115,115,0.1)_6px,rgba(115,115,115,0.1)_12px)] text-neutral-300" : "border border-brand/50 bg-brand/20 text-brand"}`}
                    style={{ top: px(top), height: Math.max(px(bottom - top), 14) }}
                  >
                    {px(bottom - top) >= 26 && <>{fmtTime(s.start)}<br />{fmtTime(s.end)}</>}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-neutral-500">Green = booked. Striped = blocked off. Blank = empty.</p>
      </main>
    )
  }

  // ── Month view ────────────────────────────────────────────────────────
  const ym = sp.month && MONTH_RE.test(sp.month) ? sp.month : today.slice(0, 7)
  const first = `${ym}-01`
  const nextFirst = `${shiftMonth(ym, 1)}-01`
  const { start: from } = dayBounds(first)
  const { start: to } = dayBounds(nextFirst)
  const { booked } = await getBusySpans(db, new Date(from), new Date(to))
  const days: string[] = []
  for (let k = first; k < nextFirst; k = addDaysToDateKey(k, 1)) days.push(k)
  const [y, m] = ym.split("-").map(Number)
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay()

  return (
    <main className="mx-auto max-w-xl px-3 py-5 text-white">
      <div className="flex items-center justify-between">
        <Link href={`${base}?month=${shiftMonth(ym, -1)}`} className="rounded-lg border border-white/10 px-3 py-2 text-sm">&larr;</Link>
        <div className="text-base font-semibold">{monthLabel(ym)}</div>
        <Link href={`${base}?month=${shiftMonth(ym, 1)}`} className="rounded-lg border border-white/10 px-3 py-2 text-sm">&rarr;</Link>
      </div>
      <div className="mt-4 grid grid-cols-7 gap-1 text-center text-[11px] text-neutral-500">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => <div key={d}>{d}</div>)}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-1">
        {Array.from({ length: lead }, (_, i) => <div key={`l${i}`} />)}
        {days.map((k) => {
          const mins = bookedMinutesOn(booked, k)
          const hrs = Math.round(mins / 60)
          return (
            <Link
              key={k}
              href={`${base}?date=${k}`}
              className={`flex min-h-[56px] flex-col items-center justify-center rounded-lg border text-sm ${k === today ? "border-emerald-400/70 bg-emerald-500/10" : "border-white/10 bg-white/5"}`}
            >
              <span className="font-medium">{Number(k.slice(8))}</span>
              <span className="text-[10px] text-neutral-400">{hrs > 0 ? `${hrs}h booked` : "open"}</span>
            </Link>
          )
        })}
      </div>
      <p className="mt-3 text-xs text-neutral-500">Tap a day to see when each bay is booked and the best times to clean.</p>
    </main>
  )
}
