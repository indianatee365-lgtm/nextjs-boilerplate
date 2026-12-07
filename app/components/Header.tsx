import Link from "next/link"
import { createClient, createServiceClient } from "@/lib/supabase/server"

export default async function Header() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  let firstName: string | null = null
  if (user) {
    const sc = await createServiceClient()
    const { data: profile } = await sc.from("profiles").select("first_name").eq("id", user.id).single()
    firstName = (profile as { first_name: string } | null)?.first_name ?? null
  }
  const initial = firstName?.[0]?.toUpperCase() ?? user?.email?.[0]?.toUpperCase() ?? "?"

  return (
    <header className="sticky top-0 z-50 border-b border-white/10 bg-[#05070c]/60 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-1 px-3 sm:px-4 py-3">
        <Link
          href="/"
          className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-2 sm:px-3 py-1.5 transition hover:bg-white/10"
        >
          <span className="text-xs sm:text-sm font-semibold sm:tracking-wide text-white">Tee365</span>
        </Link>
        <nav className="flex items-center gap-1">
          <Link href="/about" className="hidden sm:inline-flex items-center rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm font-semibold tracking-wide text-white transition hover:bg-white/10">About</Link>
          <Link href="/events" className="hidden sm:inline-flex items-center rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm font-semibold tracking-wide text-white transition hover:bg-white/10">Events</Link>
          <Link href="/league" className="hidden lg:inline-flex items-center rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm font-semibold tracking-wide text-white transition hover:bg-white/10">League</Link>
          {/* Gift Cards + Hour Packs show on phones too, so the pills shrink a
              little below sm to keep the row on one line at 360px. */}
          <Link href="/gift-cards" className="inline-flex items-center whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-2 sm:px-3 py-1.5 text-xs sm:text-sm font-semibold sm:tracking-wide text-white transition hover:bg-white/10">Gift Cards</Link>
          <Link href="/hour-packs" className="inline-flex items-center whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-2 sm:px-3 py-1.5 text-xs sm:text-sm font-semibold sm:tracking-wide text-white transition hover:bg-white/10">Hour Packs</Link>
          {/* The one highlighted item in the nav, so it should be the thing we
              most want a visitor to do. That was "Join" while memberships were
              the only thing on sale pre-opening; now that the bays are bookable
              it's "Book". Membership is still reachable from the footer, the
              homepage card, and /join itself. */}
          <Link href="/book" className="inline-flex items-center rounded-lg border border-white/10 px-2 sm:px-3 py-1.5 text-xs sm:text-sm font-semibold sm:tracking-wide text-black transition hover:brightness-95" style={{ backgroundColor: "var(--brand)" }}>Book</Link>
          {user ? (
            <Link
              href="/account"
              className="sm:ml-1 inline-flex shrink-0 items-center gap-2 rounded-full border border-white/10 bg-white/5 pl-1 pr-1 sm:pr-3 py-1 transition hover:bg-white/10"
              aria-label={firstName ? `Account (${firstName})` : "Account"}
            >
              <span
                className="flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold text-black"
                style={{ backgroundColor: "var(--brand)" }}
              >{initial}</span>
              {firstName && <span className="hidden sm:inline text-sm font-medium text-white">{firstName}</span>}
            </Link>
          ) : (
            <Link href="/login" className="sm:ml-1 inline-flex items-center whitespace-nowrap rounded-lg border border-white/10 bg-white/5 px-2 sm:px-3 py-1.5 text-xs sm:text-sm font-semibold tracking-wide text-white transition hover:bg-white/10">Sign in</Link>
          )}
        </nav>
      </div>
    </header>
  )
}
