import { createServiceClient } from "@/lib/supabase/server"

// Guest Wi-Fi for the door code text and email (2026-12-13, Jerrod). The
// password rotates weekly (labserver ~/scripts/tee365-guest-wifi-rotate.py,
// which only rotates when no booking is underway or starting soon, so a
// password a customer was just sent keeps working for their visit).
// Never throws: a lookup failure leaves the Wi-Fi line out, never the door code.
export type GuestWifi = { ssid: string; password: string }

export async function getGuestWifi(): Promise<GuestWifi | null> {
  try {
    const db = await createServiceClient()
    const { data } = await db.from("guest_wifi").select("ssid, password").eq("id", 1).maybeSingle()
    return data?.ssid && data?.password ? { ssid: data.ssid, password: data.password } : null
  } catch {
    return null
  }
}

export const wifiSmsLine = (w: GuestWifi | null) =>
  w ? `📶 Wi-Fi: ${w.ssid}, password ${w.password}` : ""

export const wifiHtml = (w: GuestWifi | null) =>
  w
    ? `<p style="margin:0 0 16px;color:#a3a3a3;font-size:15px;line-height:1.6;">Free Wi-Fi: <strong style="color:#fff;">${w.ssid}</strong>, password <strong style="color:#fff;">${w.password}</strong></p>`
    : ""

export const wifiText = (w: GuestWifi | null) =>
  w ? `Free Wi-Fi: ${w.ssid}, password ${w.password}.` : ""
