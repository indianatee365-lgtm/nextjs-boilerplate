import Link from "next/link"
import { redirect } from "next/navigation"
import { createClient, createServiceClient } from "@/lib/supabase/server"
import { money, whenLabel, type EventRow } from "@/lib/events"
import NewEventForm, { type EventPrefill } from "./NewEventForm"
import { setEventRequestHandledAction } from "./actions"
import { baysLabel, dateLabel, hostLabel, timeLabel, type EventRequestRow } from "@/lib/events/request"

export const dynamic = "force-dynamic"

const STATUS: Record<string, string> = {
  awaiting_payment: "Awaiting payment", deposit_paid: "Deposit paid", paid: "Paid in full", cancelled: "Cancelled",
}

/** Upcoming (not over, not cancelled) first by date; everything else newest first. */
function splitEvents(all: EventRow[]): { upcoming: EventRow[]; past: EventRow[] } {
  const now = Date.now()
  const upcoming = all.filter((e) => new Date(e.ends_at).getTime() >= now && e.status !== "cancelled")
  return { upcoming, past: all.filter((e) => !upcoming.includes(e)).reverse() }
}

/** Admin "New event" fields from a customer's event request. */
function prefillFrom(r: EventRequestRow, bays: { id: string }[]): EventPrefill {
  const [firstName, ...rest] = r.name.split(/\s+/)
  const n = Number(r.bays)
  const extra = [
    r.host === "yes" ? "Wants a host." : r.host === "maybe" ? "Asked about a host." : null,
    r.tables === "yes" ? "Needs tables for food/cake." : null,
    r.notes,
  ].filter(Boolean).join("\n")
  return {
    title: r.event_name || r.occasion,
    firstName, lastName: rest.join(" "),
    phone: r.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3"),
    email: r.email,
    smsOk: r.reach_by === "text",
    date: r.event_date, startTime: r.start_time, hours: String(r.hours),
    bayIds: n >= 1 && n <= 4 ? bays.slice(0, n).map((b) => b.id) : [],
    notes: extra,
  }
}

export default async function AdminEventsPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db: any = await createServiceClient()
  const { data: p } = await db.from("profiles").select("role").eq("id", user.id).single()
  if ((p as { role: string } | null)?.role !== "admin") redirect("/account")

  const { data: events } = await db.from("events").select("*").order("starts_at", { ascending: true })
  const { upcoming, past } = splitEvents((events ?? []) as EventRow[])
  const { data: bays } = await db.from("bays").select("id, name, number").eq("active", true).order("number")
  const { data: reqData } = await db.from("event_requests").select("*").order("created_at", { ascending: false }).limit(40)
  const requests = (reqData ?? []) as EventRequestRow[]
  const openReqs = requests.filter((r) => !r.handled_at)
  const doneReqs = requests.filter((r) => r.handled_at).slice(0, 10)
  const fromReq = from ? requests.find((r) => r.id === from) : undefined
  const prefill = fromReq ? prefillFrom(fromReq, (bays ?? []) as { id: string }[]) : undefined

  const reqCard = (r: EventRequestRow) => (
    <div key={r.id} className="border-t border-white/10 px-4 py-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium text-white">{r.name} &middot; {r.occasion}{r.event_name ? ` (${r.event_name})` : ""}</p>
          <p className="text-neutral-300">{dateLabel(r.event_date)} {timeLabel(r.start_time)}, {Number(r.hours)} hr &middot; {baysLabel(r.bays)}</p>
          <p className="text-neutral-400">Host: {hostLabel(r.host)} &middot; Tables: {r.tables} &middot; Reach by {r.reach_by}</p>
          <p className="text-neutral-400"><a className="underline" href={`tel:${r.phone}`}>{r.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3")}</a> &middot; <a className="underline" href={`mailto:${r.email}`}>{r.email}</a></p>
          {r.notes && <p className="mt-1 whitespace-pre-line text-neutral-300">{r.notes}</p>}
          <p className="mt-1 text-xs text-neutral-500">Sent {new Date(r.created_at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {!r.handled_at && <Link href={`/admin/events?from=${r.id}#new-event`} className="text-brand underline">Make event</Link>}
          <form action={setEventRequestHandledAction.bind(null, r.id, !r.handled_at)}>
            <button type="submit" className="text-xs text-neutral-400 underline">{r.handled_at ? "Reopen" : "Mark handled"}</button>
          </form>
        </div>
      </div>
    </div>
  )

  const row = (e: EventRow) => (
    <Link key={e.id} href={`/admin/events/${e.id}`} className="flex items-center justify-between gap-3 border-t border-white/10 px-4 py-3 hover:bg-white/5">
      <div>
        <p className="font-medium text-white">{e.title}</p>
        <p className="text-xs text-neutral-400">{whenLabel(e.starts_at, e.ends_at)} &middot; {e.bay_ids.length} bay{e.bay_ids.length > 1 ? "s" : ""} &middot; {e.contact_name}</p>
      </div>
      <div className="text-right text-sm">
        <p className={e.status === "paid" ? "text-brand" : e.status === "cancelled" ? "text-neutral-500" : "text-amber-300"}>{STATUS[e.status]}</p>
        <p className="text-xs text-neutral-400">{money(e.amount_paid)} of {money(e.price_total)}</p>
      </div>
    </Link>
  )

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold text-white">Private events</h1>
        <Link href="/admin/tickets" className="text-sm text-brand underline">Ticketed parties &rarr;</Link>
      </div>
      <p className="mt-1 text-sm text-neutral-400">Agree a price, create the event here, and the customer gets a link to pay (deposit then balance, or in full). The bays are held as soon as you save.</p>

      <section className="mt-6 overflow-hidden rounded-xl border border-white/10">
        <div className="flex items-center justify-between gap-3 px-4 py-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-neutral-400">Requests from the event form</p>
          <span className="text-xs text-neutral-500">Customer link: tee365.org/events/request</span>
        </div>
        {openReqs.length ? openReqs.map(reqCard) : <p className="border-t border-white/10 px-4 py-3 text-sm text-neutral-500">No open requests.</p>}
        {doneReqs.length > 0 && (
          <details className="border-t border-white/10">
            <summary className="cursor-pointer px-4 py-2 text-xs text-neutral-500">Handled ({doneReqs.length})</summary>
            {doneReqs.map(reqCard)}
          </details>
        )}
      </section>

      <section className="mt-6 overflow-hidden rounded-xl border border-white/10">
        <p className="px-4 py-2 text-xs font-semibold uppercase tracking-wider text-neutral-400">Upcoming</p>
        {upcoming.length ? upcoming.map(row) : <p className="border-t border-white/10 px-4 py-3 text-sm text-neutral-500">None yet.</p>}
      </section>

      <section id="new-event" className="mt-8 scroll-mt-4">
        <h2 className="text-lg font-semibold text-white">New event{fromReq ? ` (from ${fromReq.name}'s request)` : ""}</h2>
        <NewEventForm key={fromReq?.id ?? "blank"} bays={(bays ?? []) as { id: string; name: string }[]} prefill={prefill} />
      </section>

      {past.length > 0 && (
        <section className="mt-8 overflow-hidden rounded-xl border border-white/10">
          <p className="px-4 py-2 text-xs font-semibold uppercase tracking-wider text-neutral-400">Past and cancelled</p>
          {past.map(row)}
        </section>
      )}
    </main>
  )
}
