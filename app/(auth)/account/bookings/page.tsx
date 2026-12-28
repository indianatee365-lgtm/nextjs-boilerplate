import { createClient, createServiceClient } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import Link from "next/link"
import { mergeGroupedBookings } from "@/lib/bookings/group-display"
import { CancelBookingButton } from "./CancelBookingButton"
import { GaPurchase } from "@/app/components/GaPurchase"
import { recordSale } from "@/lib/attribution"

export const metadata = { title: "My Bookings | Tee365" }

export default async function BookingsPage({
  searchParams,
}: {
  searchParams: Promise<{ confirmed?: string; rescheduled?: string; reschedule_error?: string }>
}) {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const { confirmed, rescheduled, reschedule_error } = await searchParams

  const { data: bookings } = await serviceClient
    .from("bookings")
    .select("id, starts_at, ends_at, duration_minutes, status, total, access_code, parent_booking_id, created_at, bays(name)")
    .eq("user_id", user.id)
    .order("starts_at", { ascending: false })
    .limit(50)

  const now = new Date()
  // A two-bay booking shows as one card. See lib/bookings/group-display.ts.
  const merged = mergeGroupedBookings(bookings ?? [])
  const upcoming = merged.filter((b) => new Date(b.starts_at) >= now && b.status !== "cancelled")
  const past = merged.filter((b) => new Date(b.starts_at) < now || b.status === "cancelled")

  // Google Ads conversion (see app/components/GaPurchase.tsx). Every booking
  // path lands here with ?confirmed=<id>: card, pack hours, gift card. Only
  // this customer's own booking, not cancelled, made in the last 6 hours (so
  // an old bookmarked link never counts). A two-bay booking is one sale: the
  // parent row plus its child rows. Value = total, which for a new booking is
  // what the card was charged ($0 when hours or a gift card covered it).
  const justBooked = confirmed
    ? (bookings ?? []).filter((b) => b.id === confirmed || b.parent_booking_id === confirmed)
    : []
  const purchase =
    justBooked.some((b) => b.id === confirmed) &&
    justBooked.every((b) => b.status !== "cancelled") &&
    now.getTime() - new Date(justBooked.find((b) => b.id === confirmed)!.created_at).getTime() < 6 * 60 * 60 * 1000
      ? {
          id: confirmed!,
          value: justBooked.reduce((sum, b) => sum + (Number(b.total) || 0), 0),
          hours: (justBooked.find((b) => b.id === confirmed)!.duration_minutes ?? 0) / 60,
        }
      : null
  // Which ad (if any) led to it, for /admin/ad-returns. Never throws.
  if (purchase) await recordSale({ kind: "booking", ref: purchase.id, userId: user.id })

  function BookingCard({ b, isUpcoming }: { b: (typeof merged)[number]; isUpcoming: boolean }) {
    const start = new Date(b.starts_at)
    const end = new Date(b.ends_at)
    const isCancelled = b.status === "cancelled"

    return (
      <div className={`rounded-xl border bg-white/5 px-4 py-4 ${isCancelled ? "border-white/5 opacity-50" : "border-white/10"}`}>
        <div className="flex items-start justify-between">
          <div>
            <p className="font-medium text-white">{b.bayNames.join(" and ")}</p>
            <p className="mt-0.5 text-sm text-neutral-400">
              {start.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "America/Indiana/Indianapolis" })}
              {" · "}
              {start.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}
              {" – "}
              {end.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}
            </p>
          </div>
          <div className="text-right">
            <p className="text-sm font-semibold text-white">${b.groupTotal.toFixed(2)}</p>
            <p className={`mt-0.5 text-xs capitalize ${
              b.status === "confirmed" ? "text-green-400" :
              b.status === "pending" ? "text-yellow-400" :
              "text-neutral-500"
            }`}>{b.status}</p>
          </div>
        </div>
        {b.access_code && !isCancelled && (
          <div className="mt-3 rounded-lg bg-black/30 px-3 py-2">
            <p className="text-xs text-neutral-500">Access code</p>
            <p className="mt-0.5 text-xl font-bold tracking-widest text-brand">{b.access_code}</p>
          </div>
        )}
        {isUpcoming && !isCancelled && (
          <div className="mt-3 flex items-center justify-between">
            <Link href={`/account/bookings/${b.id}/reschedule`} className="text-xs text-neutral-500 hover:text-white underline transition-colors">
              {b.isGroup ? "Reschedule both bays" : "Reschedule"}
            </Link>
            <CancelBookingButton bookingId={b.id} startsAt={b.starts_at} total={b.groupTotal} bays={b.isGroup ? b.groupBays : undefined} />
          </div>
        )}
      </div>
    )
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <div className="flex items-center gap-3 mb-8">
        <Link href="/account" className="text-sm text-neutral-400 hover:text-white">← Account</Link>
        <h1 className="text-2xl font-semibold text-white">My Bookings</h1>
      </div>

      {purchase && (
        <GaPurchase
          transactionId={purchase.id}
          value={purchase.value}
          itemName={`Bay booking ${purchase.hours} hr`}
          itemCategory="booking"
        />
      )}

      {confirmed && (
        <div className="mb-6 rounded-xl border border-green-500/30 bg-green-500/10 px-4 py-4">
          <p className="font-semibold text-green-400">Booking confirmed!</p>
          <p className="mt-0.5 text-sm text-neutral-300">
            Your access code will appear below once payment clears. Check your phone for an SMS confirmation.
          </p>
        </div>
      )}

      {rescheduled && (
        <div className="mb-6 rounded-xl border border-green-500/30 bg-green-500/10 px-4 py-4">
          <p className="font-semibold text-green-400">Booking rescheduled!</p>
          <p className="mt-0.5 text-sm text-neutral-300">
            Your booking has been moved. A confirmation has been sent to your phone and email.
          </p>
        </div>
      )}

      {reschedule_error && (
        <div className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-4">
          <p className="font-semibold text-red-400">Reschedule incomplete</p>
          <p className="mt-0.5 text-sm text-neutral-300">
            Something went wrong finalizing your reschedule. Please contact us at{" "}
            <a href="mailto:info@tee365.org" className="underline hover:text-white">info@tee365.org</a>.
          </p>
        </div>
      )}

      {upcoming.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 text-lg font-semibold text-white">Upcoming</h2>
          <div className="space-y-3">
            {upcoming.map((b) => <BookingCard key={b.id} b={b} isUpcoming={true} />)}
          </div>
        </section>
      )}

      {past.length > 0 && (
        <section>
          <h2 className="mb-3 text-lg font-semibold text-white">Past</h2>
          <div className="space-y-3">
            {past.map((b) => <BookingCard key={b.id} b={b} isUpcoming={false} />)}
          </div>
        </section>
      )}

      {!bookings?.length && (
        <p className="text-sm text-neutral-500">No bookings yet. <Link href="/book" className="text-brand hover:underline">Book a bay →</Link></p>
      )}
    </main>
  )
}
