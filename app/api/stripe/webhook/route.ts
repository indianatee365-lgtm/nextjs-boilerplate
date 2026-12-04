import { NextRequest, NextResponse } from "next/server"
import { scheduleGiftDelivery, sendGiftDeliveredNotice, sendGiftScheduledNotice } from "@/lib/gifts/delivery"
import { deliverDateLabel } from "@/lib/gifts/deliver-date"
import { messReminderFor } from "@/lib/bookings/mess-reminder"
import { applyGroupReschedule } from "@/lib/bookings/group-changes"
import { getBookingGroup } from "@/lib/bookings/group"
import Stripe from "stripe"
import { createServiceClient } from "@/lib/supabase/server"
import { sendBookingConfirmation, sendAccessCodeReminder, sendBookingPaymentFailedSms, sendSubscriptionPastDueSms, sendSubscriptionCancelledSms } from "@/lib/telnyx/sms"
import { sendBookingConfirmationEmail, sendGiftCardEmail, sendFounderConfirmationEmail, sendEagleConfirmationEmail, sendBookingPaymentFailedEmail, sendMembershipWelcomeEmail, sendSubscriptionPastDueEmail, sendSubscriptionCancelledEmail, sendAccessCodeEmail } from "@/lib/resend/email"
import { randomBytes } from "crypto"
import { grantBayAccess } from "@/lib/access-control"
import { logEvent, logFailure, notifyOwner, getCustomerName, getAdminSetting, formatDuration } from "@/lib/observability/notify"
import { PLAN_DISPLAY_NAMES, FOUNDER_YEAR_ONE_DISCOUNT_EXPIRES } from "@/lib/membership/first-year"
import { signupBonusFor, grantSignupBonus } from "@/lib/membership/signup-bonus"
import { maybeGrantEagleHours, eagleHoursUnlockDate } from "@/lib/membership/eagle-hours"
import { consumeHourCredits } from "@/lib/hour-credits"
import { reissueBookingAccessForNewWindow, extendBookingAccessToCurrentEnd } from "@/lib/access-control/booking-access"
import { getStillConfirmedBayNames } from "@/lib/bookings/still-confirmed"
import { bayLabel, confirmGroupChildren } from "@/lib/bookings/group"
import { announceExtension } from "@/lib/bookings/extension-notify"
import { applyExtension, describeCovered } from "@/lib/bookings/apply-extension"
import { recordStripeEventPayment } from "@/lib/events"
import { recordTicketPayment } from "@/lib/tickets"
import { issueHolidayBonusCard } from "@/lib/promos/holiday-bonus"
import { issueCampaignBonusCard } from "@/lib/campaigns/gift-bonus"
import { fulfillHourPack } from "@/lib/hour-packs/fulfill"

function generateGiftCardCode(): string {
  return randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g)!.join("-")
}

function getStripe() {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, {
    httpClient: Stripe.createFetchHttpClient(),
  })
}

