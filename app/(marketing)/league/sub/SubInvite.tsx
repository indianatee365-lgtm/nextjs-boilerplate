"use client"

import { useState } from "react"

/**
 * Gets (or makes) the sub link for one player in one match and shows it:
 * a QR code to scan at the bay, Copy, and Text it. Used on the score card
 * ("Sub played") and on /league/sub (sending a sub ahead of time).
 */
export default function SubInvite({ matchId, forUserId, forFirst, dateLabel, compact = false }: {
  matchId: string; forUserId: string; forFirst: string; dateLabel: string; compact?: boolean
}) {
  const [link, setLink] = useState<{ url: string; qr: string; token: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)
  const [cancelled, setCancelled] = useState(false)

  async function call(payload: Record<string, unknown>) {
    const res = await fetch("/api/leagues/sub", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? "Something went wrong. Please try again.")
    return data
  }
  async function get() {
    if (busy) return
    setBusy(true); setError("")
    try {
      const d = await call({ action: "invite", matchId, forUserId })
      setLink({ url: d.url, qr: d.qr, token: d.token }); setCancelled(false)
    } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  async function cancel() {
    if (!link || busy) return
    setBusy(true); setError("")
    try { await call({ action: "cancel", token: link.token }); setLink(null); setCancelled(true) } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }
  async function copy() {
    if (!link) return
    try { await navigator.clipboard.writeText(`https://${link.url}`); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* the link is on screen to copy by hand */ }
  }
  const smsBody = link ? encodeURIComponent(`Can you play for ${forFirst} in the Tee365 league ${dateLabel}? Sign in and take the spot here: https://${link.url}`) : ""

  if (!link) {
    return (
      <div className={compact ? "mt-1" : ""}>
        <button type="button" onClick={get} disabled={busy} className={compact ? "rounded border border-brand/50 px-2 py-1 text-xs text-brand" : "btn-primary px-4 py-2 text-sm"}>
          {busy ? "..." : compact ? "Get sub sign-in" : "Get a sub link"}
        </button>
        {cancelled && <p className="mt-1 text-xs text-neutral-400">Link cancelled.</p>}
        {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
      </div>
    )
  }
  return (
    <div className={`rounded-lg border border-white/10 bg-black/30 p-3 ${compact ? "mt-1 w-56" : ""}`}>
      <p className="text-xs text-neutral-300">The sub scans this (or opens the link), signs in and agrees to the waiver.</p>
      {/* Our own server-made SVG of the link, nothing from the user. */}
      <div className="mt-2 w-36 rounded bg-white p-1" dangerouslySetInnerHTML={{ __html: link.qr }} />
      <p className="mt-2 break-all text-xs text-white">{link.url}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="rounded border border-white/20 px-2 py-1 text-xs text-white">{copied ? "Copied" : "Copy"}</button>
        <a href={`sms:?&body=${smsBody}`} className="rounded border border-white/20 px-2 py-1 text-xs text-white">Text it</a>
        <button type="button" onClick={cancel} disabled={busy} className="rounded border border-white/10 px-2 py-1 text-xs text-neutral-400">Cancel link</button>
      </div>
      {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
    </div>
  )
}
