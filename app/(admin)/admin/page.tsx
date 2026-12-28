import { createClient, createServiceClient } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import Link from "next/link"
import { Calendar, Users, Clock, Tag, Gift, UserCircle, XCircle, TrendingUp, Phone, MessageSquare, AlertTriangle, Settings, Ticket, Activity, Percent, ClipboardList, CalendarDays, PartyPopper } from "lucide-react"
import { computeRevenue } from "@/lib/admin/revenue"
import { computeOperationsStats } from "@/lib/admin/operations"
import { filterRealCancellations, filterAbandonedCheckouts } from "@/lib/admin/cancellations"

export const metadata = { title: "Admin | Tee365" }
export const dynamic = "force-dynamic"

export default async function AdminPage() {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const { data: profile } = await serviceClient.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/account")

  // Eastern-time "today" window
  const nowET = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Indiana/Indianapolis" }))
  const today = new Date(nowET); today.setHours(0, 0, 0, 0)
  const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1)
  const etOffset = new Date().getTime() - nowET.getTime()
  const todayUTC = new Date(today.getTime() + etOffset)
  const tomorrowUTC = new Date(tomorrow.getTime() + etOffset)
  const nowMs = new Date().getTime()
  const twentyFourHoursAgo = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString()
  const thirtyDaysAgo = new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString()

  const [
    { count: todayCount },
    { count: pendingCount },
    { count: founderCount },
    { count: allMembersCount },
    { count: failureCount24h },
    { count: commsCount24h },
    { count: cancellations30d },
    { count: abandoned30d },
    { data: giftCardBalances },
    { data: packCredits },
    { data: recentBookings },
    { count: activeCouponCount },
    { count: userCount },
    revenue,
    operations,
  ] = await Promise.all([
    serviceClient.from("bookings").select("id", { count: "exact", head: true })
      .gte("starts_at", todayUTC.toISOString()).lt("starts_at", tomorrowUTC.toISOString()).in("status", ["confirmed"]),
    serviceClient.from("bookings").select("id", { count: "exact", head: true }).eq("status", "pending"),
    serviceClient.from("memberships").select("id", { count: "exact", head: true })
      .eq("plan_type", "founder").in("status", ["active", "past_due"]),
    serviceClient.from("memberships").select("id", { count: "exact", head: true })
      .in("status", ["active", "past_due"]),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (serviceClient as any).from("admin_logs").select("id", { count: "exact", head: true })
      .gte("created_at", twentyFourHoursAgo).ilike("event", "%FAILED%"),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (serviceClient as any).from("admin_logs").select("id", { count: "exact", head: true })
      .gte("created_at", twentyFourHoursAgo).in("event", ["sms-sent", "email-sent", "notify-owner-sent"]),
    // Both halves of what used to be one misleading number. See
    // lib/admin/cancellations.ts for why a never-paid booking is not one.
    filterRealCancellations(
      serviceClient.from("bookings").select("id", { count: "exact", head: true }),
      thirtyDaysAgo),
    filterAbandonedCheckouts(
      serviceClient.from("bookings").select("id", { count: "exact", head: true }),
      thirtyDaysAgo),
    serviceClient.from("gift_cards").select("balance, active"),
    serviceClient.from("hour_credits").select("hours_remaining, expires_at")
      .eq("active", true).gt("hours_remaining", 0).not("stripe_payment_id", "is", null),
    serviceClient.from("bookings")
      .select("id, starts_at, ends_at, status, total, bays(name), profiles!user_id(first_name, last_name)")
      .in("status", ["confirmed", "pending"]).gte("starts_at", todayUTC.toISOString())
      .order("starts_at").limit(10),
    serviceClient.from("coupons")
      .select("id", { count: "exact", head: true })
      .eq("active", true),
    serviceClient.from("profiles").select("id", { count: "exact", head: true }),
    computeRevenue(serviceClient),
    computeOperationsStats(serviceClient),
  ])

  const liability = ((giftCardBalances ?? []) as Array<{ balance: number; active: boolean }>)
    .filter(g => g.active)
    .reduce((sum, g) => sum + Number(g.balance), 0)
  const fmtMoney = (n: number) => `$${n.toFixed(2)}`
  // Bought hour-pack hours not yet played, like gift card liability.
  const packHoursOwed = ((packCredits ?? []) as Array<{ hours_remaining: number; expires_at: string | null }>)
    .filter((c) => !c.expires_at || new Date(c.expires_at).getTime() > nowMs)
    .reduce((sum, c) => sum + Number(c.hours_remaining), 0)
  // Eastern calendar dates (YYYY-MM-DD) for links into Manage Bookings' day view.
  const etDateKey = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Indiana/Indianapolis" })

  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      <h1 className="text-2xl font-semibold text-white">Admin Dashboard</h1>

      {/* The two pages actually worked from, first and biggest. Everything
          below this is a number you read; these two are things you do, so they
          sit above the stats rather than buried in the tile grid. */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <Link
          href="/admin/bookings"
          className="flex items-center gap-4 rounded-2xl border border-white/10 bg-white/5 p-6 transition hover:border-brand/40 hover:bg-brand/10"
        >
          <Calendar size={28} className="shrink-0 text-brand" />
          <span>
            <span className="block text-lg font-semibold text-white">Manage Bookings</span>
            <span className="block text-xs text-neutral-400">Day and month calendar, move, cancel, extend</span>
          </span>
        </Link>
        <Link
          href="/admin/bays"
          className="flex items-center gap-4 rounded-2xl border border-white/10 bg-white/5 p-6 transition hover:border-brand/40 hover:bg-brand/10"
        >
          <Clock size={28} className="shrink-0 text-brand" />
          <span>
            <span className="block text-lg font-semibold text-white">Bay Control</span>
            <span className="block text-xs text-neutral-400">Live status, maintenance, block bays</span>
          </span>
        </Link>
      </div>

      {/* Operational stats */}
      <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard
          icon={<Calendar size={18} />}
          label="Bookings today"
          value={String(todayCount ?? 0)}
          href={`/admin/bookings?view=day&date=${etDateKey(new Date())}`}
        />
        <StatCard
          icon={<MessageSquare size={18} />}
          label="Communications (24h)"
          value={String(commsCount24h ?? 0)}
          href="/admin/logs?filter=communications"
        />
        <StatCard icon={<UserCircle size={18} />} label="Users" value={String(userCount ?? 0)} href="/admin/users" />
        <StatCard icon={<Users size={18} />} label="All members" value={String(allMembersCount ?? 0)} href="/admin/members" />
        <StatCard icon={<Tag size={18} />} label="Active coupons" value={String(activeCouponCount ?? 0)} href="/admin/coupons" />
      </div>

      {/* Sales card: full width, clickable */}
      <Link
        href="/admin/sales"
        className="mt-4 block rounded-2xl border border-white/10 bg-white/5 p-6 transition hover:bg-white/10 hover:border-brand/30"
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2 text-neutral-300">
            <TrendingUp size={18} />
            <span className="text-sm font-semibold uppercase tracking-widest">Sales</span>
          </div>
          <span className="text-xs text-neutral-500 hover:text-brand">Details →</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <SalesCell label="Today" value={fmtMoney(revenue.total.today)} />
          <SalesCell label="Last 7 days" value={fmtMoney(revenue.total.week)} />
          <SalesCell label="Month to date" value={fmtMoney(revenue.total.mtd)} />
          <SalesCell label="Year to date" value={fmtMoney(revenue.total.ytd)} />
        </div>
      </Link>

      {/* Operations card: full width, same size/style as Sales. Not wrapped in
          a single Link like Sales is, because each number here has its own
          answer to "which ones?" and they are different pages. */}
      <div className="mt-4 rounded-2xl border border-white/10 bg-white/5 p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2 text-neutral-300">
            <Activity size={18} />
            <span className="text-sm font-semibold uppercase tracking-widest">Operations</span>
          </div>
          <span className="text-xs text-neutral-600">Every number opens what is behind it</span>
        </div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          <SalesCell
            label="Bookings this week"
            value={String(operations.bookingsWeek)}
            href="/admin/sales/bookings?period=week"
            hint="List them"
          />
          <SalesCell
            label="Bookings this month"
            value={String(operations.bookingsMonth)}
            href="/admin/sales/bookings?period=mtd"
            hint="List them"
          />
          <SalesCell
            label="Avg $ / paid booking"
            value={fmtMoney(operations.avgDollarPerBooking)}
            href="/admin/sales/bookings?period=mtd"
            hint="See the maths"
          />
          <SalesCell
            label="Utilization (week to date)"
            value={`${operations.utilizationWeek.toFixed(1)}%`}
            href="/admin/bookings?view=month"
            hint="Open calendar"
          />
          <SalesCell
            label="Utilization (month to date)"
            value={`${operations.utilizationMonth.toFixed(1)}%`}
            href="/admin/bookings?view=month"
            hint="Open calendar"
          />
          {/* Against the whole month's capacity rather than the time elapsed
              so far, and counting time already booked for later this month -
              this one answers "how full is this month", so it climbs as
              bookings land instead of only as days pass. */}
          <SalesCell
            label="Utilization (month total)"
            value={`${operations.utilizationMonthTotal.toFixed(1)}%`}
            href="/admin/bookings?view=month"
            hint={`of ${(96 * operations.daysInMonth).toLocaleString()} hrs`}
          />
        </div>
      </div>

      {/* Nav */}
      <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {[
          { href: "/admin/bookings?status=pending", icon: <Clock size={16} />, label: `Pending Payment (${pendingCount ?? 0})` },
          {
            href: "/admin/cancellations",
            icon: <XCircle size={16} />,
            label: abandoned30d
              ? `Cancellations 30d (${cancellations30d ?? 0}, +${abandoned30d} abandoned)`
              : `Cancellations 30d (${cancellations30d ?? 0})`,
          },
          { href: "/admin/funnel", icon: <TrendingUp size={16} />, label: "Booking Funnel" },
          { href: "/admin/ad-returns", icon: <TrendingUp size={16} />, label: "Ad Returns" },
          { href: "/admin/members", icon: <Users size={16} />, label: "Members" },
          { href: "/admin/members?plan=founder", icon: <Users size={16} />, label: `Founders (${founderCount ?? 0})` },
          { href: "/admin/coupons", icon: <Tag size={16} />, label: "Coupons" },
          { href: "/admin/discounts", icon: <Percent size={16} />, label: "Discounts" },
          { href: "/admin/gift-cards", icon: <Gift size={16} />, label: `Gift Cards (${fmtMoney(liability)} liability)` },
          { href: "/admin/membership-giveaways", icon: <Ticket size={16} />, label: "Membership Giveaways" },
          { href: "/admin/hour-credits", icon: <Clock size={16} />, label: packHoursOwed > 0 ? `Hour Credits (${packHoursOwed} pack hrs owed)` : "Hour Credits" },
          { href: "/admin/events", icon: <CalendarDays size={16} />, label: "Events" },
          { href: "/admin/tickets", icon: <PartyPopper size={16} />, label: "Parties" },
          { href: "/admin/incidents", icon: <ClipboardList size={16} />, label: "Incidents" },
          { href: "/admin/phone", icon: <Phone size={16} />, label: "Phone Agent" },
          {
            href: (failureCount24h ?? 0) > 0 ? "/admin/logs?filter=failures" : "/admin/logs?filter=all",
            icon: <AlertTriangle size={16} />,
            label: (failureCount24h ?? 0) > 0 ? `Failures (24h) - ${failureCount24h} CHECK` : "System health (24h)",
            alert: (failureCount24h ?? 0) > 0,
          },
          { href: "/admin/settings", icon: <Settings size={16} />, label: "Settings" },
        ].map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-sm transition ${
              item.alert
                ? "border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20"
                : "border-white/10 bg-white/5 text-neutral-300 hover:border-brand/40 hover:bg-brand/10 hover:text-white"
            }`}
          >
            {item.icon}
            {item.label}
          </Link>
        ))}
      </div>

      {/* Upcoming bookings - despite the query being date-sorted from today
          forward with no upper bound, NOT scoped to just today (e.g. a
          Founders Day booking for 8/29 shows up here right alongside
          today's bookings) - a real "Date" column below is the fix, not a
          rename alone, since a bare time like "7:30 PM" reads as today's
          time no matter what day it's actually for. */}
      <div className="mt-8">
        <h2 className="mb-3 text-lg font-semibold text-white">Upcoming bookings</h2>
        {recentBookings && recentBookings.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-white/10">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/10 text-left text-xs text-neutral-500">
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Bay</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Total</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {recentBookings.map((b) => {
                  const p = b.profiles as { first_name: string; last_name: string } | null
                  const bay = b.bays as { name: string } | null
                  const startDate = new Date(b.starts_at)
                  const startDayET = startDate.toLocaleDateString("en-US", { timeZone: "America/Indiana/Indianapolis" })
                  const todayDayET = new Date().toLocaleDateString("en-US", { timeZone: "America/Indiana/Indianapolis" })
                  const dateLabel = startDayET === todayDayET
                    ? "Today"
                    : startDate.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Indiana/Indianapolis" })
                  // Every cell links to the booking's detail panel in Manage
                  // Bookings (its day view, with the panel open).
                  const detailHref = `/admin/bookings?view=day&date=${etDateKey(startDate)}&booking=${b.id}`
                  const cell = "block px-4 py-3"
                  return (
                    <tr key={b.id} className="border-b border-white/5 text-neutral-300 transition hover:bg-white/[0.04]">
                      <td><Link href={detailHref} className={cell}>{p ? `${p.first_name} ${p.last_name}` : "N/A"}</Link></td>
                      <td><Link href={detailHref} className={cell}>{bay?.name}</Link></td>
                      <td>
                        <Link href={detailHref} className={cell}>
                          <span className={dateLabel === "Today" ? "text-white font-medium" : ""}>{dateLabel}</span>
                        </Link>
                      </td>
                      <td>
                        <Link href={detailHref} className={cell}>
                          {startDate.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}
                          {" – "}
                          {new Date(b.ends_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}
                        </Link>
                      </td>
                      <td><Link href={detailHref} className={cell}>${Number(b.total).toFixed(2)}</Link></td>
                      <td>
                        <Link href={detailHref} className={cell}>
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                            b.status === "confirmed" ? "bg-green-500/20 text-green-400" : "bg-yellow-500/20 text-yellow-400"
                          }`}>
                            {b.status}
                          </span>
                        </Link>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-neutral-500">No upcoming bookings.</p>
        )}
      </div>

          </main>
  )
}