export async function POST(request: NextRequest) {
  const body = await request.text()
  const sig = request.headers.get("stripe-signature")

  let event: Stripe.Event
  try {
    event = getStripe().webhooks.constructEvent(
      body,
      sig!,
      process.env.STRIPE_WEBHOOK_SECRET!
    )
  } catch (err) {
    // Log every failure; SMS at most once per hour (prevents flood when secret is wrong).
    // Real Stripe deliveries always include a stripe-signature header, so a missing header
    // means this wasn't Stripe (e.g. our own uptime healthcheck) - skip logging/paging
    // entirely for those instead of just skipping the page, so admin_logs isn't flooded
    // with an expected, harmless probe every 15 minutes.
    if (sig) {
      try {
        const sigClient = await createServiceClient()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { count: recentSig } = await (sigClient as any).from("admin_logs")
          .select("id", { count: "exact", head: true })
          .eq("event", "webhook-signature-FAILED")
          .gte("created_at", new Date(Date.now() - 60 * 60 * 1000).toISOString())
        await logEvent(sigClient, "webhook-signature-FAILED", `err=${String(err).slice(0, 200)} hadSigHeader=true`)
        if (!recentSig) {
          await notifyOwner(`ALERT Stripe webhook signature verification FAILED. Check STRIPE_WEBHOOK_SECRET in Vercel. Events will not retry until fixed.`)
        }
      } catch { /* never let logging crash the webhook */ }
    }
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 })
  }

  const supabase = await createServiceClient()

  if (event.type === "payment_intent.succeeded") {
    const _pi = event.data.object as Stripe.PaymentIntent
    if (_pi.metadata?.type === "reschedule") {
      const { originalBookingId, newStartsAt, newEndsAt, newBayId } = _pi.metadata
      await supabase.from("bookings").update({
        bay_id: newBayId,
        starts_at: newStartsAt,
        ends_at: newEndsAt,
      }).eq("id", originalBookingId).neq("status", "cancelled")
      // A PAID reschedule is applied here rather than in the reschedule route,
      // so the door credential has to be moved onto the new window from here too.
      await reissueBookingAccessForNewWindow(supabase, originalBookingId)
      return NextResponse.json({ received: true })
    }

    if (_pi.metadata?.type === "group-reschedule") {
      // Backstop for finalizeReschedule (the customer may close the tab after
      // paying). applyGroupReschedule claims the charge, so only one applies.
      const { parentBookingId, userId, newStartsAt } = _pi.metadata
      try {
        const group = await getBookingGroup(supabase, parentBookingId)
        const chargeId = typeof _pi.latest_charge === "string" ? _pi.latest_charge : _pi.latest_charge?.id ?? null
        await applyGroupReschedule(supabase, userId, group, newStartsAt, { chargeId })
      } catch (e) {
        await logFailure(supabase, "group-reschedule-webhook-FAILED", `pi=${_pi.id} parent=${parentBookingId} err=${String(e).slice(0, 200)}`)
      }
      return NextResponse.json({ received: true })
    }

    if (_pi.metadata?.type === "extend") {
      // Redundant backstop for finalizeExtend (app/(public)/extend/[bookingId]/actions.ts),
      // which normally applies this immediately after the client sees payment
      // succeed. Only covers the case where the customer's phone drops connection
      // right after paying - idempotent, so it's a no-op if finalizeExtend already ran.
      const { bookingId, newEndsAt } = _pi.metadata
      const extendAmount = (_pi.amount_received ?? _pi.amount ?? 0) / 100
      // Same guarded apply finalizeExtend uses (card only: the original RPC;
      // with hours or a gift card: the one that also deducts them), so
      // whichever path runs second is a genuine no-op rather than
      // double-counting the extension.
      let extendResult: { applied: boolean; added_minutes: number; covered: string } | null = null
      try {
        const r = await applyExtension(supabase, {
          bookingId, newEndsAt, amount: extendAmount,
          creditHours: Number(_pi.metadata?.creditHours ?? 0),
          giftCardId: _pi.metadata?.giftCardId || null,
          giftCardApplied: Number(_pi.metadata?.giftCardApplied ?? 0),
          strict: false,
        })
        extendResult = { applied: r.applied, added_minutes: r.addedMinutes, covered: describeCovered(r.creditHoursUsed, r.giftCardUsed) }
      } catch (e) {
        await logFailure(supabase, "booking-extend-FAILED", `booking=${bookingId} pi=${_pi.id} via=webhook err=${String(e).slice(0, 200)}`)
      }
      // This path usually wins the race, so it has to announce too. Never
      // let a notification problem fail the webhook: the extension is applied.
      if (extendResult?.applied) {
        // The door code has to follow the new end time too. Never throws.
        await extendBookingAccessToCurrentEnd(supabase, bookingId)
        try {
          await announceExtension(supabase, {
            bookingId, paymentIntentId: _pi.id, addedMinutes: extendResult.added_minutes,
            amount: extendAmount, newEndsAt, via: "webhook", covered: extendResult.covered,
          })
        } catch (e) {
          await logFailure(supabase, "booking-extended-notify-FAILED", `booking=${bookingId} err=${String(e).slice(0, 200)}`)
        }
      }
      return NextResponse.json({ received: true })
    }

    if (_pi.metadata?.type === "ticket") {
      // Party tickets (lib/tickets). Idempotent: only a pending/expired order flips to paid.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await recordTicketPayment(supabase as any, { id: _pi.id, amount_received: _pi.amount_received, metadata: _pi.metadata as Record<string, string> })
      return NextResponse.json({ received: true })
    }

    if (_pi.metadata?.type === "event") {
      // Private event deposit/balance (lib/events). Idempotent on the PaymentIntent.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await recordStripeEventPayment(supabase as any, { id: _pi.id, amount_received: _pi.amount_received, metadata: _pi.metadata as Record<string, string> })
      return NextResponse.json({ received: true })
    }

    if (_pi.metadata?.type === "gift_card") {
      const { recipientName, recipientEmail, senderName, amountCents, senderEmail, bonusTo, deliverOn } = _pi.metadata
      const amount = parseInt(amountCents) / 100
      const code = generateGiftCardCode()
      const { error: insertError } = await supabase.from("gift_cards").insert({
        code, original_amount: amount, balance: amount, active: true,
        recipient_name: recipientName, recipient_email: recipientEmail,
        purchased_by: senderName, stripe_payment_id: _pi.id,
      })
      if (insertError && (insertError as { code?: string }).code !== "23505") {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from("admin_logs").insert({ event: "gift-card-insert-FAILED", detail: `pi=${_pi.id} to=${recipientEmail} amt=$${amount} err=${JSON.stringify(insertError).slice(0, 200)}` })
        await notifyOwner(`ALERT Gift card DB insert FAILED, pi=${_pi.id} to=${recipientEmail} $${amount}. Customer paid, fix immediately.`)
        return NextResponse.json({ received: true })
      }
      if (deliverOn) {
        // Dated gift (lib/gifts): the card exists now (made here, or by the
        // success page if it loaded first); only the email waits for its day.
        const cardCode = insertError
          ? (await supabase.from("gift_cards").select("code").eq("stripe_payment_id", _pi.id).maybeSingle()).data?.code
          : code
        if (cardCode) {
          const queued = await scheduleGiftDelivery(supabase, {
            kind: "gift_card", stripePaymentId: _pi.id, deliverOn, recipientEmail, buyerEmail: senderEmail,
            email: {
              template: "gift_card", args: { recipientEmail, recipientName, senderName, code: cardCode, amount },
              notice: { buyerName: senderName, recipientName, what: `a $${amount} Tee365 gift card` },
            },
          })
          if (queued) {
            if (senderEmail) {
              await sendGiftScheduledNotice(supabase, {
                buyerEmail: senderEmail, buyerName: senderName, recipientName, recipientEmail,
                what: `a $${amount} Tee365 gift card`, code: cardCode, deliverOn,
              })
            }
            await notifyOwner(`Gift card $${amount} from ${senderName} to ${recipientName} (code=${cardCode}), arrives ${deliverDateLabel(deliverOn)}`)
          }
        }
      } else {
        // Email the recipient exactly once, whoever created the card: this
        // webhook, or the success page if it loaded first. Before 2026-11-28
        // the email only went out when THIS insert won, so a fast success page
        // could silently skip it. Claiming recipient_emailed_at (null -> now)
        // means a retry or an overlapping call sends nothing.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: claimed, error: claimError } = await (supabase as any).from("gift_cards")
          .update({ recipient_emailed_at: new Date().toISOString() })
          .eq("stripe_payment_id", _pi.id)
          .is("recipient_emailed_at", null)
          .select("code")
        if (claimError) {
          await notifyOwner(`ALERT Gift card email NOT sent (could not mark it), pi=${_pi.id} to=${recipientEmail} $${amount}. Send manually. err=${String(claimError.message).slice(0, 100)}`)
        }
        const cardCode: string | undefined = claimed?.[0]?.code
        if (cardCode) {
        const emailErr = await sendGiftCardEmail({ recipientEmail, recipientName, senderName, code: cardCode, amount }).then(() => null).catch((e: unknown) => String(e))
        if (emailErr) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (supabase as any).from("gift_cards").update({ recipient_emailed_at: null }).eq("stripe_payment_id", _pi.id)
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from("admin_logs").insert({
          event: emailErr ? "gift-card-email-FAILED" : "gift-card-created",
          detail: emailErr
            ? `code=${cardCode} to=${recipientEmail} amt=$${amount} err=${emailErr.slice(0, 200)}`
            : `code=${cardCode} to=${recipientEmail} amt=$${amount} from=${senderName}${insertError ? " (card made by success page)" : ""}`,
        })
        await notifyOwner(emailErr
          ? `ALERT Gift card email FAILED, code=${cardCode} to=${recipientEmail} $${amount}. Send manually.`
          : `Gift card $${amount} from ${senderName} to ${recipientName} (code=${cardCode})`)
        if (!emailErr && senderEmail) {
          await sendGiftDeliveredNotice(supabase, {
            buyerEmail: senderEmail, buyerName: senderName, recipientName, recipientEmail,
            what: `a $${amount} Tee365 gift card`, scheduled: false,
          })
        }
        }
      }
      // Black Friday weekend bonus card (lib/promos). Runs even when the card
      // above already existed, and is itself keyed on the payment.
      await issueHolidayBonusCard(supabase, { id: _pi.id, created: _pi.created },
        { amount, recipientName, recipientEmail, senderName, senderEmail, bonusTo, deliverOn })
      // Campaign sale bonus card (lib/campaigns/gift-bonus.ts), terms from the payment's metadata.
      await issueCampaignBonusCard(supabase, { id: _pi.id, metadata: _pi.metadata as Record<string, string> },
        { recipientName, recipientEmail, senderName, senderEmail, bonusTo, deliverOn })
      return NextResponse.json({ received: true })
    }

    if (_pi.metadata?.type === "hour_pack") {
      // Prepaid hour packs (lib/hour-packs). Idempotent on the payment.
      const m = _pi.metadata
      await fulfillHourPack(supabase, { id: _pi.id, amount_received: _pi.amount_received }, {
        packId: m.packId, mode: m.mode === "gift" ? "gift" : "self", userId: m.userId || undefined,
        recipientName: m.recipientName, recipientEmail: m.recipientEmail, senderName: m.senderName,
        buyerEmail: m.buyerEmail || undefined, deliverOn: m.deliverOn || undefined,
        bonusHours: Number(m.bonusHours) || 0, campaignId: m.campaignId || undefined,
      })
      return NextResponse.json({ received: true })
    }

    if (_pi.metadata?.type === "membership") {
      const { user_id, plan_id, plan_slug, stripe_customer_id, stripe_price_id } = _pi.metadata

      const { data: alreadyExists } = await supabase
        .from("memberships")
        .select("id")
        .eq("user_id", user_id)
        .in("status", ["active", "pending_opening"])
        .maybeSingle()

      if (alreadyExists) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from("admin_logs").insert({ event: "membership-duplicate-skipped", detail: `user=${user_id} pi=${_pi.id} plan=${plan_slug}` })
        return NextResponse.json({ received: true })
      }

      const paymentMethodId = _pi.payment_method as string | null
      const now = new Date()
      const trialEnd = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60

      const insertData: Record<string, unknown> = {
        user_id, plan_id,
        plan_type: plan_slug,
        status: "active",
        stripe_customer_id,
        started_at: now.toISOString(),
        current_period_end: new Date(trialEnd * 1000).toISOString(),
        joining_fee_paid: plan_slug === "founder",
        joining_fee_paid_at: plan_slug === "founder" ? now.toISOString() : null,
        // What Stripe actually collected, rather than the plan's list price.
        // Revenue reporting reads this so a discounted signup is counted at
        // what it earned, not at sticker.
        signup_amount_paid: (_pi.amount_received ?? _pi.amount ?? 0) / 100,
      }
      // Read from the same source as the hour_credits row granted below, so
      // the number on the account page and the number they can actually spend
      // cannot disagree.
      const signupBonus = signupBonusFor(plan_slug, now)
      if (signupBonus) {
        insertData.signup_bonus_hours = signupBonus.hours
        insertData.signup_bonus_expires_at = signupBonus.expiresAt
      }
      if (plan_slug === "founder") {
        const { data: maxRow } = await supabase
          .from("memberships").select("founder_number")
          .not("founder_number", "is", null)
          .order("founder_number", { ascending: false })
          .limit(1).maybeSingle()
        insertData.founder_number = ((maxRow as { founder_number: number } | null)?.founder_number ?? 0) + 1
        insertData.year_one_discount_expires_at = FOUNDER_YEAR_ONE_DISCOUNT_EXPIRES.toISOString()
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { error: memInsertErr } = await supabase.from("memberships").insert(insertData as any)
      if (memInsertErr) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from("admin_logs").insert({ event: "membership-insert-FAILED", detail: `user=${user_id} plan=${plan_slug} pi=${_pi.id} err=${JSON.stringify(memInsertErr).slice(0, 200)}` })
        const custName = await getCustomerName(supabase, user_id)
        await notifyOwner(`ALERT Membership DB insert FAILED, ${custName} plan=${plan_slug} pi=${_pi.id}. Customer paid. Fix immediately.`)
        return NextResponse.json({ received: true })
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase as any).from("admin_logs").insert({ event: "membership-created", detail: `user=${user_id} plan=${plan_slug} founder#=${insertData.founder_number ?? "n/a"} pi=${_pi.id}` })
      await supabase.from("profiles").update({ stripe_customer_id }).eq("id", user_id)

      // signup_bonus_hours above is only a display promise on the membership
      // row. This is what actually makes those hours spendable, via the
      // hour_credits ledger createBooking() checks. It used to run for
      // founders only, so every Eagle member saw "2 free hrs remaining" on
      // their account page with nothing behind it.
      await grantSignupBonus(supabase, {
        userId: user_id, planSlug: plan_slug, now, sourceLabel: "stripe-checkout",
      })

      const founderTag = plan_slug === "founder" ? ` (#${String(insertData.founder_number)} of 100)` : ""

      await Promise.allSettled([
        stripe_price_id ? (async () => {
          try {
            if (paymentMethodId) {
              await getStripe().customers.update(stripe_customer_id, {
                invoice_settings: { default_payment_method: paymentMethodId },
              }).catch(() => {})
            }
            const subscription = await getStripe().subscriptions.create({
              customer: stripe_customer_id,
              items: [{ price: stripe_price_id }],
              trial_end: trialEnd,
              ...(paymentMethodId ? { default_payment_method: paymentMethodId } : {}),
              metadata: { user_id, plan_id, plan_slug },
            })
            await supabase.from("memberships")
              .update({ stripe_subscription_id: subscription.id })
              .eq("user_id", user_id).eq("status", "active")
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await (supabase as any).from("admin_logs").insert({ event: "subscription-created", detail: `user=${user_id} sub=${subscription.id} plan=${plan_slug}` })
          } catch (subErr) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await (supabase as any).from("admin_logs").insert({ event: "subscription-create-FAILED", detail: `user=${user_id} plan=${plan_slug} cust=${stripe_customer_id} err=${String(subErr).slice(0, 300)}` })
            const custName = await getCustomerName(supabase, user_id)
            await notifyOwner(`ALERT Sub create FAILED, ${plan_slug} ${custName}. NO recurring billing set up. Fix in Stripe manually.`)
          }
        })() : Promise.resolve(),

        (async () => {
          try {
            const [{ data: authUser }, { data: prof }] = await Promise.all([
              supabase.auth.admin.getUserById(user_id),
              supabase.from("profiles").select("first_name").eq("id", user_id).single(),
            ])
            const userEmail = authUser?.user?.email
            const firstName = (prof as { first_name: string } | null)?.first_name ?? "there"
            if (!userEmail) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              await (supabase as any).from("admin_logs").insert({ event: "email-skipped-no-address", detail: `user=${user_id} plan=${plan_slug}` })
              const custName = await getCustomerName(supabase, user_id)
              await notifyOwner(`ALERT Welcome email SKIPPED, no email on file. ${custName} plan=${plan_slug}`)
              return
            }
            if (plan_slug === "founder") {
              await sendFounderConfirmationEmail({ to: userEmail, firstName, founderNumber: insertData.founder_number as number })
            } else if (plan_slug === "eagle") {
              await sendEagleConfirmationEmail({ to: userEmail, firstName, hoursUnlockDate: eagleHoursUnlockDate(now) })
            } else {
              // Any other plan (Birdie, or a future tier) - generic welcome
              // instead of silently sending nothing. sendResendEmail logs
              // its own email-sent/email-send-FAILED, so no manual log
              // needed here (the old manual log below used to fire even
              // when this branch had nothing to send at all - removed).
              const planName = plan_slug ? plan_slug.charAt(0).toUpperCase() + plan_slug.slice(1) : "Tee365"
              await sendMembershipWelcomeEmail({ to: userEmail, firstName, planName })
            }
          } catch (emailErr) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            await (supabase as any).from("admin_logs").insert({ event: "email-send-FAILED", detail: `user=${user_id} plan=${plan_slug} err=${String(emailErr).slice(0, 300)}` })
            const custName = await getCustomerName(supabase, user_id)
            await notifyOwner(`ALERT Welcome email FAILED, ${plan_slug} ${custName}. Send manually.`)
          }
        })(),

        (async () => {
          const custName = await getCustomerName(supabase, user_id)
          await notifyOwner(`New ${plan_slug} membership${founderTag}, ${custName}`)
        })(),
      ])

      return NextResponse.json({ received: true })
    }
  }

  if (event.type === "payment_intent.succeeded") {
    const paymentIntent = event.data.object as Stripe.PaymentIntent & { invoice?: string | null }

    // Subscription invoices are already handled by invoice.payment_succeeded
    if (paymentIntent.invoice) {
      return NextResponse.json({ received: true })
    }
    // Typed payments (reschedule, gift_card, membership) already handled above
    if (paymentIntent.metadata?.type) {
      return NextResponse.json({ received: true })
    }

    const { data: booking, error: confirmError } = await supabase
      .from("bookings")
      .update({
        status: "confirmed",
        paid_at: new Date().toISOString(),
        stripe_charge_id: paymentIntent.latest_charge as string,
      })
      .eq("stripe_payment_intent_id", paymentIntent.id)
      .eq("status", "pending")
      .select(`
        id, user_id, bay_id, starts_at, ends_at,
        subtotal, tax, total, coupon_discount, membership_discount,
        coupon_id, gift_card_id, gift_card_applied,
        credit_hours_applied, credit_discount, grounds_crew_discount,
        bays(name),
        profiles!user_id(first_name, last_name, phone, sms_consent)
      `)
      .maybeSingle()

    // 23P01 is the bookings_no_overlap EXCLUDE constraint refusing to confirm
    // because the slot was taken while this customer was paying. The refusal
    // is the point: better one refunded charge than two groups standing in the
    // same bay. But it leaves them charged with no booking, which is only an
    // improvement if we actually unwind it, so refund in full immediately and
    // tell both sides. Returning 200 stops Stripe retrying something that can
    // never succeed.
    if (confirmError?.code === "23P01") {
      const { data: lost } = await supabase
        .from("bookings")
        .select(`
          id, user_id, starts_at, ends_at, total,
          bays(name),
          profiles!user_id(first_name, phone, sms_consent)
        `)
        .eq("stripe_payment_intent_id", paymentIntent.id)
        .eq("status", "pending")
        .maybeSingle()

      let refunded = false
      try {
        await getStripe().refunds.create({ payment_intent: paymentIntent.id })
        refunded = true
      } catch (err) {
        await logFailure(
          supabase,
          "booking-slot-taken-REFUND-FAILED",
          `pi=${paymentIntent.id} booking=${lost?.id ?? "?"} err=${String(err).slice(0, 200)}`,
          `URGENT: could not auto-refund ${paymentIntent.id}. The slot was taken while they paid, ` +
            `so they have no booking AND still have the charge. Refund this by hand in Stripe now.`,
        )
      }

      if (lost) {
        await supabase
          .from("bookings")
          .update({
            status: "cancelled",
            cancelled_at: new Date().toISOString(),
            ...(refunded ? { refund_amount: lost.total, refunded_at: new Date().toISOString() } : {}),
          })
          .eq("id", lost.id)
      }

      // A two-bay booking's second bay rides on this payment, which was just
      // refunded in full, so it is released too and named in the messages.
      const lostChildNames: string[] = []
      if (lost) {
        const { data: lostKids } = await supabase
          .from("bookings")
          .select("id, total, bays(name)")
          .eq("parent_booking_id", lost.id)
          .eq("status", "pending")
        for (const kid of (lostKids ?? []) as { id: string; total: number; bays: { name: string } | null }[]) {
          await supabase
            .from("bookings")
            .update({
              status: "cancelled",
              cancelled_at: new Date().toISOString(),
              ...(refunded ? { refund_amount: kid.total, refunded_at: new Date().toISOString() } : {}),
            })
            .eq("id", kid.id)
          if (kid.bays?.name) lostChildNames.push(kid.bays.name)
        }
      }

      const lostProfile = lost?.profiles as { first_name: string; phone: string | null; sms_consent: boolean } | null
      const lostBay = lost?.bays as { name: string } | null
      const when = lost
        ? new Date(lost.starts_at).toLocaleString("en-US", {
            weekday: "short", month: "short", day: "numeric",
            hour: "numeric", minute: "2-digit",
            timeZone: "America/Indiana/Indianapolis",
          })
        : "unknown time"

      await logFailure(
        supabase,
        "booking-slot-taken-while-paying",
        `pi=${paymentIntent.id} booking=${lost?.id ?? "?"} bay=${lostBay?.name ?? "?"} ` +
          `starts=${lost?.starts_at ?? "?"} refunded=${refunded}`,
        `${lostBay?.name ?? "A bay"} ${when} was taken while ${lostProfile?.first_name ?? "a customer"} ` +
          `was paying. Charge ${refunded ? "refunded automatically" : "NOT refunded, do it by hand"}. ` +
          `They have no booking, call them.`,
      )

      if (lost && lostBay && lostProfile) {
        const { data: { user: lostAuthUser } } = await supabase.auth.admin.getUserById(lost.user_id)

        // Losing one bay of a two-bay booking is the case this matters most in:
        // the rest of their reservation survived and the bare message does not
        // say so.
        const lostStillConfirmed = await getStillConfirmedBayNames(
          supabase, lost.user_id, lost.starts_at, lost.ends_at,
        )

        if (lostProfile.phone && lostProfile.sms_consent) {
          try {
            await sendBookingPaymentFailedSms({
              to: lostProfile.phone,
              firstName: lostProfile.first_name,
              bayName: bayLabel([lostBay.name, ...lostChildNames]),
              startsAt: new Date(lost.starts_at),
              stillConfirmedBayNames: lostStillConfirmed,
            })
          } catch (err) {
            await logFailure(supabase, "booking-slot-taken-sms-FAILED",
              `booking=${lost.id} err=${String(err).slice(0, 200)}`)
          }
        }

        if (lostAuthUser?.email) {
          try {
            await sendBookingPaymentFailedEmail({
              to: lostAuthUser.email,
              firstName: lostProfile.first_name,
              bayName: bayLabel([lostBay.name, ...lostChildNames]),
              startsAt: new Date(lost.starts_at),
              stillConfirmedBayNames: lostStillConfirmed,
            })
          } catch (err) {
            await logFailure(supabase, "booking-slot-taken-email-FAILED",
              `booking=${lost.id} err=${String(err).slice(0, 200)}`)
          }
        }
      }

      return NextResponse.json({ received: true })
    }

    // Any other database error is potentially transient, so hand Stripe a
    // non-2xx and let its retry schedule do the work rather than swallowing it.
    if (confirmError) {
      await logFailure(
        supabase,
        "booking-confirm-db-error",
        `pi=${paymentIntent.id} code=${confirmError.code} err=${confirmError.message.slice(0, 200)}`,
        `Booking confirm failed on a database error for ${paymentIntent.id}. Stripe will retry.`,
      )
      return NextResponse.json({ error: "confirm failed" }, { status: 500 })
    }

    if (!booking) {
      // Two different situations reach this branch now. A Stripe retry for a
      // payment already processed is expected and harmless: the row exists,
      // it is simply no longer pending, and exiting here is exactly what
      // stops the duplicate side-effects. A payment intent with no booking
      // row at all is the real error worth shouting about.
      const { data: existing } = await supabase
        .from("bookings")
        .select("id, status")
        .eq("stripe_payment_intent_id", paymentIntent.id)
        .maybeSingle()

      if (existing) {
        console.log(
          "Duplicate Stripe delivery for already-processed payment intent, skipping",
          paymentIntent.id,
          existing.status,
        )
      } else {
        console.error("Booking not found for payment intent", paymentIntent.id)
      }
      return NextResponse.json({ received: true })
    }

    const profile = booking.profiles as { first_name: string; last_name: string; phone: string | null; sms_consent: boolean } | null
    const bay = booking.bays as { name: string } | null

    // Two-bay booking: the second bay rides on this same payment. Confirm it,
    // and make every message below name both bays and the combined amount.
    // A no-op for every single-bay booking. See lib/bookings/group.ts.
    const group = await confirmGroupChildren(supabase, booking, paymentIntent.id)
    const groupBayLabel = bay ? bayLabel([bay.name, ...group.childBayNames]) : ""
    const b = booking as typeof booking & {
      subtotal: number; tax: number; total: number
      coupon_discount: number; membership_discount: number; gift_card_applied: number
      credit_hours_applied: number; credit_discount: number; grounds_crew_discount: number
    }

    // Record coupon use
    if (booking.coupon_id) {
      await supabase.from("coupon_uses").insert({
        coupon_id: booking.coupon_id,
        user_id: booking.user_id,
        booking_id: booking.id,
      })
    }

    // Deduct gift card balance
    if (booking.gift_card_id && booking.gift_card_applied > 0) {
      const { data: giftCard } = await supabase
        .from("gift_cards")
        .select("balance")
        .eq("id", booking.gift_card_id)
        .single()

      if (giftCard) {
        const newBalance = Number(giftCard.balance) - Number(booking.gift_card_applied)
        await supabase
          .from("gift_cards")
          .update({ balance: newBalance, active: newBalance > 0 })
          .eq("id", booking.gift_card_id)

        await supabase.from("gift_card_transactions").insert({
          gift_card_id: booking.gift_card_id,
          booking_id: booking.id,
          amount: -Number(booking.gift_card_applied),
          balance_after: newBalance,
        })
      }
    }

    // Deduct hour credits (idempotent: webhook retries are guarded inside)
    if (Number(b.credit_hours_applied) > 0) {
      await consumeHourCredits(supabase, booking.user_id, booking.id, Number(b.credit_hours_applied))
    }

    // Send confirmation SMS: access code will be sent separately 15 min before session
    if (profile?.phone && profile.sms_consent && bay) {
      try {
        await sendBookingConfirmation({ messReminder: await messReminderFor(supabase, booking.id),
          to: profile.phone,
          firstName: profile.first_name,
          bayName: groupBayLabel,
          startsAt: new Date(booking.starts_at),
          endsAt: new Date(booking.ends_at),
        })
        await logEvent(supabase, "booking-confirmation-sms-sent", `booking=${booking.id} to=${profile.phone}`)
      } catch (smsError) {
        await logFailure(supabase, "booking-confirmation-sms-FAILED",
          `booking=${booking.id} to=${profile.phone} err=${String(smsError).slice(0, 200)}`)
      }
    }

    // Send confirmation email with receipt
    const { data: { user: authUser } } = await supabase.auth.admin.getUserById(booking.user_id)
    if (authUser?.email && bay && profile) {
      try {
        await sendBookingConfirmationEmail({ messReminder: await messReminderFor(supabase, booking.id),
          to: authUser.email,
          firstName: profile.first_name,
          bayName: groupBayLabel,
          startsAt: new Date(booking.starts_at),
          endsAt: new Date(booking.ends_at),
          subtotal: Number(b.subtotal ?? 0) + group.childSubtotal,
          membershipDiscount: Number(b.membership_discount ?? 0) + group.childMembershipDiscount,
          couponDiscount: Number(b.coupon_discount ?? 0),
          tax: Number(b.tax ?? 0),
          giftCardApplied: Number(b.gift_card_applied ?? 0),
          total: Number(b.total ?? 0) + group.childTotal,
          hourCreditDiscount: Number(b.credit_discount ?? 0) + Number(b.grounds_crew_discount ?? 0),
        })
        await logEvent(supabase, "booking-confirmation-email-sent", `booking=${booking.id} to=${authUser.email}`)
      } catch (emailError) {
        await logFailure(supabase, "booking-confirmation-email-FAILED",
          `booking=${booking.id} to=${authUser.email} err=${String(emailError).slice(0, 200)}`)
      }
    }

    // Every branch here logs, including the skips. On 2026-09-11 a real
    // customer booking produced no owner notification and there was no way to
    // tell whether this gate had been false or notifyOwner had failed
    // silently, because only the success case sent anything and nothing at
    // all was recorded. Owner is unreachable is a customer-arrival problem,
    // so "we chose not to send" has to be as visible as "we tried and failed".
    const notifyNewBookings = await getAdminSetting(supabase, "notify_new_bookings")
    if (profile && bay && notifyNewBookings) {
      const durationMinutes = Math.round((new Date(booking.ends_at).getTime() - new Date(booking.starts_at).getTime()) / 60000)
      await notifyOwner(
        `New booking: ${profile.first_name} ${profile.last_name}, ${groupBayLabel}, ` +
        `${new Date(booking.starts_at).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Indiana/Indianapolis" })}, ` +
        `${formatDuration(durationMinutes)}, $${(Number(b.total ?? 0) + group.childTotal).toFixed(2)}`
      )
    } else {
      await logEvent(supabase, "owner-booking-notify-SKIPPED",
        `booking=${booking.id} profile=${!!profile} bay=${!!bay} setting=${notifyNewBookings}`)
    }

    // If booking starts within 15 minutes, generate + send the access code
    // immediately (CRITICAL path). grantBayAccess() never actually uses
    // `phone` internally - generation was only ever gated on sms_consent by
    // accident in this caller, which meant a customer who declined texting
    // got no door code through ANY channel. Generation now always runs for
    // any confirmed booking with a bay; only the delivery channel depends on
    // consent - SMS if they have a phone and consented, email otherwise.
    const minutesUntilStart = (new Date(booking.starts_at).getTime() - Date.now()) / 60000
    if (minutesUntilStart <= 15 && bay) {
      const smsEligible = !!(profile?.phone && profile.sms_consent)
      try {
        const { pinCode, userId, accessPolicyId, scheduleId } = await grantBayAccess({
          bookingId: booking.id,
          firstName: profile?.first_name ?? "Customer",
          lastName:  profile?.last_name ?? undefined,
          phone:     profile?.phone ?? "",
          bayName:   bay.name,
          startsAt:  new Date(booking.starts_at),
          endsAt:    new Date(booking.ends_at),
        })
        await supabase.from("bookings").update({ access_code: pinCode }).eq("id", booking.id)
        if (smsEligible) {
          await sendAccessCodeReminder({ messReminder: await messReminderFor(supabase, booking.id),
            to: profile!.phone!,
            firstName: profile!.first_name,
            bayName: groupBayLabel,
            accessCode: pinCode,
            startsAt: new Date(booking.starts_at),
          })
        } else if (authUser?.email) {
          await sendAccessCodeEmail({ messReminder: await messReminderFor(supabase, booking.id),
            to: authUser.email,
            firstName: profile?.first_name ?? "there",
            bayName: groupBayLabel,
            accessCode: pinCode,
            startsAt: new Date(booking.starts_at),
          })
        }
        await supabase.from("bookings").update({
          reminder_sent_at: new Date().toISOString(),
          access_sent_at: new Date().toISOString(),
          unifi_visitor_id: userId,
          unifi_access_policy_id: accessPolicyId,
          unifi_schedule_id: scheduleId,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any).eq("id", booking.id)
        await logEvent(supabase, "access-code-sent-immediate",
          `booking=${booking.id} channel=${smsEligible ? "sms" : "email"} to=${smsEligible ? profile!.phone : authUser?.email} starts_in_min=${minutesUntilStart.toFixed(1)}`)
      } catch (err) {
        await logFailure(supabase, "access-code-IMMEDIATE-FAILED",
          `booking=${booking.id} starts_in_min=${minutesUntilStart.toFixed(1)} err=${String(err).slice(0, 200)}`,
          `ALERT Access code FAILED, booking=${booking.id} session starts in ${minutesUntilStart.toFixed(0)}min. Customer may be locked out. CALL THEM.`)
      }
    }
  }

  if (event.type === "payment_intent.payment_failed") {
    const pi = event.data.object as Stripe.PaymentIntent
    const piType = pi.metadata?.type
    const amount = ((pi.amount ?? 0) / 100).toFixed(2)
    const errMsg = pi.last_payment_error?.message ?? "no error message"

    if (piType === "membership") {
      const { user_id, plan_slug } = pi.metadata
      const custName = user_id ? await getCustomerName(supabase, user_id) : "unknown customer"
      await logFailure(supabase, "membership-payment-FAILED",
        `pi=${pi.id} user=${user_id} plan=${plan_slug} amount=$${amount} err=${errMsg}`,
        `ALERT Membership purchase FAILED, ${plan_slug ?? "?"} attempt by ${custName} $${amount}. Reason: ${errMsg}. Consider reaching out.`)
    } else if (piType === "league") {
      // Weekly league charge (lib/league/charges.ts). The charge job already
      // texted the payer and alerted Jerrod; this only leaves a trail.
      await logEvent(supabase, "league-charge-payment-failed-webhook", `pi=${pi.id} amount=$${amount} err=${errMsg}`)
    } else if (piType === "hour_pack") {
      // The customer is still on the payment form and can retry; just leave a trail.
      await logEvent(supabase, "hour-pack-payment-failed", `pi=${pi.id} amount=$${amount} err=${errMsg}`)
    } else if (piType === "gift_card") {
      const { recipientEmail, senderName } = pi.metadata
      await logFailure(supabase, "gift-card-payment-FAILED",
        `pi=${pi.id} to=${recipientEmail ?? "?"} from=${senderName ?? "?"} amount=$${amount} err=${errMsg}`,
        `ALERT Gift card purchase FAILED, ${senderName ?? "?"} tried $${amount} for ${recipientEmail ?? "?"}. Reason: ${errMsg}`)
    } else {
      // Booking: a declined card leaves the hold in place (2026-11-13). The
      // customer is still on the payment form, which tells them the bay is
      // held and to try another card. Until then this branch cancelled the
      // booking within a second of the decline, while the form stayed open:
      // a retry that worked charged for a released slot, and anyone declined
      // had to start over from the time grid (one customer went round seven
      // times over two days). If they never pay, the hold lapses at
      // PENDING_HOLD_MINUTES and /api/cron/cancel-stale releases it and sends
      // the "payment didn't go through" text and email, so nothing is sent
      // to the customer here.
      const { data: heldBooking } = await supabase
        .from("bookings")
        .select("id, user_id, profiles!user_id(first_name)")
        .eq("stripe_payment_intent_id", pi.id)
        .eq("status", "pending")
        .maybeSingle()

      const heldName = (heldBooking?.profiles as { first_name: string } | null)?.first_name
        ?? (heldBooking ? `user=${heldBooking.user_id}` : "unknown customer")
      await logFailure(supabase, "booking-payment-FAILED",
        `pi=${pi.id} booking=${heldBooking?.id ?? "?"} amount=$${amount} err=${errMsg} hold=kept`,
        `ALERT Booking payment FAILED, ${heldName} $${amount}. Reason: ${errMsg}. Their hold is kept so they can try another card; it releases on its own if they don't pay.`)
    }
  }

  // Membership signup: create the membership record on first successful invoice payment
  // invoice.payment_succeeded: observational only.
  // Membership creation is owned by payment_intent.succeeded. Renewals extend current_period_end
  // via customer.subscription.updated. We log here for an audit trail.
  if (event.type === "invoice.payment_succeeded") {
    const invoice = event.data.object as Stripe.Invoice & { billing_reason?: string; subscription?: string; customer?: string; amount_paid?: number }
    const parentSub = (invoice as { parent?: { subscription_details?: { subscription?: string | { id: string } } | null } | null }).parent?.subscription_details?.subscription
    const subId = (invoice.subscription as string | undefined) ?? (typeof parentSub === "string" ? parentSub : parentSub?.id)
    const custId = invoice.customer as string | undefined
    const amount = ((invoice.amount_paid ?? 0) / 100).toFixed(2)
    let userInfo = "unknown"
    // Try subscription ID first, fall back to customer ID if not found
    {
      type MemberRow = { user_id?: string; plan_type?: string; profiles?: { first_name?: string; last_name?: string } | null } | null
      let mm: MemberRow = null
      if (subId) {
        const { data } = await supabase
          .from("memberships")
          .select("user_id, plan_type, profiles(first_name, last_name)")
          .eq("stripe_subscription_id", subId)
          .maybeSingle()
        mm = data as MemberRow
      }
      if (!mm?.user_id && custId) {
        const { data } = await supabase
          .from("memberships")
          .select("user_id, plan_type, profiles(first_name, last_name)")
          .eq("stripe_customer_id", custId)
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle()
        mm = data as MemberRow
      }
      if (mm?.user_id) {
        const name = [mm.profiles?.first_name, mm.profiles?.last_name].filter(Boolean).join(" ") || mm.user_id
        userInfo = `${mm.plan_type ?? "?"} – ${name}`
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any).from("admin_logs").insert({
      event: `invoice-paid-${invoice.billing_reason ?? "unknown"}`,
      detail: `${userInfo} sub=${subId ?? "?"} amount=$${amount}`,
    })
    if (invoice.billing_reason === "subscription_cycle") {
      await notifyOwner(`Renewal succeeded, ${userInfo} $${amount}.`)
    }
    // Eagle's 2 free hours land with the 3rd monthly payment.
    if (subId && (invoice.amount_paid ?? 0) > 0) {
      try {
        await maybeGrantEagleHours(supabase, getStripe(), { subscriptionId: subId, now: new Date() })
      } catch (err) {
        await logFailure(supabase, "eagle-hours-check-FAILED",
          `sub=${subId} err=${String(err).slice(0, 200)}`,
          `ALERT Eagle 3rd-month hours check failed, ${userInfo}. Check whether they're owed 2 free hours.`)
      }
    }
  }

  // Renewal failures: alert immediately so we don't find out from a customer
  if (event.type === "invoice.payment_failed") {
    const invoice = event.data.object as Stripe.Invoice & { subscription?: string; customer?: string; amount_due?: number; attempt_count?: number; next_payment_attempt?: number }
    const subId = invoice.subscription as string | undefined
    const custId = invoice.customer as string | undefined
    const amountDue = ((invoice.amount_due ?? 0) / 100).toFixed(2)
    const nextAttempt = invoice.next_payment_attempt ? new Date(invoice.next_payment_attempt * 1000).toISOString().slice(0, 16) : "none"

    let userInfo = "unknown"
    {
      type MemberRow = { user_id?: string; plan_type?: string; profiles?: { first_name?: string; last_name?: string } | null } | null
      let mm: MemberRow = null
      if (subId) {
        const { data } = await supabase
          .from("memberships")
          .select("user_id, plan_type, profiles(first_name, last_name)")
          .eq("stripe_subscription_id", subId)
          .maybeSingle()
        mm = data as MemberRow
      }
      if (!mm?.user_id && custId) {
        const { data } = await supabase
          .from("memberships")
          .select("user_id, plan_type, profiles(first_name, last_name)")
          .eq("stripe_customer_id", custId)
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle()
        mm = data as MemberRow
      }
      if (mm?.user_id) {
        const name = [mm.profiles?.first_name, mm.profiles?.last_name].filter(Boolean).join(" ") || mm.user_id
        userInfo = `${mm.plan_type ?? "?"} – ${name}`
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any).from("admin_logs").insert({
      event: "invoice-payment-FAILED",
      detail: `${userInfo} sub=${subId ?? "?"} amount=$${amountDue} attempt=${invoice.attempt_count ?? 0} next=${nextAttempt}`,
    })
    await notifyOwner(`ALERT Renewal charge FAILED, ${userInfo} $${amountDue} (attempt ${invoice.attempt_count ?? "?"}). Stripe will retry ${nextAttempt}.`)
  }

  // Subscription status changes (renewals, cancellations, recoveries)
  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const sub = event.data.object as Stripe.Subscription & { current_period_end?: number }
    // "trialing" covers both the standard 30-day deferred-billing window every
    // new membership gets (see payment_intent.succeeded handler above) and a
    // redeemed giveaway code's longer free period - either way the member is
    // fully active, not cancelled. Missing this case used to mis-map any
    // in-trial update event straight to "cancelled" (found 2026-09-03).
    const newStatus = sub.status === "active" ? "active"
      : sub.status === "trialing" ? "active"
      : sub.status === "canceled" ? "cancelled"
      : sub.status === "past_due" ? "past_due"
      : sub.status === "unpaid" ? "past_due"
      : "cancelled"

    const periodEnd = sub.current_period_end
      ?? (sub.items?.data?.[0] as { current_period_end?: number } | undefined)?.current_period_end

    // Look up current state BEFORE we update, so we know what changed
    const { data: existing } = await supabase
      .from("memberships")
      .select("user_id, plan_type, status, founder_number, cancellation_requested_at")
      .eq("stripe_subscription_id", sub.id)
      .maybeSingle()
    const prev = existing as {
      user_id?: string
      plan_type?: string
      status?: string
      founder_number?: number | null
      cancellation_requested_at?: string | null
    } | null
    const prevStatus = prev?.status
    const userId = prev?.user_id ?? "unknown"
    const planType = prev?.plan_type ?? "unknown"

    await supabase
      .from("memberships")
      .update({
        status: newStatus,
        current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
        cancelled_at: sub.canceled_at
          ? new Date(sub.canceled_at * 1000).toISOString()
          : null,
      })
      .eq("stripe_subscription_id", sub.id)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any).from("admin_logs").insert({
      event: `subscription-${event.type === "customer.subscription.deleted" ? "deleted" : "updated"}`,
      detail: `sub=${sub.id} user=${userId} plan=${planType} status=${prevStatus ?? "?"} -> ${newStatus}`,
    })

    // Alert ONLY when transitioning into a problem state (avoid repeat-alerts on every Stripe update)
    if (newStatus === "past_due" && prevStatus !== "past_due") {
      const custName = await getCustomerName(supabase, userId)
      await notifyOwner(`ALERT Subscription PAST DUE, ${planType} ${custName}. Card declined on renewal. Stripe is dunning.`)

      if (userId !== "unknown") {
        const { data: pastDueProfile } = await supabase
          .from("profiles")
          .select("first_name, phone, sms_consent")
          .eq("id", userId)
          .maybeSingle()
        const pdProfile = pastDueProfile as { first_name: string; phone: string | null; sms_consent: boolean } | null
        const planDisplayName = PLAN_DISPLAY_NAMES[planType] ?? planType

        if (pdProfile?.phone && pdProfile.sms_consent) {
          try {
            await sendSubscriptionPastDueSms({ to: pdProfile.phone, firstName: pdProfile.first_name, planDisplayName })
          } catch (err) {
            await logFailure(supabase, "subscription-past-due-sms-FAILED",
              `user=${userId} to=${pdProfile.phone} err=${String(err).slice(0, 200)}`)
          }
        }

        const { data: { user: pastDueAuthUser } } = await supabase.auth.admin.getUserById(userId)
        if (pastDueAuthUser?.email && pdProfile) {
          try {
            await sendSubscriptionPastDueEmail({ to: pastDueAuthUser.email, firstName: pdProfile.first_name, planDisplayName })
          } catch (err) {
            await logFailure(supabase, "subscription-past-due-email-FAILED",
              `user=${userId} to=${pastDueAuthUser.email} err=${String(err).slice(0, 200)}`)
          }
        }
      }
    } else if (newStatus === "cancelled" && prevStatus !== "cancelled") {
      // Two very different endings arrive through this same branch, and they
      // need different words. A member who chose to cancel already got
      // sendCancellationConfirmation from the self-service flow, and telling
      // them "we couldn't process your renewal" would be both wrong and
      // embarrassing. Stripe's own cancellation_details.reason is the
      // authority; cancellation_requested_at is the fallback for anything
      // cancelled before that field was populated (or cancelled from the
      // Stripe dashboard by hand).
      const cancelReason = (sub as { cancellation_details?: { reason?: string | null } }).cancellation_details?.reason ?? null
      const memberChoseToCancel = cancelReason === "cancellation_requested" || prev?.cancellation_requested_at != null

      const custName = await getCustomerName(supabase, userId)
      await notifyOwner(
        memberChoseToCancel
          ? `Subscription ENDED (member cancelled), ${planType} ${custName}. Their scheduled cancellation has now taken effect.`
          : `ALERT Subscription CANCELLED, ${planType} ${custName}. Stripe exhausted its retries, not a member request. Cancellation notice sent.`
      )

      // Only the involuntary ending gets the "we couldn't process the renewal"
      // notice. The voluntary one was already acknowledged at request time.
      if (!memberChoseToCancel && userId !== "unknown") {
        const { data: cancelledProfile } = await supabase
          .from("profiles")
          .select("first_name, phone, sms_consent")
          .eq("id", userId)
          .maybeSingle()
        const cProfile = cancelledProfile as { first_name: string; phone: string | null; sms_consent: boolean } | null
        const planDisplayName = PLAN_DISPLAY_NAMES[planType] ?? planType
        const isFounder = planType === "founder"
        const founderNumber = prev?.founder_number ?? null

        if (cProfile?.phone && cProfile.sms_consent) {
          try {
            await sendSubscriptionCancelledSms({
              to: cProfile.phone, firstName: cProfile.first_name, planDisplayName, isFounder,
            })
          } catch (err) {
            await logFailure(supabase, "subscription-cancelled-sms-FAILED",
              `user=${userId} to=${cProfile.phone} err=${String(err).slice(0, 200)}`)
          }
        }

        const { data: { user: cancelledAuthUser } } = await supabase.auth.admin.getUserById(userId)
        if (cancelledAuthUser?.email && cProfile) {
          try {
            await sendSubscriptionCancelledEmail({
              to: cancelledAuthUser.email, firstName: cProfile.first_name,
              planDisplayName, isFounder, founderNumber,
            })
          } catch (err) {
            await logFailure(supabase, "subscription-cancelled-email-FAILED",
              `user=${userId} to=${cancelledAuthUser.email} err=${String(err).slice(0, 200)}`)
          }
        }
      }
    } else if (newStatus === "active" && prevStatus === "past_due") {
      const custName = await getCustomerName(supabase, userId)
      await notifyOwner(`Sub RECOVERED, ${planType} ${custName} back to active.`)
    }
  }

  // Gift card purchase: backup in case success page wasn't reached
  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session
    if (session.metadata?.type === "gift_card" && session.payment_status === "paid") {
      const { recipientName, recipientEmail, senderName, amountCents } = session.metadata
      const stripePaymentId = session.payment_intent as string
      const amount = parseInt(amountCents) / 100

      const { data: existing } = await supabase
        .from("gift_cards").select("id").eq("stripe_payment_id", stripePaymentId).single()

      if (!existing) {
        const code = generateGiftCardCode()
        await supabase.from("gift_cards").insert({
          code, original_amount: amount, balance: amount, active: true,
          recipient_name: recipientName, recipient_email: recipientEmail,
          purchased_by: senderName, stripe_payment_id: stripePaymentId,
        })
        try {
          await sendGiftCardEmail({ recipientEmail, recipientName, senderName, code, amount })
        } catch (err) {
          console.error("Gift card email failed (webhook)", err)
        }
      }
    }
  }

  // A customer confirmed adding a new card (account page "Add a card" flow,
  // or any future setup-intent entry point). Stripe attaches the payment
  // method to the customer automatically on confirmation, but never makes
  // it the customer's default for subscription renewals unless told to -
  // without this, a member fixing a declined card here would still have
  // Stripe's dunning retry hit the OLD card.
  if (event.type === "setup_intent.succeeded") {
    const setupIntent = event.data.object as Stripe.SetupIntent
    const customerId = typeof setupIntent.customer === "string" ? setupIntent.customer : setupIntent.customer?.id
    const paymentMethodId = typeof setupIntent.payment_method === "string" ? setupIntent.payment_method : setupIntent.payment_method?.id

    if (customerId && paymentMethodId) {
      try {
        await getStripe().customers.update(customerId, {
          invoice_settings: { default_payment_method: paymentMethodId },
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from("admin_logs").insert({
          event: "default-payment-method-updated",
          detail: `customer=${customerId} pm=${paymentMethodId} setup_intent=${setupIntent.id}`,
        })
      } catch (err) {
        await logFailure(supabase, "default-payment-method-update-FAILED",
          `customer=${customerId} pm=${paymentMethodId} err=${String(err).slice(0, 200)}`)
      }
    }
  }

  return NextResponse.json({ received: true })
}
