import { createServiceClient } from "@/lib/supabase/server"
import { FOUNDERS_CLUB_DEADLINE, BIRDIE_EAGLE_LAUNCH } from "@/lib/bookings/launch-gate"
import { CountdownClock } from "@/app/components/ui/CountdownClock"
import { LEAGUE_SLUG, signupClosesAt, signupWindow, type League } from "@/lib/league"
import { getLiveCampaigns } from "@/lib/campaigns/server"

function Bar({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      className="flex items-center justify-center gap-2 w-full text-center text-xs sm:text-sm font-semibold text-black hover:brightness-95 transition py-2 px-4"
      style={{ backgroundColor: "var(--brand)" }}
    >
      {children}
    </a>
  )
}

export default async function AnnouncementBar() {
  // A live campaign (Admin > Campaigns) with a banner line takes the bar,
  // sales before notices. It drops off on its own end date.
  const live = (await getLiveCampaigns()).filter((c) => c.banner_text)
  const top = live.find((c) => c.kind === "sale") ?? live.find((c) => c.kind === "notice") ?? live[0]
  if (top) {
    const lastDay = new Date(new Date(top.ends_at).getTime() - 60000)
      .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Indiana/Indianapolis" })
    return (
      <Bar href={top.link_path || "/book"}>
        <span className="font-semibold">{top.banner_text}</span>
        {top.kind === "sale" && <span className="hidden sm:inline">· Ends {lastDay}</span>}
        <span aria-hidden="true">→</span>
      </Bar>
    )
  }

  const supabase = await createServiceClient()

  // Thursday Night League gets the bar from the founders window on (2026-12-09;
  // was public window only, 2026-10-19). Before public opens it says who can
  // sign up now and when everyone else can.
  // League tables are newer than lib/supabase/types.ts, so this query is untyped.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: leagueRow } = await (supabase as any).from("leagues").select("*").eq("slug", LEAGUE_SLUG).maybeSingle()
  const league = leagueRow as League | null
  const leagueCloses = league ? signupClosesAt(league) : null
  const leagueWindow = league ? signupWindow(league) : null
  if (league?.active && (leagueWindow === "founders" || leagueWindow === "members") && league.public_opens_at) {
    const starts = new Date(`${league.starts_on}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    const everyone = new Date(league.public_opens_at).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Indiana/Indianapolis" })
    const who = leagueWindow === "founders" ? "Founders" : "Members"
    return (
      <Bar href="/league">
        <span>Thursday Night League starts {starts} · {who} sign up now, everyone {everyone}</span>
        <span aria-hidden="true">→</span>
      </Bar>
    )
  }
  if (league?.active && leagueWindow === "public") {
    const starts = new Date(`${league.starts_on}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    return (
      <Bar href="/league">
        <span>Thursday Night League starts {starts} · ${Number(league.price_per_session ?? 0)} a night</span>
        {leagueCloses && (
          <>
            <span className="hidden sm:inline">· Signup closes in</span>
            <CountdownClock deadline={leagueCloses.toISOString()} className="hidden sm:inline tabular-nums" />
          </>
        )}
        <span aria-hidden="true">→</span>
      </Bar>
    )
  }

  const { data: founderPlan } = await supabase
    .from("membership_plans")
    .select("id")
    .eq("slug", "founder")
    .single()

  const { count: founderCount } = await supabase
    .from("memberships")
    .select("id", { count: "exact", head: true })
    .eq("plan_id", (founderPlan as { id: string } | null)?.id ?? "")
    .in("status", ["active", "past_due"])

  const sold = founderCount ?? 0
  const foundersOpen = new Date() <= FOUNDERS_CLUB_DEADLINE && sold < 100

  if (foundersOpen) {
    const remaining = 100 - sold
    const prefix = sold >= 80
      ? `Only ${remaining} of 100 Founder's Club spots left`
      : `Founder's Club: Lock in lifetime pricing`

    return (
      <Bar href="/founders">
        <span>{prefix} · Closes in</span>
        <CountdownClock deadline={FOUNDERS_CLUB_DEADLINE.toISOString()} className="tabular-nums" />
        <span aria-hidden="true">→</span>
      </Bar>
    )
  }

  if (new Date() < BIRDIE_EAGLE_LAUNCH) {
    return (
      <Bar href="/join">
        <span>Birdie &amp; Eagle memberships open in</span>
        <CountdownClock deadline={BIRDIE_EAGLE_LAUNCH.toISOString()} className="tabular-nums" />
        <span aria-hidden="true">→</span>
      </Bar>
    )
  }

  // Founder's Club deadline passed and Birdie/Eagle already launched - this
  // used to fall through to `return null` (no banner at all), leaving the
  // site with no live call-to-action once Founder's Club closed even though
  // Birdie/Eagle were actually on sale. Found 2026-08-24, days before the
  // real public opening (8/30) - there was no path driving visitors to
  // /join at all.
  return (
    <Bar href="/join">
      <span>Birdie &amp; Eagle memberships are available now</span>
      <span aria-hidden="true">→</span>
    </Bar>
  )
}
