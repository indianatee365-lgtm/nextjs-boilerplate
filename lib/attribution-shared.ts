// Shared by the browser (app/components/AdSource.tsx) and the server
// (lib/attribution.ts). No server-only imports here.

export const AD_SOURCE_COOKIE = "t365_src"
// Matches Google Ads' default 90-day click window.
export const AD_SOURCE_DAYS = 90

export const AD_PARAMS = [
  "gclid", "gbraid", "wbraid", // Google Ads (gbraid/wbraid on iPhone)
  "fbclid", // Facebook / Instagram (also added to organic post links, see classify)
  "ttclid", // TikTok ads
  "utm_source", "utm_medium", "utm_campaign", "utm_content",
] as const
