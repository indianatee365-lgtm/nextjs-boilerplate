import { redirect } from "next/navigation"

// Replaced 2026-12-03 by Admin > Campaigns (lib/campaigns): sales now have
// dates, turn themselves off, and reach the site, checkout and phone together.
// The promo_discounts table is no longer read by checkout.
export default function AdminDiscountsPage() {
  redirect("/admin/campaigns")
}
