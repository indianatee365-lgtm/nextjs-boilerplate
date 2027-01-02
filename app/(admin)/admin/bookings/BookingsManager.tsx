"use client"

import { addDaysToDateKey } from "@/lib/time/eastern"
import { useEffect, useMemo, useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { ChevronLeft, ChevronRight, X, Lock, CalendarRange, ArrowUpRight, Plus } from "lucide-react"
import CallCustomerButton from "@/components/admin/CallCustomerButton"
import { cancelBooking, blockTime, confirmBookingManually, rescheduleBooking, removeBlockedTime, updateBlockedTime, createManualBooking, sendBookingSms, extendBookingComp, endBookingNow, setLeftMess, issueDoorCodeNow } from "./actions"
import RefundControl from "./RefundControl"
import CustomerSearch from "../events/CustomerSearch"
import { withSenderId } from "@/lib/telnyx/sender-id"

// The text box starts with Jerrod's intro already typed (2026-11-28), so what
// he sees in the box is what goes out and what shows in the SMS thread. The
// Sir/Ma'am buttons swap the greeting without retyping on a phone.
const smsIntro = (title: "Sir" | "Ma'am") => `Hey ${title} - this is jerrod from Tee365. `

// Who added the extra time. Admin extensions are free and tracked in
// admin_extension_minutes; everything else in extension_minutes is time the
// customer paid for, and extension_revenue is what they paid.
function splitExtensions(b: Booking) {
  const total = Number(b.extension_minutes ?? 0)
  const admin = Math.min(total, Number(b.admin_extension_minutes ?? 0))
  return { admin, customer: total - admin, paid: Number(b.extension_revenue ?? 0) }
}

interface Booking {
  id: string
  starts_at: string
  ends_at: string
  status: string
  total: number
  duration_minutes: number
  extension_minutes?: number | null
  extension_count?: number | null
  extension_revenue?: number | null
  admin_extension_minutes?: number | null
  access_code: string | null
  notes: string | null
  parent_booking_id?: string | null
  cancelled_at: string | null
  refund_amount: number | null
  created_at?: string
  stripe_payment_intent_id?: string | null
  subtotal?: number
  membership_discount?: number
  coupon_discount?: number
  tax?: number
  gift_card_applied?: number
  credit_hours_applied?: number
  credit_discount?: number
  paid_at?: string | null
  left_mess_at?: string | null
  bays: { id: string; name: string; number: number } | null
  profiles: { id: string; first_name: string; last_name: string; phone: string | null; sms_consent?: boolean | null; email?: string | null; sms_opted_out_at?: string | null } | null
}

interface Bay { id: string; number: number; name: string }

interface BlockedTime {
  id: string
  bay_id: string | null
  starts_at: string
  ends_at: string
  reason: string | null
}

// Half-hour resolution, not hourly - BookingFlow.tsx snaps every booking to
// a :00/:30 boundary (confirmed 2026-08-29), so an hour-only grid renders a
// 10:30 booking as if it started at 10:00, which is exactly what makes an
// admin misjudge whether there's room to extend an adjacent booking.
const SLOTS = Array.from({ length: 48 }, (_, i) => i)

function slotToHourMinute(slot: number): { hour: number; minute: number } {
  return { hour: Math.floor(slot / 2), minute: (slot % 2) * 30 }
}

// Booking start as a 30-minute ET slot, for the popup's "Change time" picker.
function etStartSlot(iso: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Indiana/Indianapolis", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(iso))
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0)
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0)
  return h * 2 + (m >= 30 ? 1 : 0)
}

function slotLabel(slot: number): string {
  const { hour, minute } = slotToHourMinute(slot)
  const h12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour
  const ampm = hour < 12 ? "am" : "pm"
  return minute === 0 ? `${h12}${ampm}` : `${h12}:${minute}${ampm}`
}

// Grid row for a given half-hour slot - +2 to leave row 1 for the bay-name
// header (rows are 1-indexed in CSS Grid).
function slotRow(slot: number): number {
  return slot + 2
}

// roundUp=false for a booking's start (floor to the slot it's actually in),
// roundUp=true for its end (a booking ending mid-slot still visually blocks
// the full slot it ends in, rounding up rather than under-representing how
// long the bay is occupied).
function etSlot(date: Date, roundUp: boolean): number {
  const str = date.toLocaleString("en-US", {
    hour: "numeric", minute: "2-digit", hour12: false,
    timeZone: "America/Indiana/Indianapolis",
  })
  const [h, m] = str.split(":").map((s) => parseInt(s, 10))
  const totalMinutes = (h % 24) * 60 + m
  const raw = totalMinutes / 30
  return roundUp ? Math.ceil(raw) : Math.floor(raw)
}

// A booking's span on the day being shown (2026-12-12). Reading only the
// time of day turned a 10:30pm-2:30am session into a single 10:30 sliver
// (end 2:30 wraps below start), and the next morning never showed it. Now a
// session that started yesterday starts at the top of the grid and one that
// runs past midnight runs to the bottom, each labelled on the card.
function bookingSlotSpanOnDay(startsAt: string, endsAt: string, dayKey: string): { start: number; end: number; fromYesterday: boolean; pastMidnight: boolean } {
  const s = new Date(startsAt)
  // ends_at exactly at midnight belongs to this day, not the next.
  const e = new Date(new Date(endsAt).getTime() - 1)
  const fromYesterday = etDateKey(s) < dayKey
  const pastMidnight = etDateKey(e) > dayKey
  const start = fromYesterday ? 0 : etSlot(s, false)
  let end = pastMidnight ? SLOTS.length : etSlot(new Date(endsAt), true)
  if (end === 0 && !pastMidnight) end = SLOTS.length
  if (end <= start) end = start + 1
  return { start, end, fromYesterday, pastMidnight }
}

// Eastern calendar day (YYYY-MM-DD) an instant falls on.
function etDateKey(date: Date): string {
  return date.toLocaleDateString("en-CA", { timeZone: "America/Indiana/Indianapolis" })
}

// A block's span on the day being shown. Blocks can run for days (bay 3's
// Uneekor block, 2026-10-22, runs to Dec 31), and bookingSlotSpan only reads
// the time of day, which drew that block as a 6:30 to 7pm box on every day.
// A block that started before this day starts at the top, one that ends after
// it runs to the bottom.
function blockSlotSpanOnDay(startsAt: string, endsAt: string, dayKey: string): { start: number; end: number; multiDay: boolean } {
  const s = new Date(startsAt)
  const e = new Date(endsAt)
  const start = etDateKey(s) < dayKey ? 0 : etSlot(s, false)
  let end = etDateKey(e) > dayKey ? SLOTS.length : etSlot(e, true)
  if (end <= start) end = start + 1
  return { start, end, multiDay: etDateKey(s) !== etDateKey(e) }
}

function money(n: number | null | undefined): string {
  return `$${Number(n ?? 0).toFixed(2)}`
}

function fullDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis",
  })
}

