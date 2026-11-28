import { createClient, createServiceClient } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import SettingsToggle from "./SettingsToggle"
import StaffLinkCard from "./StaffLinkCard"

export const metadata = { title: "Settings | Tee365 Admin" }
export const dynamic = "force-dynamic"

export default async function AdminSettingsPage() {
  const supabase = await createClient()
  const serviceClient = await createServiceClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const { data: profile } = await serviceClient.from("profiles").select("role").eq("id", user.id).single()
  if (profile?.role !== "admin") redirect("/account")

  const { data: settings } = await serviceClient.from("admin_settings").select("key, value")
  const settingsMap = Object.fromEntries((settings ?? []).map((s: { key: string; value: boolean }) => [s.key, s.value]))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { count: activeStaffLinks } = await (serviceClient as any)
    .from("staff_calendar_links").select("id", { count: "exact", head: true }).is("revoked_at", null)
  const { data: albatrossPlan } = await serviceClient
    .from("membership_plans").select("active").eq("slug", "albatross").maybeSingle()

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-2xl font-semibold text-white">Settings</h1>
      <p className="mt-1 text-sm text-neutral-500">Admin-only toggles - safe to flip anytime, no code changes needed.</p>

      <div className="mt-6 space-y-3">
        <StaffLinkCard hasActiveLink={(activeStaffLinks ?? 0) > 0} />
        {albatrossPlan && (
          <SettingsToggle
            settingKey="plan_on_sale_albatross"
            planSlug="albatross"
            label="Albatross membership on sale"
            description="Off: only admins see the Albatross card on /join, marked as a preview, and nobody can buy it. On: it is on /join for everyone and checkout takes it. Turning it off later stops new sign-ups only; current Albatross members keep everything."
            initialValue={!!(albatrossPlan as { active: boolean }).active}
          />
        )}
        <SettingsToggle
          settingKey="two_bay_booking"
          label="Customers can add a second bay"
          description="Off: only admins see Add a second bay on /book, so you can try it. On: every customer can book two bays at the same time on one payment. Turning it off later stops new two-bay bookings only; existing ones are untouched."
          initialValue={settingsMap.two_bay_booking === true}
        />
        <SettingsToggle
          settingKey="notify_new_bookings"
          label="Text me when someone books"
          description="Sends your phone a text for every new confirmed booking (web, phone, and paid checkout). Turn off if it's a busy day and it's too much."
          initialValue={settingsMap.notify_new_bookings ?? true}
        />
        <SettingsToggle
          settingKey="notify_extensions"
          label="Text me when a customer extends their session"
          description="Sends your phone a text whenever someone pays to add time mid-session, with how long they added and what they paid. Until 2026-09-12 extensions happened silently - the only way to notice was the cameras."
          initialValue={settingsMap.notify_extensions ?? true}
        />
        <SettingsToggle
          settingKey="notify_restart_clicks"
          label="Text me when a customer clicks restart"
          description={'Sends your phone a text whenever a customer taps the on-screen "Simulator issue? Click to restart" button, with what was actually running at that moment logged for you to review.'}
          initialValue={settingsMap.notify_restart_clicks ?? true}
        />
        <SettingsToggle
          settingKey="notify_crash_restarts"
          label="Text me when the simulator auto-recovers from a crash"
          description="Sends your phone a text whenever a bay automatically detects and recovers from a mid-rental crash, with which process actually dropped out logged for you to review."
          initialValue={settingsMap.notify_crash_restarts ?? true}
        />
        <SettingsToggle
          settingKey="notify_no_shot_alert"
          label="Text me when a ready customer isn't getting shots read"
          description="Sends your phone a text the moment a bay's been ready for several minutes with zero shots captured - catches a stuck customer while it's happening, not after they've already given up."
          initialValue={settingsMap.notify_no_shot_alert ?? true}
        />
        <SettingsToggle
          settingKey="notify_door_entries"
          label="Text me when a customer enters the building"
          description="Sends your phone a text the first time a customer's door code opens the front door for a booking, with their name and bay. Re-entries during the same booking never text twice."
          initialValue={settingsMap.notify_door_entries ?? true}
        />
        <SettingsToggle
          settingKey="range_shots_sms"
          label="Text customers their range shots after a session"
          description="About 15 minutes after a session, texts each person who hit 10+ shots, mostly on the range, that their shots are saved at tee365.org/account/shots. Stops for good once they open My Shots. While off, only admin accounts get it (for testing)."
          initialValue={settingsMap.range_shots_sms ?? false}
        />
        <SettingsToggle
          settingKey="notify_door_entries_first_visit_only"
          label="Only text me for first visits"
          description="Narrows the door text above to customers on their first ever booking, so you know who to look for on the cameras. Off: you get a text for every customer's first entry."
          initialValue={settingsMap.notify_door_entries_first_visit_only ?? true}
        />
        <SettingsToggle
          settingKey="notify_all_door_unlocks"
          label="Text me on every door unlock"
          description="Sends a text for every unlock of any kind: customer codes, re-entries, the app, your own code. Overrides the two door switches above. Every unlock is always listed on the Door Log page either way."
          initialValue={settingsMap.notify_all_door_unlocks === true}
        />
      </div>
    </main>
  )
}
