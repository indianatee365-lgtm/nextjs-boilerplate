import { NextRequest, NextResponse } from "next/server"
import { createServiceClient } from "@/lib/supabase/server"
import { logEvent } from "@/lib/observability/notify"
import { TEE365_NUMBER, decodeState, encodeState, telnyx } from "@/lib/voice/clickToCall"

// Telnyx webhook for the "Tee365 click-to-call" call-control app (see
// lib/voice/clickToCall.ts). Only acts on calls whose signed client_state we
// created in /api/admin/call-customer; everything else is ignored with a 200.
//
// Jerrod's leg (state a):
//   call.answered      -> "Press 1 to call <name>" (voicemail never presses 1)
//   call.gather.ended  -> 1: transfer this leg to the customer, caller ID = Tee365
//                         anything else: hang up
// Customer leg (state b): nothing to do; hangups are logged.
type TelnyxEvent = {
  data?: {
    event_type?: string
    payload?: {
      call_control_id?: string
      client_state?: string
      digits?: string
      status?: string
      hangup_cause?: string
    }
  }
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as TelnyxEvent
  const type = body.data?.event_type ?? ""
  const payload = body.data?.payload ?? {}
  const id = payload.call_control_id
  const state = decodeState(payload.client_state)
  if (!id || !state) return NextResponse.json({ ok: true })

  const tag = `leg=${state.s} customer=${state.u} name=${state.n}`

  if (state.s === "a" && type === "call.answered") {
    const r = await telnyx(`/calls/${id}/actions/gather_using_speak`, {
      payload: `Tee365 call to ${state.n}. Press 1 to connect.`,
      voice: "female",
      language: "en-US",
      valid_digits: "1",
      minimum_digits: 1,
      maximum_digits: 1,
      timeout_millis: 15000,
      client_state: encodeState(state),
    })
    if (!r.ok) await log("click-to-call-FAILED", `${tag} gather status=${r.status} ${JSON.stringify(r.json).slice(0, 300)}`)
    return NextResponse.json({ ok: true })
  }

  if (state.s === "a" && type === "call.gather.ended") {
    if (payload.digits === "1") {
      const r = await telnyx(`/calls/${id}/actions/transfer`, {
        to: state.p,
        from: TEE365_NUMBER,
        timeout_secs: 30,
        client_state: encodeState({ ...state, s: "b" }),
      })
      await log(r.ok ? "click-to-call" : "click-to-call-FAILED", `${tag} transfer to customer ${r.ok ? "started" : `status=${r.status} ${JSON.stringify(r.json).slice(0, 300)}`}`)
    } else {
      await telnyx(`/calls/${id}/actions/hangup`, {})
      await log("click-to-call", `${tag} no 1 pressed (status=${payload.status ?? "?"}), hung up`)
    }
    return NextResponse.json({ ok: true })
  }

  if (type === "call.hangup") {
    await log("click-to-call", `${tag} hangup cause=${payload.hangup_cause ?? "?"}`)
  }
  return NextResponse.json({ ok: true })
}

async function log(event: string, detail: string) {
  const serviceClient = await createServiceClient()
  await logEvent(serviceClient, event, detail)
}
