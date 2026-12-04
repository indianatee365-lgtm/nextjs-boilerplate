import { describeSale, endsWord, type CampaignRow } from "./rules"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"

/**
 * Default announcement copy for a campaign (Jerrod 2026-12-03: draft both an
 * email and a text for his yes; nothing sends on its own). He can edit either
 * before sending. No em dashes, plain words.
 */
function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

export function linkFor(c: Pick<CampaignRow, "link_path">): string {
  return `tee365.org${c.link_path || "/book"}`
}

export function announceEmail(c: CampaignRow): { subject: string; body: string } {
  const lines = c.kind === "sale" ? describeSale(c, HOUR_PACKS) : []
  const what = c.band_title || c.banner_text || c.name
  const subject = `${c.name}: ${what}`.slice(0, 120)
  const body = [
    c.band_body || (c.kind === "sale" ? `Our ${c.name} is on now at Tee365.` : what),
    "",
    ...lines.map((l) => `- ${cap(l)}`),
    ...(lines.length ? [""] : []),
    `It runs through ${endsWord(c.ends_at)}.`,
    "",
    `Get it at https://${linkFor(c)}`,
    "",
    "See you on the course,",
    "Tee365",
  ].join("\n")
  return { subject, body }
}

export function reminderEmail(c: CampaignRow): { subject: string; body: string } {
  const lines = c.kind === "sale" ? describeSale(c, HOUR_PACKS) : []
  return {
    subject: `Last chance: ${c.name} ends ${endsWord(c.ends_at)}`.slice(0, 120),
    body: [
      `Quick reminder: our ${c.name} ends ${endsWord(c.ends_at)}.`,
      "",
      ...lines.map((l) => `- ${cap(l)}`),
      ...(lines.length ? [""] : []),
      `Get it at https://${linkFor(c)}`,
      "",
      "Tee365",
    ].join("\n"),
  }
}

export function announceSms(c: CampaignRow): string {
  const lines = c.kind === "sale" ? describeSale(c, HOUR_PACKS) : []
  const what = lines.length ? lines.map(cap).join(". ") : (c.banner_text || c.name)
  return `⛳ Tee365 ${c.name}: ${what}. Ends ${endsWord(c.ends_at)}. ${linkFor(c)}\nReply STOP to opt out.`
}

export function reminderSms(c: CampaignRow): string {
  return `⛳ Tee365: last chance, our ${c.name} ends ${endsWord(c.ends_at)}. ${linkFor(c)}\nReply STOP to opt out.`
}
