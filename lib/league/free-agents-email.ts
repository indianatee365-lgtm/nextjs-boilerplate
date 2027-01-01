import { sendFounderMessage } from "@/lib/resend/email"
import { captainSignupUrl, teePrefLabel, type FreeAgent } from "@/lib/league/free-agents"
import { SEASON, firstNight, weekdayDay } from "@/lib/league/season"

const firstName = (name: string) => name.trim().split(/\s+/)[0] || "there"

/** Emails both players about the pairing. Returns how many emails went out. */
export async function emailPairing(captain: FreeAgent, partner: FreeAgent): Promise<number> {
  let sent = 0
  const phone = (p: FreeAgent) => (p.phone ? ` (${p.phone})` : "")
  if (captain.email) {
    await sendFounderMessage({
      to: captain.email,
      firstName: firstName(captain.name),
      subject: "You have a league partner",
      heading: "You have a Thursday Night League partner",
      paragraphs: [
        `You're paired with ${partner.name}${phone(partner)}. Say hello!`,
        `You're the captain, so the last step is yours: sign up the team using the button below. ${firstName(partner.name)} is already filled in as your partner and gets an invite link to accept.`,
        "Nothing is charged until your team is confirmed.",
      ],
      ctaText: "Sign up our team",
      ctaUrl: captainSignupUrl(partner),
      kind: "league-free-agent-paired",
    })
    sent++
  }
  if (partner.email) {
    await sendFounderMessage({
      to: partner.email,
      firstName: firstName(partner.name),
      subject: "You have a league partner",
      heading: "You have a Thursday Night League partner",
      paragraphs: [
        `You're paired with ${captain.name}${phone(captain)}. Say hello!`,
        `${firstName(captain.name)} is signing up the team, and you'll get an invite link to accept. You'll need a Tee365 account, and a card on file unless your captain is paying for both of you.`,
        "Nothing is charged until your team is confirmed.",
      ],
      kind: "league-free-agent-paired",
    })
    sent++
  }
  return sent
}

/**
 * Confirms a player is on the free agent list (2026-12-15: the first online
 * free agent got only the on-screen note). Sent when they join on /league,
 * when Jerrod adds them on /admin/league with an email, or from the admin
 * "Email confirmation" button.
 */
export async function emailFreeAgentWelcome(agent: Pick<FreeAgent, "name" | "email" | "tee_pref">): Promise<boolean> {
  if (!agent.email) return false
  const tee = agent.tee_pref && agent.tee_pref !== "either" ? ` for the ${teePrefLabel(agent.tee_pref)} tee time` : ""
  await sendFounderMessage({
    to: agent.email,
    firstName: firstName(agent.name),
    subject: "You're on the league free agent list",
    heading: "You're on the free agent list",
    paragraphs: [
      `Thanks for signing up for the Thursday Night League. You're on the free agent list${tee}.`,
      "We'll do our best to pair you with a player at a similar level. When we find a match, we'll email you both with their name and the next step.",
      `Nothing is charged until your team is confirmed. Signup closes ${weekdayDay(SEASON.signupClosesOn)}, and the league starts ${weekdayDay(firstNight)}.`,
      "Know someone who'd like to play? Send them to tee365.org/league and you can sign up together as a team.",
    ],
    ctaText: "League details",
    ctaUrl: "https://tee365.org/league",
    kind: "league-free-agent-welcome",
  })
  return true
}
