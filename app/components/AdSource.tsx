"use client"

import { useEffect } from "react"
import { AD_SOURCE_COOKIE, AD_SOURCE_DAYS, AD_PARAMS } from "@/lib/attribution-shared"

// Remembers which ad link a visitor arrived from, so a later booking or sale
// can be credited to Google Ads, Facebook/Instagram or TikTok (see
// lib/attribution.ts and /admin/ad-returns). The ad platforms add a click id
// to the link (gclid, fbclid, ttclid) and our own ad links can carry utm_*
// tags. Only a visit that arrives with one of those overwrites the cookie
// (last ad click wins), so browsing around the site afterwards keeps it.
// Never throws: a broken cookie must never break a page.
export function AdSource() {
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      const found: Record<string, string> = {}
      for (const key of AD_PARAMS) {
        const v = params.get(key)
        if (v) found[key] = v.slice(0, 200)
      }
      if (Object.keys(found).length === 0) return

      let referrer = ""
      try {
        referrer = document.referrer ? new URL(document.referrer).hostname : ""
      } catch {
        // Ignore an unreadable referrer.
      }
      const value = encodeURIComponent(
        JSON.stringify({ ...found, landing: window.location.pathname.slice(0, 100), ref: referrer.slice(0, 100), at: new Date().toISOString() }),
      )
      if (value.length > 3000) return
      const secure = window.location.protocol === "https:" ? "; Secure" : ""
      document.cookie = `${AD_SOURCE_COOKIE}=${value}; Max-Age=${AD_SOURCE_DAYS * 24 * 60 * 60}; Path=/; SameSite=Lax${secure}`
    } catch {
      // Never let tracking break the site.
    }
  }, [])

  return null
}
