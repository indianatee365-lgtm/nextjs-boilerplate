import type { Metadata } from "next"
import EventRequestForm from "@/components/events/EventRequestForm"

// The link Jerrod texts a customer planning an event (2026-12-04).
export const metadata: Metadata = {
  title: "Plan your event | Tee365",
  description: "Tell us about your event at Tee365 and we'll get back to you with a price and next steps.",
  alternates: { canonical: "https://tee365.org/events/request" },
}

export default function EventRequestPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-6 py-12">
      <header>
        <p className="text-xs font-semibold uppercase tracking-wider text-[#00A651]">Private events</p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-white">Plan your event</h1>
        <p className="mt-3 text-sm leading-relaxed text-neutral-300">
          A few quick questions so we can put together a price for you. Takes about a minute.
        </p>
      </header>
      <div className="rounded-2xl border border-white/10 bg-white/5 p-6">
        <EventRequestForm />
      </div>
      <p className="text-xs text-neutral-500">
        Rather talk? Call (574) 444-9365 or email <a href="mailto:info@tee365.org" className="underline">info@tee365.org</a>.
      </p>
    </main>
  )
}
