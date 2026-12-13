import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Terms & Conditions | Tee365",
  description: "Terms and conditions for using Tee365 indoor golf simulator booking services.",
  alternates: { canonical: "https://tee365.org/terms" },
}

export default function TermsPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-16">
      <h1 className="text-3xl font-bold text-white mb-2">Terms &amp; Conditions</h1>
      <p className="text-sm text-neutral-500 mb-10">Last updated: November 28, 2026</p>

      <div className="prose prose-invert prose-sm max-w-none space-y-8 text-neutral-300">

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">1. Acceptance of Terms</h2>
          <p>
            By creating an account or making a booking at Tee365 ("we," "us," or "our"), you agree to these Terms and Conditions. If you do not agree, do not use our services.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">2. Booking & Payment</h2>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li>All bookings require full payment at the time of reservation via Stripe.</li>
            <li>Prices are displayed before checkout and are subject to change without notice for future bookings.</li>
            <li>Bookings are confirmed only after successful payment processing.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">3. Bay Booking Cancellations & Refunds</h2>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li>Cancellations made more than 24 hours before the session start time are eligible for a full refund to the original payment method.</li>
            <li>Cancellations within 24 hours of the session start time are non-refundable. The full session amount is forfeited.</li>
            <li>Tee365 reserves the right to cancel bookings due to equipment failure or emergency. A full refund will be issued in such cases.</li>
          </ul>
        </section>

        <section className="mb-8">
          <h2 className="text-lg font-semibold text-white mb-2">3a. Membership Cancellations</h2>
          <ul className="list-disc pl-5 space-y-2 text-neutral-300">
            <li>You may cancel your membership at any time from your account page. Cancellation takes effect at the end of your current billing period. You keep all member benefits until then, and no further charges will be made.</li>
            <li>If you change your mind before the period ends, you can reactivate in one click from your account page at no cost.</li>
            <li>Monthly membership fees already paid are non-refundable. We do not pro-rate partial months.</li>
            <li>Founder's Club: the one-time joining fee is refundable only within 30 days of joining. After 30 days the joining fee is non-refundable. Your Founder member number and Founders Wall placement are permanent. You may reactivate at any time at your original Founder's terms (same discount, same booking window, same number).</li>
            <li>To reactivate after a membership has fully ended, contact us at info@tee365.org.</li>
            <li>Eagle free hours: 2 free hours are added once your third monthly payment is collected and are good for 60 days from that date. They are granted once per person, have no cash value, and are not included with free, gifted, or comped memberships. If you cancel before your third payment is collected, no free hours are added.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">4. Rescheduling</h2>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li>Bookings may be rescheduled up to <strong>4 hours before the session start time</strong> through your account at <a href="/account/bookings" className="text-brand hover:underline">tee365.org/account/bookings</a>.</li>
            <li>A <strong>flat $5.00 reschedule fee</strong> applies to every reschedule, regardless of the new time selected.</li>
            <li>The new session is priced at the current rate for the selected day and time. If the new rate is higher than the original rate, you will be charged the difference plus the $5.00 fee. If the new rate is lower, you will receive a refund of the difference, and the $5.00 fee will still apply.</li>
            <li>Rescheduling within 4 hours of the session start time is not permitted through self-service. Contact us at <a href="mailto:info@tee365.org" className="text-brand hover:underline">info@tee365.org</a>. We will do our best to accommodate you based on availability, but cannot guarantee a reschedule at that point.</li>
            <li>Tee365 reserves the right to deny a reschedule request if no suitable availability exists.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">5. Access Codes</h2>
          <p>
            A unique 4-digit access code will be sent via SMS approximately 15 minutes before your session. This code is required to access the facility. Do not share your access code. Tee365 is not responsible for unauthorized use of shared access codes.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">6. SMS Communications</h2>
          <p>
            By providing your phone number during registration, you consent to receive transactional SMS messages including booking confirmations and access codes. Message and data rates may apply. Reply <strong>STOP</strong> to opt out, <strong>HELP</strong> for support. Message frequency varies based on booking activity.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">7. Facility Rules</h2>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li>Users are responsible for any damage caused to equipment during their session.</li>
            <li>No food or drinks near simulator equipment.</li>
            <li>Sessions end at the scheduled time regardless of late arrival.</li>
            <li>Tee365 is a 24/7 unstaffed facility. Use at your own risk.</li>
            <li>Leave the bay the way you found it: take your trash, cups, and anything else you brought in with you. A bay that needs extra cleaning after your session is subject to a cleaning fee of at least $25, charged to the payment method used for the booking.</li>
            <li>Repeated violations of these rules, including leaving a bay that needs extra cleaning, may result in suspension or a permanent ban from booking.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">8. Limitation of Liability</h2>
          <p>
            Tee365 is not liable for personal injury, loss, or damage to personal property during your session. Users assume all risk associated with use of the facility and equipment.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">8a. Guest Wi-Fi</h2>
          <p>
            Free guest Wi-Fi is a courtesy, provided as is, and may be limited, changed or unavailable at any time. By connecting you agree to the Wi-Fi terms shown when you join, including lawful use only. It is a public network: Tee365 is not responsible for your data, your device, or anything lost or intercepted while connected, and may limit, block or disconnect any device. Tee365 may log device and connection information to protect the network and share it with law enforcement when required.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">9. Contact</h2>
          <p>
            Questions about these terms? Contact us at{" "}
            <a href="mailto:info@tee365.org" className="text-brand hover:underline">info@tee365.org</a>.
          </p>
        </section>

      </div>
    </main>
  )
}
