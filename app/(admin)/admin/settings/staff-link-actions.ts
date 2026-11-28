"use server"

import { requireAdmin } from "@/lib/admin/guard"
import { hashStaffToken, newStaffToken } from "@/lib/staff/calendar"
import { logEvent } from "@/lib/observability/notify"

// Cleaning staff schedule link (2026-11-28). Making a new link turns off
// every older one, so there is only ever one working link. The full URL is
// returned once; only its hash is stored.
export async function createStaffScheduleLink(): Promise<{ url: string }> {
  const { user, serviceClient } = await requireAdmin()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = serviceClient as any
  const now = new Date().toISOString()
  await db.from("staff_calendar_links").update({ revoked_at: now }).is("revoked_at", null)
  const token = newStaffToken()
  const { error } = await db
    .from("staff_calendar_links")
    .insert({ label: "Cleaning schedule", token_hash: hashStaffToken(token) })
  if (error) throw new Error("Could not create the link")
  await logEvent(serviceClient, "staff-schedule-link-created", `by=${user.id}`)
  return { url: `https://tee365.org/schedule/${token}` }
}

export async function revokeStaffScheduleLinks(): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = serviceClient as any
  await db.from("staff_calendar_links").update({ revoked_at: new Date().toISOString() }).is("revoked_at", null)
  await logEvent(serviceClient, "staff-schedule-link-revoked", `by=${user.id}`)
}
