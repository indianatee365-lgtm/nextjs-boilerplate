import { requireAdmin } from "@/lib/admin/guard"
import { sendBookingConfirmation, sendAccessCodeReminder } from "@/lib/telnyx/sms"
import { sendBookingConfirmationEmail, sendAccessCodeEmail } from "@/lib/resend/email"

// TEMPORARY (2026-11-28): sends the four "left a mess" message variants to
// the signed-in admin's own phone and email so Jerrod can see them. Remove
// after use. Touches no booking.
export const dynamic = "force-dynamic"
export const metadata = { robots: { index: false, follow: false } }

async function sendPreviews() {
  "use server"
  const { user, serviceClient } = await requireAdmin()
  const { data: p } = await serviceClient.from("profiles").select("phone").eq("id", user.id).single()
  const phone = (p as { phone: string | null } | null)?.phone
  const email = user.email
  const startsAt = new Date(Date.now() + 2 * 86400000)
  const endsAt = new Date(startsAt.getTime() + 3600000)
  const firstName = "Jerrod (TEST PREVIEW)"
  if (phone) {
    await sendBookingConfirmation({ to: phone, firstName, bayName: "Bay 1", startsAt, endsAt, messReminder: true })
    await sendAccessCodeReminder({ to: phone, firstName, bayName: "Bay 1", accessCode: "0000", startsAt, messReminder: true })
  }
  if (email) {
    await sendBookingConfirmationEmail({
      to: email, firstName, bayName: "Bay 1", startsAt, endsAt,
      subtotal: 40, membershipDiscount: 0, couponDiscount: 0, tax: 2.8, giftCardApplied: 0, total: 42.8,
      messReminder: true,
    })
    await sendAccessCodeEmail({ to: email, firstName, bayName: "Bay 1", accessCode: "0000", startsAt, messReminder: true })
  }
}

export default async function PreviewMessagesPage() {
  await requireAdmin()
  return (
    <main className="mx-auto max-w-md px-4 py-16 text-white">
      <h1 className="text-xl font-semibold">Message previews (temporary)</h1>
      <p className="mt-2 text-sm text-neutral-400">
        Sends the booking confirmation and door-code messages, text and email, with the &quot;leave the bay the way
        you found it&quot; note, to your own phone and email. No booking is touched.
      </p>
      <form action={sendPreviews} className="mt-6">
        <button type="submit" className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-black">Send previews</button>
      </form>
    </main>
  )
}
