import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Privacy Policy | Tee365",
  description: "Privacy policy for Tee365: how we collect, use, and protect your information.",
  alternates: { canonical: "https://tee365.org/privacy" },
}

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-16">
      <h1 className="text-3xl font-bold text-white mb-2">Privacy Policy</h1>
      <p className="text-sm text-neutral-500 mb-10">Last updated: December 28, 2026</p>

      <div className="prose prose-invert prose-sm max-w-none space-y-8 text-neutral-300">

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">1. Information We Collect</h2>
          <p>When you create an account, make a booking, call us, or visit Tee365, we collect:</p>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li>Name and contact information (email address, phone number)</li>
            <li>Booking details (date, time, bay, duration, the players in your group)</li>
            <li>Payment information (processed securely by Stripe; we do not store card numbers)</li>
            <li>For members age 16 or 17, a parent or guardian&apos;s name and email for consent</li>
            <li>Shot and game data from the simulator during your session (for example, distances and club speed)</li>
            <li>Recordings and transcripts of phone calls to our number (see section 4)</li>
            <li>Security camera video inside and outside the facility (see section 5)</li>
          </ul>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">2. How We Use Your Information</h2>
          <p>We use your information to:</p>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li>Process and confirm your bookings</li>
            <li>Send booking confirmations, door access codes, and reminders by text and email</li>
            <li>Manage your account and membership</li>
            <li>Answer phone calls and questions</li>
            <li>Keep the facility, our equipment, and our customers safe</li>
            <li>Send occasional offers and announcements (you can opt out at any time)</li>
            <li>Comply with legal obligations</li>
          </ul>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">3. SMS Communications</h2>
          <p>
            Texts are optional. When you create an account at tee365.org/signup, you choose whether to get texts.
            If you choose to, we text your booking confirmations and door access codes, plus the occasional offer or
            announcement. If you book by phone and ask us to text you a payment link, we text your booking messages
            to that number.
          </p>
          <p className="mt-3">
            You may opt out at any time by replying <strong>STOP</strong> to any message from Tee365. Reply{" "}
            <strong>HELP</strong> for support, or contact us at info@tee365.org. Message and data rates may apply.
            If you opt out, your access code is still available in your account and booking emails.
          </p>
          <p className="mt-3">
            For full details including sample messages and re-subscription instructions, see our{" "}
            <a href="/sms-opt-in" className="text-brand hover:underline">SMS Opt-In Policy</a>.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">4. Phone Calls and Our AI Phone Assistant</h2>
          <p>
            Calls to our phone number are answered by an automated AI voice assistant, which tells you so at the start
            of the call. It can answer questions, check prices and availability, and pass the call to a person. Calls are
            recorded and transcribed so we can follow up and improve the service. The assistant runs on Vapi, using AI
            language and speech providers to understand and answer you.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">5. Security Cameras</h2>
          <p>
            Tee365 is a self-serve facility. For safety and security, cameras record video inside and outside the
            building, including the hitting bays. Video is stored on our own equipment at the facility. We review footage only when needed (for example, damage, a safety
            issue, or a customer question) and do not share it except as required by law or to resolve an incident.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">6. Data Sharing</h2>
          <p>
            We do not sell your personal information. We share data only with trusted service providers necessary to
            operate our business: Supabase (database), Vercel (website hosting), Stripe (payments), Telnyx (text messages
            and phone calls), Resend (email), Vapi and its AI providers (our phone assistant), and the analytics providers described below. These providers are contractually
            obligated to protect your information.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">7. Data Retention</h2>
          <p>
            We retain your account and booking data for as long as your account is active or as needed to provide services. You may request deletion of your account and data by contacting us at info@tee365.org.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">8. Security</h2>
          <p>
            We use industry-standard security measures including encrypted connections (HTTPS) and secure cloud infrastructure. Payment data is handled exclusively by Stripe and is never stored on our servers.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">9. Analytics and Cookies</h2>
          <p>
            We use a few analytics tools to understand how visitors use tee365.org, so we can fix problems and make booking easier:
          </p>
          <ul className="list-disc pl-5 mt-2 space-y-1">
            <li><strong>Google Analytics</strong> (Google) counts visits and shows which pages are viewed and how visitors found us.</li>
            <li>
              <strong>Microsoft Clarity</strong> (Microsoft) records how visitors move through our public pages, such as clicks, scrolling,
              and where people get stuck, and creates heatmaps. Text you type into forms is hidden, and recording is turned off on account
              and admin pages. Payment details are entered directly into Stripe&apos;s secure form and are never visible to these tools.
            </li>
            <li><strong>Vercel Web Analytics</strong> (Vercel) counts page views without using cookies.</li>
            <li>
              <strong>Ad tracking.</strong> If you reach our site by clicking one of our ads (for example on Google, Facebook, Instagram or
              TikTok), we save which ad link you came from in a cookie on your device for up to 90 days and note it with any booking or
              purchase you make, so we can tell which ads lead to bookings. Google Analytics also tells Google Ads when a booking came from
              one of our Google ads. We do not send your booking details to Facebook, Instagram or TikTok.
            </li>
          </ul>
          <p className="mt-3">
            These tools may collect your device type, browser, approximate location (city level, based on your IP address), the pages you
            visit, and how you interact with them. Google Analytics and Microsoft Clarity use cookies to recognize repeat visits. We use this
            information only to improve our website and do not sell it. Microsoft&apos;s use of data is described in the{" "}
            <a href="https://www.microsoft.com/privacy/privacystatement" className="text-brand hover:underline">Microsoft Privacy Statement</a>,
            and Google&apos;s in{" "}
            <a href="https://policies.google.com/technologies/partner-sites" className="text-brand hover:underline">How Google uses information from sites that use its services</a>.
          </p>
          <p className="mt-3">
            You can block or delete cookies in your browser settings, opt out of Google Analytics with the{" "}
            <a href="https://tools.google.com/dlpage/gaoptout" className="text-brand hover:underline">Google Analytics Opt-out Browser Add-on</a>,
            or use a private browsing window. The site and booking work normally either way.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-white mb-2">10. Contact</h2>
          <p>
            For privacy questions or data requests, contact us at{" "}
            <a href="mailto:info@tee365.org" className="text-brand hover:underline">info@tee365.org</a>.
          </p>
        </section>

      </div>
    </main>
  )
}
