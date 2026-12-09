import Link from "next/link"
import { easternDateKey } from "@/lib/time/eastern"

// Home page events band (Jerrod, 2026-12-04: "a section on the main page for
// events, not just the footer"). Holiday-season copy (Jerrod 2026-12-09: holiday
// party, not Christmas only; most December requests aren't Christmas) runs Nov 15 to Dec 25 (Eastern) and switches back to the year-round version by
// itself; the home page revalidates every 5 minutes. Both point at the event
// request form (/events/request). Facts only from /events and the event
// checklist rules: bring your own food, no alcohol, tables on request, loaner
// clubs shared, no prices here.

type Copy = { eyebrow: string; title: string; body: string; cta: string; festive: boolean }

function copyFor(dateKey: string): Copy {
  const md = dateKey.slice(5)
  if (md >= "11-15" && md <= "12-25") {
    // Plain look, no red or snowflake (Jerrod 2026-12-09: not Christmas only).
    return {
      festive: false,
      eyebrow: "Holiday parties and private events",
      title: "Bring your party to Tee365",
      body: "Holiday party, birthday, team outing, or just a reason to get everyone together. Book one bay or all four, bring your own food, and play any course in the world. Golfers and first-timers alike.",
      cta: "Plan your party",
    }
  }
  return {
    festive: false,
    eyebrow: "Private events",
    title: "Bring your group to Tee365",
    body: "Birthdays, team outings, bachelor and bachelorette parties, or just a reason to get everyone together. Book one bay or all four, bring your own food, and play any course in the world. No golf experience needed.",
    cta: "Plan your event",
  }
}

const FACTS = [
  { label: "Bays", value: "1 to 4, private to your group" },
  { label: "When", value: "Any day, any hour" },
  { label: "Food", value: "Bring your own, tables on request" },
  { label: "Clubs", value: "Loaner sets on hand" },
]

export default function EventsBand() {
  const c = copyFor(easternDateKey(new Date()))
  const accent = c.festive ? "#f87171" : "var(--brand)"

  return (
    <section
      className={`relative overflow-hidden rounded-2xl border p-6 md:p-10 ${c.festive
        ? "border-red-400/30 bg-gradient-to-br from-red-500/15 via-black/40 to-brand/15"
        : "border-white/10 bg-white/5"}`}
    >
      {c.festive && (
        <div aria-hidden="true" className="pointer-events-none absolute -right-6 -top-8 select-none text-[140px] leading-none opacity-10 md:text-[200px]">
          &#10052;
        </div>
      )}
      <p className="text-sm font-extrabold uppercase tracking-[0.2em]" style={{ color: accent }}>{c.eyebrow}</p>
      <h2 className="mt-2 text-3xl font-bold text-white md:text-4xl">{c.title}</h2>
      <p className="mt-3 max-w-2xl text-neutral-300">{c.body}</p>

      <dl className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        {FACTS.map((f) => (
          <div key={f.label} className="rounded-xl border border-white/10 bg-black/30 p-4">
            <dt className="text-xs uppercase tracking-wider text-neutral-400">{f.label}</dt>
            <dd className="mt-1 text-sm font-semibold text-white">{f.value}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Link href="/events/request" className="btn-primary px-5 py-2.5">{c.cta}</Link>
        <Link href="/events" className="btn-secondary px-5 py-2.5">More about events</Link>
      </div>
      <p className="mt-3 text-xs text-neutral-500">A few quick questions, then we get back to you with a price.</p>
    </section>
  )
}
