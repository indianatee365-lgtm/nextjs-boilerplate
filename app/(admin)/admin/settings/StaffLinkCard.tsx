"use client"

import { useState, useTransition } from "react"
import { createStaffScheduleLink, revokeStaffScheduleLinks } from "./staff-link-actions"

export default function StaffLinkCard({ hasActiveLink }: { hasActiveLink: boolean }) {
  const [url, setUrl] = useState<string | null>(null)
  const [active, setActive] = useState(hasActiveLink)
  const [note, setNote] = useState("")
  const [isPending, startTransition] = useTransition()

  function create() {
    setNote("")
    startTransition(async () => {
      try {
        const r = await createStaffScheduleLink()
        setUrl(r.url)
        setActive(true)
      } catch (e) {
        setNote(e instanceof Error ? e.message : "Could not create the link")
      }
    })
  }

  function revoke() {
    setNote("")
    startTransition(async () => {
      await revokeStaffScheduleLinks()
      setUrl(null)
      setActive(false)
      setNote("Link turned off. The old link no longer works.")
    })
  }

  return (
    <div className="rounded-xl border border-white/10 bg-white/5 p-4">
      <div className="text-sm font-medium text-white">Cleaning schedule link</div>
      <p className="mt-1 text-xs text-neutral-400">
        A read-only bay calendar for cleaning staff: month view, tap a day to see when each bay is booked and the best
        times to clean. No names, prices, or controls. Anyone with the link can view it, so making a new link turns off
        the old one.
      </p>
      {url && (
        <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
          <div className="text-xs text-emerald-300">Copy this now. It is only shown once.</div>
          <div className="mt-1 break-all font-mono text-xs text-white">{url}</div>
          <button
            type="button"
            onClick={() => navigator.clipboard?.writeText(url).then(() => setNote("Copied"))}
            className="mt-2 rounded-lg border border-white/20 px-3 py-1.5 text-xs text-white"
          >
            Copy link
          </button>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <button type="button" disabled={isPending} onClick={create} className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-black disabled:opacity-50">
          {active ? "Make a new link" : "Make a link"}
        </button>
        {active && (
          <button type="button" disabled={isPending} onClick={revoke} className="rounded-lg border border-white/20 px-3 py-1.5 text-xs text-white disabled:opacity-50">
            Turn off link
          </button>
        )}
      </div>
      {!url && active && <p className="mt-2 text-xs text-neutral-500">A link is active.</p>}
      {note && <p className="mt-2 text-xs text-neutral-300">{note}</p>}
    </div>
  )
}
