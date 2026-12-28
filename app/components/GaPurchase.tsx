"use client"

import { useEffect } from "react"

// Tells Google Analytics a real sale happened, as a GA4 "purchase" event.
// Google Ads imports that event as its conversion, so the ads are judged on
// paid bookings and sales, not on people who opened a page. Before this, the
// only Ads conversion was "someone loaded /join" (found 2026-12-28 after
// $220 of spend), which told Google nothing about money.
//
// Only render this on a page the server has already checked: a booking that
// belongs to the signed-in customer, or a Stripe PaymentIntent that succeeded.
// It fires once per transaction per browser (localStorage), and GA4 also drops
// a repeat purchase with the same transaction_id, so a reload or a bookmarked
// confirmation page does not count the sale twice.

type Props = {
  transactionId: string
  value: number
  itemName: string
  itemCategory: "booking" | "hour_pack" | "gift_card"
}

type DataLayerWindow = { dataLayer?: unknown[] }

export function GaPurchase({ transactionId, value, itemName, itemCategory }: Props) {
  useEffect(() => {
    const key = `ga_purchase_${transactionId}`
    try {
      if (window.localStorage.getItem(key)) return
    } catch {
      // Private mode can block storage. GA4's transaction_id dedupe still applies.
    }

    // Same queue the Google tag reads. Pushing before the tag has loaded is
    // fine: gtag.js replays the queue when it starts.
    const w = window as unknown as DataLayerWindow
    w.dataLayer = w.dataLayer || []
    // gtag.js only accepts the Arguments object, not a plain array.
    const gtag = function () {
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer!.push(arguments)
    } as (...args: unknown[]) => void
    gtag("event", "purchase", {
      transaction_id: transactionId,
      value: Math.round(value * 100) / 100,
      currency: "USD",
      items: [{ item_id: itemCategory, item_name: itemName, item_category: itemCategory, price: value, quantity: 1 }],
    })

    try {
      window.localStorage.setItem(key, String(Date.now()))
    } catch {
      // See above.
    }
  }, [transactionId, value, itemName, itemCategory])

  return null
}
