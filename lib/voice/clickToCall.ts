import { createHmac, timingSafeEqual } from "crypto"

// Admin click-to-call (Jerrod 2026-12-15): call a customer FROM the Tee365
// number instead of his personal cell. Telnyx rings Jerrod first; he presses 1;
// Telnyx then dials the customer showing 574-444-9365 and joins the two legs.
// Pressing 1 keeps his voicemail from ever being connected to a customer.
// Plan: vault projects/tee365/alert-phone-call-plan-2026-12-15.md.

// Telnyx call-control app "Tee365 click-to-call", created 2026-12-15 for this
// alone (the "Vapi" app belongs to the phone agent; never repoint it). Its
// webhook is https://tee365.org/api/voice/click-to-call.
export const CLICK_TO_CALL_CONNECTION_ID = "3115769117479536080"
export const TEE365_NUMBER = "+15744449365"

// a = Jerrod's leg (ring him, wait for 1); b = the customer leg after transfer.
export type CallState = { s: "a" | "b"; p: string; n: string; u: string; t: number }

function secret(): string {
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!k) throw new Error("SUPABASE_SERVICE_ROLE_KEY missing")
  return "click-to-call:" + k
}

function mac(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url")
}

// client_state rides every Telnyx webhook for the call. Signed so a forged
// webhook can't make us dial an arbitrary number from the Tee365 line.
export function encodeState(state: CallState): string {
  const body = Buffer.from(JSON.stringify(state)).toString("base64url")
  return Buffer.from(body + "." + mac(body)).toString("base64")
}

export function decodeState(raw: string | null | undefined): CallState | null {
  if (!raw) return null
  try {
    const [body, sig] = Buffer.from(raw, "base64").toString().split(".")
    if (!body || !sig) return null
    const want = Buffer.from(mac(body))
    const got = Buffer.from(sig)
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null
    const state = JSON.parse(Buffer.from(body, "base64url").toString()) as CallState
    // A call is minutes long; anything older than 2 hours is a replay.
    if (Date.now() - state.t > 2 * 60 * 60 * 1000) return null
    return state
  } catch {
    return null
  }
}

export async function telnyx(path: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; json: unknown }> {
  const res = await fetch("https://api.telnyx.com/v2" + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + process.env.TELNYX_API_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  })
  let json: unknown = null
  try {
    json = await res.json()
  } catch {
    json = null
  }
  return { ok: res.ok, status: res.status, json }
}
