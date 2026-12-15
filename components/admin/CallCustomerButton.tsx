"use client"

import { useState } from "react"

// Rings Jerrod's cell from the Tee365 number; he presses 1 and the customer is
// dialed showing 574-444-9365. See app/api/admin/call-customer/route.ts.
export default function CallCustomerButton({ userId, firstName }: { userId: string; firstName?: string | null }) {
  const [state, setState] = useState<"idle" | "calling" | "ringing" | "error">("idle")
  const [message, setMessage] = useState("")
  const name = firstName?.trim() || "customer"

  async function call() {
    setState("calling")
    try {
      const res = await fetch("/api/admin/call-customer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "Couldn't start the call")
      setState("ringing")
      setMessage(`Your phone is ringing. Answer and press 1 to call ${name}.`)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Couldn't start the call")
      setState("error")
    }
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={call}
        disabled={state === "calling"}
        className="rounded-lg px-3 py-1.5 text-xs font-semibold text-black hover:brightness-95 disabled:opacity-50"
        style={{ backgroundColor: "var(--brand)" }}
      >
        {state === "calling" ? "Calling your phone..." : state === "ringing" ? `Call ${name} again` : `Call ${name} from the Tee365 number`}
      </button>
      {state === "ringing" && <p className="text-xs text-green-400 mt-1">{message}</p>}
      {state === "error" && <p className="text-xs text-red-400 mt-1">{message}</p>}
    </div>
  )
}
