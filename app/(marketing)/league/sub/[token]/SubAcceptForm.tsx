"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"

export default function SubAcceptForm({ token, forFirst, disclosures }: { token: string; forFirst: string; disclosures: { id: string; title: string; body: string }[] }) {
  const router = useRouter()
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function accept() {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const res = await fetch("/api/leagues/sub", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "accept", token, agreedToWaiver: agreed }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setError(data.error ?? "Something went wrong. Please try again."); setBusy(false); return }
      router.refresh()
    } catch {
      setError("Something went wrong. Please try again.")
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-4">
        {disclosures.map((d) => (
          <details key={d.id} className="text-sm">
            <summary className="cursor-pointer text-neutral-300 hover:text-white">Read the {d.title}</summary>
            <div className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap text-xs leading-5 text-neutral-400">{d.body}</div>
          </details>
        ))}
        <label className="flex items-start gap-3 text-sm text-neutral-200">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-5 w-5" />
          <span>I&apos;m 18 or older and I agree to the waiver, facility rules and guest policy above.</span>
        </label>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <button onClick={accept} disabled={!agreed || busy} className="btn-primary w-full py-3">{busy ? "..." : `Take ${forFirst}'s spot`}</button>
    </div>
  )
}