function StatCard({ icon, label, value, href, sublabel }: {
  icon: React.ReactNode; label: string; value: string; href?: string; sublabel?: string
}) {
  const inner = (
    <div className={["rounded-xl border border-white/10 bg-white/5 px-4 py-4", href ? "transition hover:border-brand/40 hover:bg-brand/10" : ""].join(" ")}>
      <div className="flex items-center gap-2 text-neutral-400">{icon}<span className="text-xs">{label}</span></div>
      <p className="mt-2 text-2xl font-semibold text-white">{value}</p>
      {sublabel && <p className="mt-0.5 text-[11px] text-neutral-600">{sublabel}</p>}
    </div>
  )
  if (href) return <Link href={href}>{inner}</Link>
  return inner
}

// A stat with an optional destination. The Operations card used to be five
// dead numbers in a plain div while Sales right above it was a full link, so
// there was no way to ask "which bookings?" of any of them. A linked cell
// looks interactive (hover, arrow) rather than hoping someone tries clicking.
function SalesCell({ label, value, href, hint }: {
  label: string
  value: string
  href?: string
  hint?: string
}) {
  const body = (
    <>
      <p className="text-xs uppercase tracking-widest text-neutral-500 group-hover:text-neutral-400">
        {label}
      </p>
      <p className="mt-1 text-2xl font-bold text-white">{value}</p>
      {href && (
        <p className="mt-0.5 text-[11px] text-neutral-600 group-hover:text-brand">
          {hint ?? "View"} &rarr;
        </p>
      )}
    </>
  )
  if (!href) return <div>{body}</div>
  return (
    <Link
      href={href}
      className="group -m-2 block rounded-lg p-2 transition hover:bg-white/5"
    >
      {body}
    </Link>
  )
}