function getAge(createdAt: string): string {
  const diff = Date.now() - new Date(createdAt).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export default function BookingsManager({
  bookings,
  bays,
  blockedTimes = [],
  selectedDate,
  pendingMode = false,
  initialBookingId,
}: {
  bookings: Booking[]
  bays: Bay[]
  blockedTimes?: BlockedTime[]
  selectedDate: string
  pendingMode?: boolean
  // ?booking=<id>: open that booking's detail panel on load (links from the
  // dashboard's Upcoming bookings list).
  initialBookingId?: string
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  // Detail-panel compose box and the result line under it. Both reset when a
  // different booking is opened, so a half-typed message never follows you
  // onto someone else's booking.
  const [smsBody, setSmsBody] = useState("")
  const [smsNote, setSmsNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [extendError, setExtendError] = useState<string | null>(null)
  const [endError, setEndError] = useState<string | null>(null)
  const [messError, setMessError] = useState<string | null>(null)
  const [blocking, setBlocking] = useState(false)
  // Staff-created booking, for the caller who does not text and will not use
  // the website, and for walk-ins. Before this the only way in was the
  // customer doing it themselves, so those people were simply turned away.
  const [creating, setCreating] = useState(false)
  const [savingNew, setSavingNew] = useState(false)
  const [createMsg, setCreateMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [createdLink, setCreatedLink] = useState<{ link: string; text: string } | null>(null)
  const [createForm, setCreateForm] = useState({
    firstName: "",
    lastName: "",
    phone: "",
    email: "",
    date: "",
    startTime: "",
    durationMinutes: 60,
    bayId: "",
  })
  const [statusFilter, setStatusFilter] = useState<"active" | "pending" | "cancelled" | "all">("active")
  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [detailBooking, setDetailBooking] = useState<Booking | null>(
    () => (initialBookingId ? bookings.find((b) => b.id === initialBookingId) ?? null : null),
  )

  // Clear the compose box and any result line whenever a different booking is
  // opened, so a half-typed message or a stale "Sent" never carries over onto
  // someone else's booking.
  useEffect(() => {
    setSmsBody(smsIntro("Sir"))
    setSmsNote(null)
    setExtendError(null)
    setMoveForm(detailBooking ? { bayId: detailBooking.bays?.id ?? "", slot: etStartSlot(detailBooking.starts_at) } : null)
    setIssuedCode(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailBooking?.id])
  // "Change time" in the booking popup: pick a bay and start time and move it.
  // Native drag and drop does not work on a phone or tablet, so this is the
  // touch-friendly way to move a booking (Jerrod 2026-12-19, two days in a row
  // he could not drag a booking on site). Same server action as a drop.
  const [moveForm, setMoveForm] = useState<{ bayId: string; slot: number } | null>(null)
  // Code minted from the popup's "Send door code now", shown until refresh catches up.
  const [issuedCode, setIssuedCode] = useState<string | null>(null)
  const [justDragged, setJustDragged] = useState(false)
  const [blockForm, setBlockForm] = useState({
    bayId: "" as string | null,
    date: selectedDate,
    startTime: "09:00",
    endTime: "10:00",
    reason: "",
  })

  function navigateDate(offset: number) {
    // This component only ever renders in day view (month view renders
    // MonthCalendar instead) - dropping view=day here fell back to
    // page.tsx's default (month), so Next/Prev silently bounced out of
    // day view instead of moving a day.
    router.push(`/admin/bookings?view=day&date=${addDaysToDateKey(selectedDate, offset)}`)
  }

  function handleSendSms(bookingId: string) {
    const body = smsBody.trim()
    if (!body) return
    setSmsNote(null)
    startTransition(async () => {
      try {
        await sendBookingSms(bookingId, body)
        setSmsBody(smsIntro("Sir"))
        setSmsNote({ ok: true, text: "Sent" })
        router.refresh()
      } catch (err) {
        setSmsNote({ ok: false, text: err instanceof Error ? err.message : "Could not send" })
      }
    })
  }

  function handleLeftMess(bookingId: string, leftMess: boolean) {
    setMessError(null)
    startTransition(async () => {
      try {
        await setLeftMess(bookingId, leftMess)
        setDetailBooking((d) => (d && d.id === bookingId ? { ...d, left_mess_at: leftMess ? new Date().toISOString() : null } : d))
        router.refresh()
      } catch (err) {
        setMessError(err instanceof Error ? err.message : "Could not save")
      }
    })
  }

  function handleExtend(bookingId: string, minutes: number) {
    setExtendError(null)
    startTransition(async () => {
      try {
        const res = await extendBookingComp(bookingId, minutes)
        if (!res.ok) { setExtendError(res.error); return }
        setDetailBooking(null)
        router.refresh()
      } catch (err) {
        setExtendError(err instanceof Error ? err.message : "Could not extend")
      }
    })
  }

  function handleEndNow(b: Booking) {
    setEndError(null)
    const name = b.profiles?.first_name ?? "the customer"
    const bay = b.bays?.name ?? "this bay"
    const partner = groupPartner(b.id)
    const msg =
      `End ${name}'s session on ${bay} now?\n\n` +
      `GSPro closes within about a minute. No refund, no text or email to the customer.` +
      (partner ? `\n\nOnly ${bay} ends. ${partner.bays?.name ?? "The other bay"} keeps going.` : "") +
      `\n\nUndo: use +15/30/60 min under Extend booking.`
    if (!confirm(msg)) return
    startTransition(async () => {
      try {
        await endBookingNow(b.id)
        setDetailBooking(null)
        router.refresh()
      } catch (err) {
        setEndError(err instanceof Error ? err.message : "Could not end the session")
      }
    })
  }

  // The other live bay of a two-bay booking, if this booking is half of one.
  function groupPartner(bookingId: string): Booking | undefined {
    const me = bookings.find((x) => x.id === bookingId)
    if (!me) return undefined
    return bookings.find((x) => x.id !== me.id && x.status !== "cancelled" &&
      (x.id === me.parent_booking_id || x.parent_booking_id === me.id))
  }

  function handleCancel(bookingId: string) {
    const partner = groupPartner(bookingId)
    let onlyThisBay = false
    if (partner) {
      const me = bookings.find((x) => x.id === bookingId)
      const both = confirm(`This is a two-bay booking (${me?.bays?.name ?? "this bay"} and ${partner.bays?.name ?? "another bay"}).\n\nOK = cancel BOTH bays and refund everything.\nCancel = choose to cancel just one bay.`)
      if (!both) {
        if (!confirm(`Cancel ONLY ${me?.bays?.name ?? "this bay"} and refund its share? ${partner.bays?.name ?? "The other bay"} stays booked.`)) return
        onlyThisBay = true
      }
    } else if (!confirm("Cancel this booking? A refund will be issued to the customer.")) return
    startTransition(async () => {
      try {
        await cancelBooking(bookingId, { onlyThisBay })
      } catch (err) {
        alert(err instanceof Error ? err.message : "Could not cancel that booking.")
      }
      router.refresh()
    })
  }

  function handleConfirm(bookingId: string) {
    if (!confirm("Manually confirm this booking and send SMS to customer?")) return
    startTransition(async () => {
      await confirmBookingManually(bookingId)
      router.refresh()
    })
  }

  // id is prefixed with its type ("booking:<id>" or "block:<id>") so a
  // single shared drop handler on the grid's background cells can tell the
  // two apart - both use the same native HTML5 drag-and-drop, just resolve
  // to different server actions on drop.
  // How many 30-min slots below the card's top edge it was grabbed, so a drop
  // lines up the card's START with the row under it, not the mouse (2026-11-20:
  // grabbing a 2-hour card by its middle used to land it an hour early).
  const grabOffsetRef = useRef(0)

  function moveToBaySameTime(booking: Booking, bay: Bay) {
    if (!confirm(`Move to ${bay.name}, same time? The customer will be texted/emailed.`)) return
    startTransition(async () => {
      try {
        await rescheduleBooking(booking.id, bay.id, booking.starts_at)
        setDetailBooking(null)
        router.refresh()
      } catch (err) {
        alert(err instanceof Error ? err.message : "Could not move that booking.")
      }
    })
  }

  function moveToChosenTime(booking: Booking) {
    if (!moveForm) return
    const bay = bays.find((x) => x.id === moveForm.bayId)
    if (!bay) return
    const dateKey = etDateKey(new Date(booking.starts_at))
    const { hour, minute } = slotToHourMinute(moveForm.slot)
    const startsAt = new Date(`${dateKey}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`)
    if (startsAt.getTime() === new Date(booking.starts_at).getTime() && bay.id === booking.bays?.id) return
    const when = startsAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })
    const msg = groupPartner(booking.id)
      ? `This is a two-bay booking, so both bays move. This one goes to ${bay.name} at ${when} and the other lands in the bay next to it. Price stays the same and the customer will be texted/emailed. Move both?`
      : `Move this booking to ${bay.name} at ${when}? Price stays the same and the customer will be texted/emailed the new time.`
    if (!confirm(msg)) return
    startTransition(async () => {
      try {
        await rescheduleBooking(booking.id, bay.id, startsAt.toISOString())
        setDetailBooking(null)
        router.refresh()
      } catch (err) {
        alert(err instanceof Error ? err.message : "Could not move that booking.")
      }
    })
  }

  function handleDragStart(e: React.DragEvent, id: string) {
    e.dataTransfer.setData("text/plain", id)
    e.dataTransfer.effectAllowed = "move"
    setJustDragged(true)
  }

  // Chrome doesn't fire a click after a real drag, but this guards the other
  // browsers/edge cases that do - a card drop shouldn't also pop the detail
  // panel open on top of the "move this booking?" confirm dialog.
  function handleDragEnd() {
    grabOffsetRef.current = 0
    setTimeout(() => setJustDragged(false), 0)
  }

  function handleDrop(e: React.DragEvent, bay: Bay, slot: number) {
    e.preventDefault()
    setDragOverKey(null)
    const raw = e.dataTransfer.getData("text/plain")
    if (!raw) return
    const sep = raw.indexOf(":")
    if (sep === -1) return
    const type = raw.slice(0, sep)
    const id = raw.slice(sep + 1)

    // Same-day-only by design - the grid only ever shows one date, so this
    // is the only time this action can construct. Server recomputes booking
    // duration from the booking's own duration_minutes rather than trusting
    // a client-sent end time; block duration is preserved the same way below.
    const grabbed = type === "booking" ? grabOffsetRef.current : 0
    const dropSlot = Math.max(0, slot - grabbed)
    const { hour, minute } = slotToHourMinute(dropSlot)
    let startsAt = new Date(`${selectedDate}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`)

    if (type === "booking") {
      // Most moves are "same time, other bay": a drop in another bay within
      // 30 minutes of the original start keeps the exact original time.
      const moving = bookings.find((x) => x.id === id)
      if (moving && moving.bays?.id !== bay.id) {
        const origSlot = bookingSlotSpanOnDay(moving.starts_at, moving.ends_at, selectedDate).start
        if (Math.abs(dropSlot - origSlot) <= 1) startsAt = new Date(moving.starts_at)
      }
      const when = startsAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })
      const partner = groupPartner(id)
      const msg = partner
        ? `This is a two-bay booking, so both bays move. This one goes to ${bay.name} at ${when} and the other lands in the bay next to it. Price stays the same and the customer will be texted/emailed. Move both?`
        : `Move this booking to ${bay.name} at ${when}? Price stays the same and the customer will be texted/emailed the new time.`
      if (!confirm(msg)) return
      startTransition(async () => {
        try {
          await rescheduleBooking(id, bay.id, startsAt.toISOString())
          router.refresh()
        } catch (err) {
          alert(err instanceof Error ? err.message : "Could not move that booking.")
        }
      })
    } else if (type === "block") {
      const block = blockedTimes.find((b) => b.id === id)
      if (!block) return
      const durationMs = new Date(block.ends_at).getTime() - new Date(block.starts_at).getTime()
      const endsAt = new Date(startsAt.getTime() + durationMs)
      if (!confirm(`Move this block to ${bay.name} at ${slotLabel(slot)}?`)) return
      startTransition(async () => {
        try {
          await updateBlockedTime(id, { bayId: bay.id, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() })
          router.refresh()
        } catch (err) {
          alert(err instanceof Error ? err.message : "Could not move that block.")
        }
      })
    }
  }

  // Resize-by-dragging-an-edge for blocked-time cards (bookings don't get
  // this - only blocks, per Jerrod's ask 2026-09-04). resizeRef is the
  // source of truth read on mouseup; resizePreview is only for the live
  // visual (grid-row) update while dragging, since a state closure captured
  // at mousedown-time would go stale across mousemove events otherwise.
  const resizeRef = useRef<{
    id: string
    edge: "start" | "end"
    origStart: number
    origEnd: number
  } | null>(null)
  const [isResizing, setIsResizing] = useState(false)
  const [resizePreview, setResizePreview] = useState<{ id: string; start: number; end: number } | null>(null)

  function startResize(e: React.MouseEvent, block: BlockedTime, edge: "start" | "end") {
    e.preventDefault()
    e.stopPropagation()
    const { start, end } = bookingSlotSpanOnDay(block.starts_at, block.ends_at, selectedDate)
    resizeRef.current = { id: block.id, edge, origStart: start, origEnd: end }
    setResizePreview({ id: block.id, start, end })
    setIsResizing(true)
  }

  useEffect(() => {
    if (!isResizing) return

    function slotFromPoint(clientX: number, clientY: number): number | null {
      const el = document.elementFromPoint(clientX, clientY)
      const cell = el?.closest("[data-slot]") as HTMLElement | null
      if (!cell?.dataset.slot) return null
      return parseInt(cell.dataset.slot, 10)
    }

    function onMove(e: MouseEvent) {
      const r = resizeRef.current
      if (!r) return
      const slot = slotFromPoint(e.clientX, e.clientY)
      if (slot === null) return
      if (r.edge === "start") {
        const newStart = Math.max(0, Math.min(slot, r.origEnd - 1))
        setResizePreview({ id: r.id, start: newStart, end: r.origEnd })
      } else {
        const newEnd = Math.min(SLOTS.length, Math.max(slot + 1, r.origStart + 1))
        setResizePreview({ id: r.id, start: r.origStart, end: newEnd })
      }
    }

    function onUp() {
      const r = resizeRef.current
      resizeRef.current = null
      setIsResizing(false)
      setResizePreview((preview) => {
        if (r && preview && preview.id === r.id && (preview.start !== r.origStart || preview.end !== r.origEnd)) {
          const { hour: sh, minute: sm } = slotToHourMinute(preview.start)
          const { hour: eh, minute: em } = slotToHourMinute(preview.end)
          const newStartsAt = new Date(`${selectedDate}T${String(sh).padStart(2, "0")}:${String(sm).padStart(2, "0")}:00`)
          const newEndsAt = new Date(`${selectedDate}T${String(eh).padStart(2, "0")}:${String(em).padStart(2, "0")}:00`)
          startTransition(async () => {
            try {
              await updateBlockedTime(r.id, { startsAt: newStartsAt.toISOString(), endsAt: newEndsAt.toISOString() })
              router.refresh()
            } catch (err) {
              alert(err instanceof Error ? err.message : "Could not resize that block.")
            }
          })
        }
        return null
      })
    }

    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
    return () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
    }
  }, [isResizing, selectedDate, router, startTransition])

  async function handleBlock(e: React.FormEvent) {
    e.preventDefault()
    const startsAt = new Date(`${blockForm.date}T${blockForm.startTime}:00`)
    const endsAt = new Date(`${blockForm.date}T${blockForm.endTime}:00`)
    await blockTime({
      bayId: blockForm.bayId || null,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      reason: blockForm.reason,
    })
    setBlocking(false)
    router.refresh()
  }

  function handleRemoveBlock(blockId: string) {
    if (!confirm("Remove this block? The time will become bookable again.")) return
    startTransition(async () => {
      await removeBlockedTime(blockId)
      router.refresh()
    })
  }

  const displayDate = new Date(`${selectedDate}T12:00:00`)

  // Current-time indicator: only meaningful on the day actually showing
  // "now" - a past or future date has no real "now" row to draw. Positioned
  // as a fractional offset within its half-hour slot's own row rather than
  // computed against real pixel heights, since row heights vary with
  // content (minmax(20px, auto)) - close enough for an at-a-glance line,
  // not meant to be pixel-exact.
  const todayET = new Date().toLocaleDateString("en-CA", { timeZone: "America/Indiana/Indianapolis" })
  const isToday = selectedDate === todayET
  const nowET = new Date().toLocaleString("en-US", {
    hour: "numeric", minute: "2-digit", second: "2-digit", hour12: false,
    timeZone: "America/Indiana/Indianapolis",
  })
  const [nowH, nowM, nowS] = nowET.split(":").map((s) => parseInt(s, 10))
  const nowTotalMinutes = (nowH % 24) * 60 + nowM + nowS / 60
  const nowSlot = Math.floor(nowTotalMinutes / 30)
  const nowFraction = (nowTotalMinutes % 30) / 30
  const nowMs = new Date().getTime()

  const statusCounts = useMemo(() => ({
    active: bookings.filter((b) => b.status === "confirmed").length,
    pending: bookings.filter((b) => b.status === "pending").length,
    cancelled: bookings.filter((b) => b.status === "cancelled").length,
    all: bookings.length,
  }), [bookings])

  const visibleBookings = useMemo(() => {
    if (statusFilter === "all") return bookings
    if (statusFilter === "active") return bookings.filter((b) => b.status === "confirmed")
    return bookings.filter((b) => b.status === statusFilter)
  }, [bookings, statusFilter])

  return (
    <div className="mt-6 space-y-6">
      {/* Pending payments view */}
      {pendingMode && (
        <div>
          <div className="mb-4 flex items-center justify-between">
            <button
              onClick={() => router.push("/admin/bookings")}
              className="flex items-center gap-1 text-sm text-neutral-400 hover:text-white"
            >
              <ChevronLeft size={14} /> Back to calendar
            </button>
            <span className="text-sm text-neutral-500">{bookings.length} pending payment{bookings.length !== 1 ? "s" : ""}</span>
          </div>
          {bookings.length === 0 ? (
            <p className="text-sm text-neutral-500">No pending payments.</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-white/10">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-white/10 text-left text-xs text-neutral-500">
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Bay</th>
                    <th className="px-4 py-3">Booking time</th>
                    <th className="px-4 py-3">Amount</th>
                    <th className="px-4 py-3">Age</th>
                    <th className="px-4 py-3">Stripe PI</th>
                  </tr>
                </thead>
                <tbody>
                  {bookings.map((b) => (
                    <tr key={b.id} className="border-b border-white/5 text-neutral-300">
                      <td className="px-4 py-3">
                        {b.profiles ? `${b.profiles.first_name} ${b.profiles.last_name}` : "N/A"}
                      </td>
                      <td className="px-4 py-3">{b.bays?.name ?? "N/A"}</td>
                      <td className="px-4 py-3">
                        {new Date(b.starts_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Indiana/Indianapolis" })}{" "}
                        {new Date(b.starts_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}
                      </td>
                      <td className="px-4 py-3">${Number(b.total).toFixed(2)}</td>
                      <td className="px-4 py-3 text-neutral-500">{b.created_at ? getAge(b.created_at) : "N/A"}</td>
                      <td className="px-4 py-3 font-mono text-xs text-neutral-600">{b.stripe_payment_intent_id ?? "N/A"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {/* Date navigation + grid (hidden in pending mode) */}
      {!pendingMode && (
      <>
      <div className="flex items-center gap-4">
        <button onClick={() => navigateDate(-1)} className="btn-ghost p-2"><ChevronLeft size={18} /></button>
        <span className="text-lg font-medium text-white">
          {displayDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
        </span>
        <button onClick={() => navigateDate(1)} className="btn-ghost p-2"><ChevronRight size={18} /></button>
        <button
          onClick={() => router.push(`/admin/bookings?view=month&date=${selectedDate}`)}
          className="btn-secondary flex items-center gap-2 text-sm"
        >
          <CalendarRange size={14} /> Month view
        </button>
        <button
          onClick={() => {
            setCreateMsg(null)
            setCreateForm((f) => ({ ...f, date: f.date || selectedDate }))
            setCreating(true)
          }}
          className="ml-auto btn-primary flex items-center gap-2 text-sm"
        >
          <Plus size={14} /> New booking
        </button>
        <button onClick={() => setBlocking(true)} className="btn-secondary flex items-center gap-2 text-sm">
          <Lock size={14} /> Block Time
        </button>
      </div>

      {/* Status filter tabs - opens on Active so a day full of cancelled bookings doesn't bury it */}
      <div className="flex items-center gap-2">
        {(["active", "pending", "cancelled", "all"] as const).map((s) => {
          const activeClasses =
            s === "active" ? "bg-brand/20 text-brand"
            : s === "pending" ? "bg-yellow-500/20 text-yellow-400"
            : s === "cancelled" ? "bg-red-500/20 text-red-400"
            : "bg-white/15 text-white"
          return (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`rounded-full px-3 py-1 text-xs font-medium capitalize transition ${
                statusFilter === s ? activeClasses : "bg-white/5 text-neutral-500 hover:text-neutral-300"
              }`}
            >
              {s} ({statusCounts[s]})
            </button>
          )
        })}
      </div>

      {/* Bay grid view - one unified grid (not 24 stacked per-hour grids) at
          half-hour resolution, so a booking's card spans its actual duration
          and lands on the real :00/:30 boundary it starts on, instead of only
          ever appearing in - and snapping to - its start hour's cell. */}
      <div className="overflow-x-auto [--tee-gutter:44px] sm:[--tee-gutter:80px]">
        <div
          className="grid min-w-0 sm:min-w-[700px]"
          style={{
            // The time gutter shrinks on phones so the bay columns get the
            // space. minmax(0, 1fr) lets a column go narrower than its content
            // instead of forcing horizontal overflow.
            gridTemplateColumns: `var(--tee-gutter, 80px) repeat(${bays.length}, minmax(0, 1fr))`,
            // Fixed half-hour rows (2026-11-28). Auto rows grew to fit card
            // text, so on a phone (narrow columns, wrapped text) busy hours got
            // taller than empty ones and later cards no longer sat at their
            // real time. Cards clip their text instead; tap for details.
            gridTemplateRows: `auto repeat(48, 28px)`,
          }}
        >
          {/* Header row */}
          <div style={{ gridColumn: 1, gridRow: 1 }} />
          {bays.map((bay, bi) => (
            <div
              key={bay.id}
              style={{ gridColumn: bi + 2, gridRow: 1 }}
              className="px-2 pb-1 text-center text-xs font-medium text-neutral-300"
            >
              {bay.name}
            </div>
          ))}

          {/* Half-hour labels - only the on-the-hour slots get text, to avoid
              a cluttered every-30-min label column, but every slot still gets
              its own row so bookings can land precisely. */}
          {SLOTS.map((slot) => {
            const onHour = slot % 2 === 0
            return (
              <div
                key={`label-${slot}`}
                style={{ gridColumn: 1, gridRow: slotRow(slot) }}
                className={`py-1 pr-3 text-right text-[10px] text-neutral-600 ${onHour ? "border-t border-white/5" : ""}`}
              >
                {onHour ? slotLabel(slot) : ""}
              </div>
            )
          })}

          {/* Drop-target background cells - one per bay/half-hour regardless
              of whether a booking currently occupies it, so there's always
              somewhere to drop onto (including slots "covered" only by
              another booking's span, which sit visually beneath that card). */}
          {bays.map((bay, bi) =>
            SLOTS.map((slot) => {
              const cellKey = `${bay.id}-${slot}`
              const onHour = slot % 2 === 0
              return (
                <div
                  key={cellKey}
                  data-slot={slot}
                  style={{ gridColumn: bi + 2, gridRow: slotRow(slot) }}
                  className={`border-l border-t transition-colors ${onHour ? "border-white/5" : "border-white/[0.03]"} ${
                    dragOverKey === cellKey ? "bg-brand/10 ring-1 ring-inset ring-brand/40" : ""
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = "move"
                    if (dragOverKey !== cellKey) setDragOverKey(cellKey)
                  }}
                  onDragLeave={() => setDragOverKey((k) => (k === cellKey ? null : k))}
                  onDrop={(e) => handleDrop(e, bay, slot)}
                />
              )
            })
          )}

          {/* Current-time line - only on today's grid, see isToday/nowSlot
              above. pointer-events-none so it never intercepts drag/drop or
              clicks meant for the cells and cards underneath it. */}
          {isToday && nowSlot >= 0 && nowSlot < SLOTS.length && (
            <div
              style={{ gridColumn: "1 / -1", gridRow: slotRow(nowSlot) }}
              className="pointer-events-none relative z-10"
            >
              <div
                className="absolute left-0 right-0 flex items-center"
                style={{ top: `${nowFraction * 100}%` }}
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
                <span className="h-px flex-1 bg-red-500/70" />
              </div>
            </div>
          )}

          {/* Blocked-time cards - a null bay_id means "all bays," rendered as
              one card spanning every bay column rather than duplicated per
              bay. Draggable to a different bay/time same as booking cards;
              the top/bottom edge handles resize it (drag to change start or
              end) - both write through updateBlockedTime(). Click the body
              (not a handle) to remove it instead. */}
          {blockedTimes.map((block) => {
            const isBeingResized = resizePreview?.id === block.id
            const daySpan = blockSlotSpanOnDay(block.starts_at, block.ends_at, selectedDate)
            // Moving and resizing rebuild the block from this one day's times,
            // which would cut a multi-day block down to a few hours. Click to
            // remove (with its confirm) still works.
            const multiDay = daySpan.multiDay
            const { start, end } = isBeingResized
              ? { start: resizePreview.start, end: resizePreview.end }
              : daySpan
            const gridColumn = block.bay_id === null
              ? "2 / -1"
              : (() => {
                  const bi = bays.findIndex((b) => b.id === block.bay_id)
                  return bi === -1 ? undefined : bi + 2
                })()
            if (gridColumn === undefined) return null
            return (
              <div
                key={block.id}
                style={{ gridColumn, gridRow: `${slotRow(start)} / ${slotRow(end)}`, pointerEvents: isResizing ? "none" : undefined }}
                draggable={!multiDay}
                onDragStart={(e) => handleDragStart(e, `block:${block.id}`)}
                onDragEnd={handleDragEnd}
                onClick={() => { if (!justDragged && !isResizing) handleRemoveBlock(block.id) }}
                title={multiDay
                  ? `Blocked until ${fullDateTime(block.ends_at)}. Runs over several days, so it can't be moved or resized here. Click to remove the whole block.`
                  : "Drag to move, drag top/bottom edge to resize, click to remove"}
                className={`relative m-1 flex ${multiDay ? "cursor-pointer" : "cursor-grab"} flex-col justify-center overflow-visible rounded border border-neutral-500/50 bg-[repeating-linear-gradient(135deg,rgba(115,115,115,0.25),rgba(115,115,115,0.25)_6px,rgba(115,115,115,0.1)_6px,rgba(115,115,115,0.1)_12px)] px-2 py-1 text-xs text-neutral-300 hover:border-neutral-300 active:cursor-grabbing ${isBeingResized ? "border-brand/60 ring-1 ring-brand/40" : ""}`}
              >
                {!multiDay && (
                  <div
                    onMouseDown={(e) => startResize(e, block, "start")}
                    className="absolute inset-x-0 top-0 h-1.5 cursor-ns-resize"
                  />
                )}
                <div className="flex items-center gap-1 font-medium">
                  <Lock size={10} /> Blocked
                </div>
                {block.reason && <div className="truncate opacity-75">{block.reason}</div>}
                {multiDay && <div className="truncate opacity-60">Until {fullDateTime(block.ends_at)}</div>}
                {!multiDay && (
                  <div
                    onMouseDown={(e) => startResize(e, block, "end")}
                    className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
                  />
                )}
              </div>
            )
          })}

          {/* Booking cards - spans start-slot to end-slot so the card visually
              blocks out the whole session at its real :00/:30 position, not
              just the hour it started in. */}
          {bays.map((bay, bi) =>
            visibleBookings
              .filter((booking) => booking.bays?.id === bay.id)
              .map((booking) => {
                const { start, end, fromYesterday, pastMidnight } = bookingSlotSpanOnDay(booking.starts_at, booking.ends_at, selectedDate)
                // A finished session is a good outcome, not a faded one -
                // Jerrod's call 2026-08-31: gray read as "less important,"
                // completed should read as positive (green), same family as
                // the confirm/completed checkmarks elsewhere on this page.
                const isCompleted = booking.status === "confirmed" && new Date(booking.ends_at).getTime() < nowMs
                return (
                  <div
                    key={booking.id}
                    style={{ gridColumn: bi + 2, gridRow: `${slotRow(start)} / ${slotRow(end)}` }}
                    // Drop rebuilds the start on the date being shown, so a
                    // session carried over from yesterday can't be dragged here.
                    draggable={booking.status !== "cancelled" && !isCompleted && !fromYesterday}
                    onDragStart={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect()
                      const span = Math.max(1, end - start)
                      grabOffsetRef.current = Math.max(0, Math.min(span - 1, Math.floor((e.clientY - rect.top) / (rect.height / span))))
                      handleDragStart(e, `booking:${booking.id}`)
                    }}
                    onDragEnd={handleDragEnd}
                    onClick={() => { if (!justDragged) setDetailBooking(booking) }}
                    className={`m-1 overflow-hidden rounded border px-2 py-1 text-xs shadow-sm ${booking.status !== "cancelled" && !isCompleted ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"} ${
                      isCompleted
                        ? "border-green-500/50 bg-green-500/15 text-green-400"
                        : booking.status === "confirmed"
                        ? "border-brand/50 bg-brand/20 text-brand"
                        : booking.status === "cancelled"
                        ? "border-red-500/50 bg-red-500/20 text-red-400 line-through"
                        : "border-yellow-500/50 bg-yellow-500/20 text-yellow-400"
                    }`}
                  >
                    {fromYesterday && (
                      <div className="text-[10px] font-medium opacity-75">↑ from yesterday</div>
                    )}
                    <div className="font-medium">
                      {booking.profiles?.first_name} {booking.profiles?.last_name?.[0]}.
                    </div>
                    <div className="opacity-75">
                      {fromYesterday && "Yest "}
                      {new Date(booking.starts_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}
                      {" – "}
                      {new Date(booking.ends_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}
                      {pastMidnight && " tmrw"}
                    </div>
                    {pastMidnight && (
                      <div className="text-[10px] font-medium opacity-75">continues past midnight ↓</div>
                    )}
                    {splitExtensions(booking).customer > 0 && (
                      <div className="font-medium text-amber-400">
                        +{splitExtensions(booking).customer} min by customer, ${splitExtensions(booking).paid.toFixed(2)}
                      </div>
                    )}
                    {splitExtensions(booking).admin > 0 && (
                      <div className="font-medium text-sky-400">
                        +{splitExtensions(booking).admin} min by you, $0
                      </div>
                    )}
                    {booking.status === "confirmed" && (
                      isCompleted ? (
                        <span className="mt-0.5 flex items-center gap-0.5 text-green-400">
                          ✓ Completed
                        </span>
                      ) : (
                        <button
                          onClick={(e) => { e.stopPropagation(); handleCancel(booking.id) }}
                          className="mt-0.5 flex items-center gap-0.5 text-red-400 hover:text-red-300"
                        >
                          <X size={10} /> Cancel
                        </button>
                      )
                    )}
                    {booking.status === "pending" && (
                      <button
                        onClick={(e) => { e.stopPropagation(); handleConfirm(booking.id) }}
                        className="mt-0.5 flex items-center gap-0.5 text-green-400 hover:text-green-300"
                      >
                        ✓ Confirm + SMS
                      </button>
                    )}
                  </div>
                )
              })
          )}
        </div>
      </div>
      </>
      )}
      {/* Staff-created booking modal */}
      {creating && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#0a0a0a] p-6">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-white">New booking</h2>
              <button onClick={() => { setCreating(false); setCreatedLink(null) }} className="text-neutral-400 hover:text-white"><X size={18} /></button>
            </div>
            {createdLink ? (
              <div className="space-y-4">
                <p className="text-sm text-neutral-200">{createdLink.text}</p>
                <div className="flex gap-2">
                  <input readOnly value={createdLink.link} onFocus={(e) => e.target.select()} className="input w-full" aria-label="Payment link" />
                  <button type="button" className="btn-secondary px-3 text-xs" onClick={() => navigator.clipboard.writeText(createdLink.link)}>Copy</button>
                </div>
                <p className="text-xs text-neutral-500">The bay is held for 15 minutes. If they don&apos;t pay by then it frees up on its own.</p>
                <button type="button" className="btn-primary w-full" onClick={() => { setCreating(false); setCreatedLink(null) }}>Done</button>
              </div>
            ) : (<>
            <p className="mb-4 text-xs text-neutral-500">
              For customers who can&apos;t book online. &quot;Book + text payment link&quot; holds the bay for 15 minutes
              and texts them a link to pay (uses their pack hours first). &quot;Comp&quot; books it free, no link.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                const mode = ((e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "comp" ? "comp" : "link") as "link" | "comp"
                setCreateMsg(null)
                setSavingNew(true)
                try {
                  const res = await createManualBooking({
                    firstName: createForm.firstName,
                    lastName: createForm.lastName,
                    phone: createForm.phone,
                    email: createForm.email || undefined,
                    date: createForm.date,
                    startTime: createForm.startTime,
                    durationMinutes: Number(createForm.durationMinutes),
                    bayId: createForm.bayId || null,
                    mode,
                  })
                  if (res.ok && res.link) {
                    setCreatedLink({
                      link: res.link,
                      text: (res.texted ? "Held " : "Held, but the text did NOT send. Send them this link yourself. ") +
                        (res.bayName || "a bay") + (res.texted ? " and texted them the payment link." : ""),
                    })
                    setCreateForm((f) => ({ ...f, firstName: "", lastName: "", phone: "", email: "", startTime: "" }))
                    router.refresh()
                  } else if (res.ok) {
                    setCreating(false)
                    setCreateMsg({ ok: true, text: (res.coveredByPack ? "Booked " + (res.bayName || "a bay") + ", covered by their pack hours." : "Comped " + (res.bayName || "a bay") + ", no charge.") })
                    setCreateForm((f) => ({ ...f, firstName: "", lastName: "", phone: "", email: "", startTime: "" }))
                    router.refresh()
                  } else {
                    setCreateMsg({ ok: false, text: res.error || "Could not create that booking." })
                  }
                } catch (err) {
                  setCreateMsg({ ok: false, text: err instanceof Error ? err.message : "Something went wrong." })
                } finally {
                  setSavingNew(false)
                }
              }}
              className="space-y-4"
            >
              {/* 2027-01-01: same search the Events form has, so an existing
                  customer is one pick instead of retyping name and phone. */}
              <CustomerSearch onPick={(c) => setCreateForm((f) => ({
                ...f,
                firstName: c.first_name ?? "",
                lastName: c.last_name ?? "",
                phone: c.phoneFormatted,
                email: c.email ?? "",
              }))} />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">First name</label>
                  <input className="input" value={createForm.firstName} required
                    onChange={(e) => setCreateForm((f) => ({ ...f, firstName: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Last name</label>
                  <input className="input" value={createForm.lastName} required
                    onChange={(e) => setCreateForm((f) => ({ ...f, lastName: e.target.value }))} />
                </div>
              </div>
              <div>
                <label className="label">Phone</label>
                <input className="input" type="tel" placeholder="574 555 0123" value={createForm.phone} required
                  onChange={(e) => setCreateForm((f) => ({ ...f, phone: e.target.value }))} />
              </div>
              <div>
                <label className="label">Email (optional)</label>
                <input className="input" type="email" value={createForm.email}
                  onChange={(e) => setCreateForm((f) => ({ ...f, email: e.target.value }))} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Date</label>
                  <input className="input" type="date" value={createForm.date} required
                    onChange={(e) => setCreateForm((f) => ({ ...f, date: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Start time</label>
                  <input className="input" type="time" step={1800} value={createForm.startTime} required
                    onChange={(e) => setCreateForm((f) => ({ ...f, startTime: e.target.value }))} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Duration</label>
                  <select className="input" value={createForm.durationMinutes}
                    onChange={(e) => setCreateForm((f) => ({ ...f, durationMinutes: Number(e.target.value) }))}>
                    {[60, 90, 120, 150, 180, 210, 240].map((mins) => (
                      <option key={mins} value={mins}>{mins / 60} hr</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Bay</label>
                  <select className="input" value={createForm.bayId}
                    onChange={(e) => setCreateForm((f) => ({ ...f, bayId: e.target.value }))}>
                    <option value="">Auto (first free)</option>
                    {bays.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
              </div>
              {createMsg && !createMsg.ok && (
                <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                  {createMsg.text}
                </p>
              )}
              <button type="submit" name="mode" value="link" className="btn-primary w-full" disabled={savingNew}>
                {savingNew ? "Booking..." : "Book + text payment link"}
              </button>
              <button type="submit" name="mode" value="comp" className="w-full text-center text-sm text-neutral-400 underline" disabled={savingNew}>
                Comp it (no charge, no link)
              </button>
            </form>
            </>)}
          </div>
        </div>
      )}
      {createMsg && createMsg.ok && !creating && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-green-500/30 bg-green-500/10 px-4 py-2 text-sm text-green-300">
          {createMsg.text}
        </div>
      )}
      {/* Block time modal */}
      {blocking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0a0a0a] p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-white">Block Time</h2>
              <button onClick={() => setBlocking(false)} className="text-neutral-400 hover:text-white"><X size={18} /></button>
            </div>
            <form onSubmit={handleBlock} className="space-y-4">
              <div>
                <label className="label">Bay (leave blank for all bays)</label>
                <select
                  className="input"
                  value={blockForm.bayId ?? ""}
                  onChange={(e) => setBlockForm((f) => ({ ...f, bayId: e.target.value || null }))}
                >
                  <option value="">All bays</option>
                  {bays.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Date</label>
                <input
                  type="date"
                  className="input"
                  value={blockForm.date}
                  onChange={(e) => setBlockForm((f) => ({ ...f, date: e.target.value }))}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Start time</label>
                  <input
                    type="time"
                    className="input"
                    value={blockForm.startTime}
                    onChange={(e) => setBlockForm((f) => ({ ...f, startTime: e.target.value }))}
                    required
                  />
                </div>
                <div>
                  <label className="label">End time</label>
                  <input
                    type="time"
                    className="input"
                    value={blockForm.endTime}
                    onChange={(e) => setBlockForm((f) => ({ ...f, endTime: e.target.value }))}
                    required
                  />
                </div>
              </div>
              <div>
                <label className="label">Reason (optional)</label>
                <input
                  type="text"
                  className="input"
                  value={blockForm.reason}
                  onChange={(e) => setBlockForm((f) => ({ ...f, reason: e.target.value }))}
                  placeholder="e.g. Maintenance"
                />
              </div>
              <button type="submit" className="btn-primary w-full">Block time</button>
            </form>
          </div>
        </div>
      )}

      {/* Booking detail panel */}
      {detailBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4" onClick={() => setDetailBooking(null)}>
          <div
            className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0a0a0a] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between">
              <div>
                {/* The customer's name opens their profile. Everything else
                    about a booking is on this card already, so the one question
                    it could not answer was "who is this person" - membership,
                    history, whether they have been in before. */}
                {detailBooking.profiles ? (
                  <Link
                    href={`/admin/users/${detailBooking.profiles.id}`}
                    className="group inline-flex items-center gap-1.5 text-lg font-semibold text-white transition hover:text-brand"
                  >
                    {detailBooking.profiles.first_name} {detailBooking.profiles.last_name}
                    <ArrowUpRight
                      size={16}
                      className="text-neutral-500 transition group-hover:text-brand"
                    />
                  </Link>
                ) : (
                  <h2 className="text-lg font-semibold text-white">Unknown customer</h2>
                )}
                <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-medium capitalize ${
                  detailBooking.status === "confirmed" ? "bg-brand/20 text-brand"
                  : detailBooking.status === "cancelled" ? "bg-red-500/20 text-red-400"
                  : "bg-yellow-500/20 text-yellow-400"
                }`}>
                  {detailBooking.status}
                </span>
              </div>
              <button onClick={() => setDetailBooking(null)} className="text-neutral-400 hover:text-white">
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-neutral-500">Bay</span>
                <span className="text-white">{detailBooking.bays?.name ?? "N/A"}</span>
              </div>
              {detailBooking.status !== "cancelled" && new Date(detailBooking.ends_at).getTime() > nowMs && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-neutral-500">Move to</span>
                  <div className="flex flex-wrap justify-end gap-1">
                    {bays.filter((bay) => bay.id !== detailBooking.bays?.id).map((bay) => (
                      <button
                        key={bay.id}
                        onClick={() => moveToBaySameTime(detailBooking, bay)}
                        disabled={isPending}
                        className="rounded border border-white/15 px-2 py-0.5 text-xs text-neutral-200 hover:bg-white/10 disabled:opacity-50"
                      >
                        {bay.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {detailBooking.status !== "cancelled" && new Date(detailBooking.ends_at).getTime() > nowMs && moveForm && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-neutral-500">Change time</span>
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    <select
                      value={moveForm.bayId}
                      onChange={(e) => setMoveForm((f) => (f ? { ...f, bayId: e.target.value } : f))}
                      className="rounded border border-white/15 bg-[#0a0a0a] px-1.5 py-1 text-xs text-neutral-200"
                      aria-label="Bay"
                    >
                      {bays.map((bay) => (
                        <option key={bay.id} value={bay.id}>{bay.name}</option>
                      ))}
                    </select>
                    <select
                      value={moveForm.slot}
                      onChange={(e) => setMoveForm((f) => (f ? { ...f, slot: Number(e.target.value) } : f))}
                      className="rounded border border-white/15 bg-[#0a0a0a] px-1.5 py-1 text-xs text-neutral-200"
                      aria-label="Start time"
                    >
                      {SLOTS.map((slot) => (
                        <option key={slot} value={slot}>{slotLabel(slot)}</option>
                      ))}
                    </select>
                    <button
                      onClick={() => moveToChosenTime(detailBooking)}
                      disabled={isPending}
                      className="rounded border border-brand/50 bg-brand/20 px-2 py-1 text-xs font-medium text-brand hover:bg-brand/30 disabled:opacity-50"
                    >
                      Move
                    </button>
                  </div>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-neutral-500">Booked for</span>
                <span className="text-white">{fullDateTime(detailBooking.starts_at)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-500">Ends</span>
                <span className="text-white">{fullDateTime(detailBooking.ends_at)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-500">Duration</span>
                <span className="text-white">
                  {detailBooking.duration_minutes} min
                  {Number(detailBooking.extension_minutes ?? 0) > 0 && (
                    <>
                      {" "}
                      {splitExtensions(detailBooking).customer > 0 && (
                        <span className="text-amber-400">
                          + {splitExtensions(detailBooking).customer} min extended by customer (${splitExtensions(detailBooking).paid.toFixed(2)})
                        </span>
                      )}
                      {splitExtensions(detailBooking).admin > 0 && (
                        <span className="text-sky-400">
                          {" "}+ {splitExtensions(detailBooking).admin} min added by you ($0)
                        </span>
                      )}
                      <span className="text-neutral-500">
                        {" "}= {detailBooking.duration_minutes + Number(detailBooking.extension_minutes)} min total
                      </span>
                    </>
                  )}
                </span>
              </div>
              {detailBooking.profiles?.phone && (
                <div className="flex justify-between">
                  <span className="text-neutral-500">Phone</span>
                  <span className="text-white">{detailBooking.profiles.phone}</span>
                </div>
              )}
              {detailBooking.profiles?.phone && (
                <div className="flex justify-end">
                  <CallCustomerButton userId={detailBooking.profiles.id} firstName={detailBooking.profiles.first_name} />
                </div>
              )}

              <div className="my-2 border-t border-white/10" />

              <div className="flex justify-between">
                <span className="text-neutral-500">Subtotal</span>
                <span className="text-white">{money(detailBooking.subtotal)}</span>
              </div>
              {!!detailBooking.membership_discount && (
                <div className="flex justify-between">
                  <span className="text-neutral-500">Membership discount</span>
                  <span className="text-red-400">-{money(detailBooking.membership_discount)}</span>
                </div>
              )}
              {!!detailBooking.coupon_discount && (
                <div className="flex justify-between">
                  <span className="text-neutral-500">Coupon discount</span>
                  <span className="text-red-400">-{money(detailBooking.coupon_discount)}</span>
                </div>
              )}
              {!!detailBooking.credit_discount && (
                <div className="flex justify-between">
                  <Link href={`/admin/bookings/${detailBooking.id}/paid-with`} className="text-neutral-500 underline decoration-dotted hover:text-brand">Hour credit ({detailBooking.credit_hours_applied}h), see sale</Link>
                  <span className="text-red-400">-{money(detailBooking.credit_discount)}</span>
                </div>
              )}
              {!!detailBooking.gift_card_applied && (
                <div className="flex justify-between">
                  <Link href={`/admin/bookings/${detailBooking.id}/paid-with`} className="text-neutral-500 underline decoration-dotted hover:text-brand">Gift card applied, see sale</Link>
                  <span className="text-red-400">-{money(detailBooking.gift_card_applied)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-neutral-500">Tax</span>
                <span className="text-white">{money(detailBooking.tax)}</span>
              </div>
              <div className="flex justify-between text-base font-semibold">
                <span className="text-white">{detailBooking.status === "cancelled" ? "Total" : "Paid"}</span>
                <span className="text-white">{money(detailBooking.total)}</span>
              </div>

              <div className="my-2 border-t border-white/10" />

              <div className="flex justify-between">
                <span className="text-neutral-500">Payment</span>
                <span className="font-mono text-xs text-neutral-400">
                  {detailBooking.stripe_payment_intent_id ?? "No charge (free/comp)"}
                </span>
              </div>
              {detailBooking.paid_at && (
                <div className="flex justify-between">
                  <span className="text-neutral-500">Paid at</span>
                  <span className="text-white">{fullDateTime(detailBooking.paid_at)}</span>
                </div>
              )}
              {(detailBooking.access_code || issuedCode) ? (
                <div className="flex justify-between">
                  <span className="text-neutral-500">Access code</span>
                  <span className="font-mono text-white">{detailBooking.access_code ?? issuedCode}</span>
                </div>
              ) : detailBooking.status === "confirmed" && new Date(detailBooking.ends_at).getTime() > nowMs && !detailBooking.parent_booking_id && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-neutral-500">Access code</span>
                  <button
                    onClick={() => {
                      if (!confirm("Create a door code for this booking now and text it to the customer?")) return
                      startTransition(async () => {
                        try {
                          setIssuedCode(await issueDoorCodeNow(detailBooking.id))
                          router.refresh()
                        } catch (err) {
                          alert(err instanceof Error ? err.message : "Could not create a door code.")
                        }
                      })
                    }}
                    disabled={isPending}
                    className="rounded border border-brand/50 bg-brand/20 px-2 py-1 text-xs font-medium text-brand hover:bg-brand/30 disabled:opacity-50"
                  >
                    Send door code now
                  </button>
                </div>
              )}
              {detailBooking.created_at && (
                <div className="flex justify-between">
                  <span className="text-neutral-500">Booked</span>
                  <span className="text-white">{getAge(detailBooking.created_at)}</span>
                </div>
              )}
              {detailBooking.status === "cancelled" && (
                <>
                  {detailBooking.cancelled_at && (
                    <div className="flex justify-between">
                      <span className="text-neutral-500">Cancelled</span>
                      <span className="text-white">{fullDateTime(detailBooking.cancelled_at)}</span>
                    </div>
                  )}
                  {detailBooking.refund_amount != null && (
                    <div className="flex justify-between">
                      <span className="text-neutral-500">Refunded</span>
                      <span className="text-white">{money(detailBooking.refund_amount)}</span>
                    </div>
                  )}
                  {detailBooking.paid_at && detailBooking.stripe_payment_intent_id &&
                    Math.round(Number(detailBooking.total) * 100) > Math.round(Number(detailBooking.refund_amount ?? 0) * 100) && (
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-neutral-500">Refund</span>
                      <RefundControl
                        key={detailBooking.id}
                        bookingId={detailBooking.id}
                        remaining={Number(detailBooking.total) - Number(detailBooking.refund_amount ?? 0)}
                        customerName={detailBooking.profiles?.first_name ?? "the customer"}
                      />
                    </div>
                  )}
                </>
              )}
              {detailBooking.notes && (
                <div>
                  <span className="text-neutral-500">Notes</span>
                  <p className="mt-1 rounded-lg bg-white/5 p-2 text-neutral-300">{detailBooking.notes}</p>
                </div>
              )}
            </div>

            {detailBooking.status !== "cancelled" && (
              <div className="mt-5 space-y-4 border-t border-white/10 pt-4">
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-white/10 bg-white/5 p-3">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-amber-400"
                    checked={Boolean(detailBooking.left_mess_at)}
                    disabled={isPending}
                    onChange={(e) => handleLeftMess(detailBooking.id, e.target.checked)}
                  />
                  <span>
                    <span className="block text-sm font-medium text-white">Left a mess</span>
                    <span className="block text-xs text-neutral-400">
                      Their next booking&apos;s confirmation and door code will ask them to leave the bay the way they found it.
                    </span>
                    {messError && <span className="mt-1 block text-xs text-red-400">{messError}</span>}
                  </span>
                </label>
                <div>
                  <div className="mb-2 flex items-baseline justify-between">
                    <span className="text-sm font-medium text-white">Extend booking</span>
                    <span className="text-xs text-neutral-500">Comped, no charge</span>
                  </div>
                  <div className="flex gap-2">
                    {[15, 30, 60].map((mins) => (
                      <button
                        key={mins}
                        disabled={isPending}
                        onClick={() => handleExtend(detailBooking.id, mins)}
                        className="flex-1 rounded-lg border border-white/10 bg-white/5 py-2 text-sm text-neutral-200 transition hover:border-brand/40 hover:bg-brand/10 hover:text-white disabled:opacity-50"
                      >
                        +{mins} min
                      </button>
                    ))}
                  </div>
                  {extendError && <p className="mt-2 text-xs text-red-400">{extendError}</p>}
                </div>

                {detailBooking.status === "confirmed" &&
                  new Date(detailBooking.starts_at).getTime() <= Date.now() &&
                  new Date(detailBooking.ends_at).getTime() > Date.now() && (
                  <div>
                    <div className="mb-2 flex items-baseline justify-between">
                      <span className="text-sm font-medium text-white">End session now</span>
                      <span className="text-xs text-neutral-500">No refund, no message</span>
                    </div>
                    <button
                      disabled={isPending}
                      onClick={() => handleEndNow(detailBooking)}
                      className="w-full rounded-lg border border-red-500/30 bg-red-500/10 py-2 text-sm text-red-200 transition hover:border-red-500/60 hover:bg-red-500/20 hover:text-white disabled:opacity-50"
                    >
                      End now
                    </button>
                    {endError && <p className="mt-2 text-xs text-red-400">{endError}</p>}
                  </div>
                )}

                <div>
                  <div className="mb-2 flex items-baseline justify-between">
                    <span className="text-sm font-medium text-white">
                      Text {detailBooking.profiles?.first_name ?? "customer"}
                    </span>
                    <span className="text-xs text-neutral-500">
                      {detailBooking.profiles?.phone ?? "No phone on file"}
                    </span>
                  </div>
                  {!detailBooking.profiles?.phone ? (
                    <p className="text-xs text-neutral-400">
                      No phone number on file, so they can&apos;t be texted.{" "}
                      {detailBooking.profiles?.email
                        ? <>Email them at <a href={`mailto:${detailBooking.profiles.email}`} className="text-brand hover:underline">{detailBooking.profiles.email}</a>.</>
                        : "No email on file either."}
                    </p>
                  ) : detailBooking.profiles.sms_opted_out_at ? (
                    <p className="text-xs text-amber-400">
                      They texted STOP on{" "}
                      {new Date(detailBooking.profiles.sms_opted_out_at).toLocaleDateString("en-US", { timeZone: "America/Indiana/Indianapolis", month: "short", day: "numeric", year: "numeric" })}
                      , so texting them is blocked. Call {detailBooking.profiles.phone}
                      {detailBooking.profiles.email
                        ? <> or email <a href={`mailto:${detailBooking.profiles.email}`} className="text-brand hover:underline">{detailBooking.profiles.email}</a></>
                        : null}
                      .
                    </p>
                  ) : (
                    <>
                      {detailBooking.profiles.sms_consent === false && (
                        <p className="mb-2 text-xs text-amber-400">
                          They didn&apos;t opt in to marketing texts. Keep this about their booking.
                        </p>
                      )}
                      <div className="mb-1 flex gap-1">
                        {(["Sir", "Ma'am"] as const).map((t) => (
                          <button
                            key={t}
                            type="button"
                            onClick={() =>
                              setSmsBody((b) => (/^Hey (Sir|Ma'am)\b/.test(b) ? b.replace(/^Hey (Sir|Ma'am)\b/, `Hey ${t}`) : smsIntro(t) + b))
                            }
                            className={`rounded-md border px-2 py-0.5 text-xs ${smsBody.startsWith(`Hey ${t} `) ? "border-brand/50 bg-brand/15 text-white" : "border-white/10 text-neutral-400 hover:text-white"}`}
                          >
                            {t}
                          </button>
                        ))}
                      </div>
                      <textarea
                        value={smsBody}
                        onChange={(e) => setSmsBody(e.target.value)}
                        rows={3}
                        placeholder="Hey Sir - this is jerrod from Tee365."
                        className="w-full rounded-lg border border-white/10 bg-black/30 p-2 text-sm text-white placeholder:text-neutral-600"
                      />
                      {smsBody.trim() && withSenderId(smsBody) !== smsBody.trim() && (
                        <p className="mt-1 text-xs text-neutral-500">
                          Will send: <span className="text-neutral-300">{withSenderId(smsBody)}</span>
                        </p>
                      )}
                      <button
                        disabled={isPending || !smsBody.trim() || smsBody.trim() === smsIntro("Sir").trim() || smsBody.trim() === smsIntro("Ma'am").trim()}
                        onClick={() => handleSendSms(detailBooking.id)}
                        className="mt-2 w-full rounded-lg border border-white/10 bg-white/5 py-2 text-sm font-medium text-neutral-200 transition hover:border-brand/40 hover:bg-brand/10 hover:text-white disabled:opacity-40"
                      >
                        Send SMS
                      </button>
                    </>
                  )}
                  {smsNote && (
                    <p className={`mt-2 text-xs ${smsNote.ok ? "text-green-400" : "text-red-400"}`}>{smsNote.text}</p>
                  )}
                </div>
              </div>
            )}

            {detailBooking.status === "confirmed" && (
              <button
                onClick={() => { handleCancel(detailBooking.id); setDetailBooking(null) }}
                className="mt-5 w-full rounded-lg border border-red-500/30 bg-red-500/10 py-2 text-sm font-medium text-red-400 hover:bg-red-500/20"
              >
                Cancel this booking
              </button>
            )}
            {detailBooking.status === "pending" && (
              <button
                onClick={() => { handleConfirm(detailBooking.id); setDetailBooking(null) }}
                className="mt-5 w-full rounded-lg border border-green-500/30 bg-green-500/10 py-2 text-sm font-medium text-green-400 hover:bg-green-500/20"
              >
                Confirm + send SMS
              </button>
            )}
          </div>
        </div>
      )}

      {isPending && (
        <div className="fixed bottom-4 right-4 rounded-lg bg-white/10 px-4 py-2 text-sm text-white">
          Updating…
        </div>
      )}
    </div>
  )
}
