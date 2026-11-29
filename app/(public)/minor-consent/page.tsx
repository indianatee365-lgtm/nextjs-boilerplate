import { createServiceClient } from "@/lib/supabase/server"
import { redirect } from "next/navigation"
import { headers } from "next/headers"
import { logEvent, notifyOwner } from "@/lib/observability/notify"

// Guest minor consent (2026-11-28). The Guest & Age Policy says a 16 or 17
// year old needs a parent's consent form on file, but the only form was the
// emailed link a minor gets when they make their OWN account. A teen coming
// as a guest on someone else's booking had no way to get one (a mom texted
// us looking for it). This public page is that form. It touches no account
// and no booking; it stores the signed consent and texts Jerrod.
export const metadata = {
  title: "Parental Consent Form | Tee365",
  robots: { index: false, follow: false },
}

const WAIVER = `By submitting this form, I confirm the following:

I am the parent or legal guardian of the minor named above. I have read and agree to the Tee365 Liability Waiver, Facility Rules, and Guest & Age Policy on their behalf. I understand that my minor child will be held to the same standards and policies as adult customers, including responsibility for equipment damage and compliance with facility rules. I understand that guests under 16 must be accompanied by a responsible adult at all times, and that guests aged 16-17 may use the facility under this consent, including as a guest on another customer's booking.`

function clean(v: FormDataEntryValue | null, max = 120): string {
  return typeof v === "string" ? v.trim().slice(0, max) : ""
}

async function submitGuestConsent(formData: FormData) {
  "use server"
  // Bots fill every field; people never see this one.
  if (clean(formData.get("website"))) redirect("/minor-consent?done=1")

  const parentName = clean(formData.get("parentName"))
  const parentPhone = clean(formData.get("parentPhone"), 30)
  const parentEmail = clean(formData.get("parentEmail"), 200)
  const minorName = clean(formData.get("minorName"))
  const minorAge = Number(clean(formData.get("minorAge"), 2))
  const bookedBy = clean(formData.get("bookedBy"))
  const visitDate = clean(formData.get("visitDate"), 20)
  const agreed = formData.get("agreed") === "on"

  if (!agreed || !parentName || !parentPhone || !minorName || (minorAge !== 16 && minorAge !== 17)) {
    redirect("/minor-consent?error=1")
  }

  const hdrs = await headers()
  const ip = hdrs.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null
  const serviceClient = await createServiceClient()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = serviceClient as any
  const { error } = await db.from("guest_minor_consents").insert({
    parent_name: parentName,
    parent_phone: parentPhone,
    parent_email: parentEmail || null,
    minor_name: minorName,
    minor_age: minorAge,
    booked_by: bookedBy || null,
    visit_date: visitDate || null,
    waiver_snapshot: WAIVER,
    ip_address: ip,
  })
  if (error) {
    await logEvent(serviceClient, "guest-minor-consent-FAILED", error.message)
    redirect("/minor-consent?error=2")
  }

  await logEvent(
    serviceClient,
    "guest-minor-consent",
    `minor=${minorName} (${minorAge}) parent=${parentName} ${parentPhone} bookedBy=${bookedBy || "-"} visit=${visitDate || "-"}`,
  )
  await notifyOwner(
    `Tee365: parental consent signed for ${minorName} (${minorAge}) by ${parentName}${bookedBy ? `, coming with ${bookedBy}` : ""}${visitDate ? ` on ${visitDate}` : ""}.`,
  )
  redirect("/minor-consent?done=1")
}

export default async function GuestMinorConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string }>
}) {
  const { done, error } = await searchParams

  if (done) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <div className="rounded-xl border border-brand/20 bg-brand/5 px-6 py-10">
          <div className="mx-auto mb-6 flex h-14 w-14 items-center justify-center rounded-full bg-brand/10 text-brand text-2xl">✓</div>
          <h1 className="text-xl font-semibold text-white">Consent received</h1>
          <p className="mt-3 text-sm text-neutral-400 leading-relaxed">
            Thank you. Your consent is on file with Tee365. Your child is all set to play.
          </p>
          <p className="mt-6 text-xs text-neutral-600">Tee365 Indoor Golf · info@tee365.org</p>
        </div>
      </main>
    )
  }

  return (
    <main className="mx-auto max-w-lg px-4 py-12">
      <div className="rounded-xl border border-white/10 bg-white/5 px-6 py-8">
        <h1 className="text-xl font-semibold text-white">Parental Consent: Tee365 Indoor Golf</h1>
        <p className="mt-2 text-sm text-neutral-400 leading-relaxed">
          For parents of 16 and 17 year olds. Fill this out once and your child can play at Tee365, on their own
          booking or as a guest on someone else&apos;s. Kids under 16 don&apos;t need this form, but they must be
          with an adult (18+) the whole time.
        </p>

        {error && (
          <p className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
            {error === "2"
              ? "Something went wrong saving your form. Please try again, or text us at (574) 444-9365."
              : "Please fill in every required field, pick your child's age, and check the box."}
          </p>
        )}

        <div className="mt-6 rounded-lg bg-black/30 p-4 text-xs text-neutral-400 leading-relaxed whitespace-pre-line">
          {WAIVER}
        </div>

        <form action={submitGuestConsent} className="mt-6 space-y-4">
          <div className="hidden" aria-hidden="true">
            <label htmlFor="website">Website</label>
            <input id="website" name="website" type="text" tabIndex={-1} autoComplete="off" />
          </div>
          <div>
            <label className="label" htmlFor="parentName">Your full name</label>
            <input id="parentName" name="parentName" type="text" required maxLength={120} className="input" autoComplete="name" />
          </div>
          <div>
            <label className="label" htmlFor="parentPhone">Your phone</label>
            <input id="parentPhone" name="parentPhone" type="tel" required maxLength={30} className="input" autoComplete="tel" />
          </div>
          <div>
            <label className="label" htmlFor="parentEmail">Your email (optional)</label>
            <input id="parentEmail" name="parentEmail" type="email" maxLength={200} className="input" autoComplete="email" />
          </div>
          <div>
            <label className="label" htmlFor="minorName">Your child&apos;s full name</label>
            <input id="minorName" name="minorName" type="text" required maxLength={120} className="input" />
          </div>
          <div>
            <label className="label" htmlFor="minorAge">Your child&apos;s age</label>
            <select id="minorAge" name="minorAge" required className="input" defaultValue="">
              <option value="" disabled>Choose</option>
              <option value="16">16</option>
              <option value="17">17</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="bookedBy">Who are they coming with? (optional)</label>
            <input id="bookedBy" name="bookedBy" type="text" maxLength={120} className="input" placeholder="Name on the booking" />
          </div>
          <div>
            <label className="label" htmlFor="visitDate">Date of visit (optional)</label>
            <input id="visitDate" name="visitDate" type="date" className="input" />
          </div>
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" name="agreed" required className="mt-0.5 shrink-0 accent-green-500" />
            <span className="text-sm text-neutral-300">
              I am this child&apos;s parent or legal guardian. I have read the above and give my consent.
            </span>
          </label>
          <button type="submit" className="btn-primary w-full">Submit consent</button>
        </form>
      </div>
    </main>
  )
}
