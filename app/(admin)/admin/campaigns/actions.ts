"use server"

import { redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { after } from "next/server"
import { requireAdmin } from "@/lib/admin/guard"
import { logEvent } from "@/lib/observability/notify"
import { easternWallToUtc } from "@/lib/events"
import { syncPhoneAgent } from "@/lib/campaigns/phone"
import { sendGroupMessage } from "../sms/actions"
import { guardIssues } from "@/lib/campaigns/guard"
import type { BayMode, CampaignRow, SaleSettings } from "@/lib/campaigns/rules"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

function refreshEverywhere() {
  for (const p of ["/", "/book", "/gift-cards", "/hour-packs", "/admin/campaigns"]) revalidatePath(p)
  revalidatePath("/", "layout")
  // Phone agent picks up the change now instead of at the next 15-minute refresh.
  after(async () => { await syncPhoneAgent() })
}

function str(fd: FormData, k: string): string {
  return String(fd.get(k) ?? "").trim()
}
function num(fd: FormData, k: string): number | null {
  const v = str(fd, k)
  if (v === "") return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
function days(fd: FormData, k: string): number[] {
  return fd.getAll(k).map((v) => Number(v)).filter((n) => n >= 0 && n <= 6).sort()
}
function dateKey(fd: FormData, k: string): string | null {
  const v = str(fd, k)
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null
}
function when(fd: FormData, dk: string, tk: string, fallbackMinutes: number): Date {
  const d = dateKey(fd, dk)
  if (!d) throw new Error(`Pick a date for ${dk.replace("_", " ")}`)
  const t = str(fd, tk)
  const m = /^(\d{1,2}):(\d{2})$/.exec(t)
  return easternWallToUtc(d, m ? Number(m[1]) * 60 + Number(m[2]) : fallbackMinutes)
}

function parseSale(fd: FormData): SaleSettings {
  const audience = str(fd, "audience")
  const s: SaleSettings = {
    audience: (["everyone", "members", "new", "lapsed"].includes(audience) ? audience : "everyone") as SaleSettings["audience"],
    lapsedDays: num(fd, "lapsed_days"),
    code: str(fd, "code").toUpperCase() || null,
    perCustomerLimit: num(fd, "per_customer_limit"),
    totalLimit: num(fd, "total_limit"),
  }
  s.bay = {
    on: fd.get("bay_on") === "on",
    mode: (str(fd, "bay_mode") || "percent") as BayMode,
    value: num(fd, "bay_value") ?? 0,
    buyHours: num(fd, "bay_buy") ?? undefined,
    freeHours: num(fd, "bay_free") ?? undefined,
    days: days(fd, "bay_days"),
    fromHour: num(fd, "bay_from_hour"),
    toHour: num(fd, "bay_to_hour"),
    sessionsFrom: dateKey(fd, "bay_sessions_from"),
    sessionsTo: dateKey(fd, "bay_sessions_to"),
  }
  s.giftCards = {
    on: fd.get("gift_on") === "on",
    mode: str(fd, "gift_mode") === "bonus" ? "bonus" : "percent",
    percent: num(fd, "gift_percent") ?? undefined,
    bonusPer: num(fd, "gift_bonus_per") ?? undefined,
    bonusAmount: num(fd, "gift_bonus_amount") ?? undefined,
    bonusValidFrom: dateKey(fd, "gift_valid_from"),
    bonusValidTo: dateKey(fd, "gift_valid_to"),
    bonusDays: days(fd, "gift_days"),
  }
  const packMode = str(fd, "pack_mode")
  s.hourPacks = {
    on: fd.get("pack_on") === "on",
    mode: (["percent", "prices", "bonus_hours"].includes(packMode) ? packMode : "prices") as "percent" | "prices" | "bonus_hours",
    percent: num(fd, "pack_percent") ?? undefined,
    prices: { "5h": num(fd, "pack_price_5h") ?? 0, "10h": num(fd, "pack_price_10h") ?? 0 },
    bonusHours: { "5h": num(fd, "pack_bonus_5h") ?? 0, "10h": num(fd, "pack_bonus_10h") ?? 0 },
  }
  return s
}

/** Things that would make a sale silently do nothing or do something wrong. */
function problems(c: Pick<CampaignRow, "kind" | "starts_at" | "ends_at" | "banner_text">, s: SaleSettings | null): string[] {
  const out: string[] = []
  if (new Date(c.ends_at) <= new Date(c.starts_at)) out.push("The end is before the start.")
  if (c.kind !== "sale" || !s) return out
  if (!s.bay?.on && !s.giftCards?.on && !s.hourPacks?.on) out.push("Nothing is on sale: switch on bay time, gift cards or hour packs.")
  const b = s.bay
  if (b?.on) {
    if (b.mode === "percent" && !(b.value > 0 && b.value < 100)) out.push("Bay time percent must be between 1 and 99.")
    if (["per_hour", "per_booking", "flat_rate"].includes(b.mode) && !(b.value > 0)) out.push("Bay time amount must be more than $0.")
    if (b.mode === "free_hours" && !((b.buyHours ?? 0) > 0 && (b.freeHours ?? 0) > 0 && (b.buyHours ?? 0) + (b.freeHours ?? 0) <= 4)) out.push("Free hours: pay for at least 1, get at least 1 free, 4 hours total at most (the longest booking).")
    if (b.fromHour != null && b.toHour != null && b.fromHour >= b.toHour) out.push("Bay time hours: the 'from' hour must be before the 'to' hour.")
  }
  const g = s.giftCards
  if (g?.on) {
    if (g.mode === "percent" && !((g.percent ?? 0) > 0 && (g.percent ?? 0) < 100)) out.push("Gift card percent must be between 1 and 99.")
    if (g.mode === "bonus" && !((g.bonusPer ?? 0) >= 10 && (g.bonusAmount ?? 0) > 0)) out.push("Gift card bonus needs 'for every $' of at least $10 and a bonus amount.")
  }
  const h = s.hourPacks
  if (h?.on) {
    if (h.mode === "percent" && !((h.percent ?? 0) > 0 && (h.percent ?? 0) < 100)) out.push("Hour pack percent must be between 1 and 99.")
    if (h.mode === "prices" && !Object.values(h.prices ?? {}).some((v) => v > 0)) out.push("Hour pack sale prices: enter at least one.")
    if (h.mode === "bonus_hours" && !Object.values(h.bonusHours ?? {}).some((v) => v > 0)) out.push("Hour pack bonus hours: enter at least one.")
  }
  if (s.audience !== "everyone" && !b?.on) out.push("Who-gets-it limits only apply to bay time; switch bay time on or set it to Everyone.")
  return out
}

export async function createCampaign(formData: FormData): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const kind = str(formData, "kind") === "notice" ? "notice" : "sale"
  const from = str(formData, "from")
  let row: Record<string, unknown>
  if (from) {
    // Duplicate (or start from a template): same settings, new dates, switched off.
    const { data: src } = await db.from("campaigns").select("*").eq("id", from).single()
    if (!src) throw new Error("Original not found")
    const s = src as CampaignRow
    const len = new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()
    const start = new Date(Date.now() + 86400000)
    row = {
      kind: s.kind, name: str(formData, "name") || `${s.name} (copy)`, settings: s.settings,
      banner_text: s.banner_text, band_title: s.band_title, band_body: s.band_body, phone_text: s.phone_text, link_path: s.link_path,
      starts_at: start.toISOString(), ends_at: new Date(start.getTime() + len).toISOString(),
    }
  } else {
    const start = new Date(Date.now() + 86400000)
    row = {
      kind, name: kind === "sale" ? "New sale" : "New notice",
      settings: kind === "sale" ? { audience: "everyone" } : {},
      starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 7 * 86400000).toISOString(),
      link_path: kind === "sale" ? "/book" : null,
    }
  }
  const { data, error } = await db.from("campaigns").insert({ ...row, armed: false, is_template: false, created_by: user.id }).select("id").single()
  if (error) throw new Error(error.message)
  await logEvent(serviceClient, "campaign-created", `id=${data.id} kind=${row.kind} from=${from || "-"} by=${user.id}`)
  redirect(`/admin/campaigns/${data.id}`)
}

export async function saveCampaign(formData: FormData): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const id = str(formData, "id")
  const { data: cur } = await db.from("campaigns").select("*").eq("id", id).single()
  if (!cur) throw new Error("Not found")
  const c = cur as CampaignRow
  let starts: Date, ends: Date
  try {
    starts = when(formData, "start_date", "start_time", 0)
    ends = when(formData, "end_date", "end_time", 23 * 60 + 59)
  } catch (e) {
    fail(id, e instanceof Error ? e.message : "Pick start and end dates")
  }
  const settings = { ...(c.kind === "sale" ? parseSale(formData) : c.settings), previewOnly: formData.get("preview_only") === "on", bigOk: formData.get("big_ok") === "on" }
  const update = {
    name: str(formData, "name") || c.name,
    starts_at: starts.toISOString(),
    ends_at: ends.toISOString(),
    settings,
    banner_text: str(formData, "banner_text") || null,
    band_title: str(formData, "band_title") || null,
    band_body: str(formData, "band_body") || null,
    phone_text: str(formData, "phone_text") || null,
    link_path: str(formData, "link_path").startsWith("/") ? str(formData, "link_path") : (c.kind === "sale" ? "/book" : null),
    announce_sms_text: str(formData, "announce_sms_text") || null,
    reminder_sms_text: str(formData, "reminder_sms_text") || null,
    updated_at: new Date().toISOString(),
  }
  const issues = problems({ ...c, ...update }, c.kind === "sale" ? (settings as SaleSettings) : null)
  // Typo guards: a draft can be saved with them, an armed sale can't, and arming checks them again.
  if (c.armed) issues.push(...await guardIssues(db, c.kind === "sale" ? (settings as SaleSettings) : null))
  if (c.armed && issues.length) fail(id, "Not saved, it's on and this would break it: " + issues.join(" "))
  if (c.armed) {
    const clash = await overlap(db, c.id, c.kind, update.starts_at, update.ends_at)
    if (clash) fail(id, "Not saved: " + clash)
  }
  const { error } = await db.from("campaigns").update(update).eq("id", id)
  if (error) fail(id, error.message)
  await logEvent(serviceClient, "campaign-saved", `id=${id} armed=${c.armed} by=${user.id}`)
  if (c.armed) refreshEverywhere()
  revalidatePath(`/admin/campaigns/${id}`)
  redirect(`/admin/campaigns/${id}?saved=1`)
}

function fail(id: string, msg: string): never {
  redirect(`/admin/campaigns/${id}?error=${encodeURIComponent(msg.slice(0, 600))}`)
}

async function overlap(db: Db, id: string, kind: string, startsAt: string, endsAt: string): Promise<string | null> {
  if (kind !== "sale") return null
  const { data } = await db.from("campaigns").select("id, name, starts_at, ends_at")
    .eq("kind", "sale").eq("armed", true).eq("is_template", false).is("ended_early_at", null).neq("id", id)
    .lt("starts_at", endsAt).gt("ends_at", startsAt)
  return data?.length ? `Another sale is on for those dates: ${(data as { name: string }[]).map((d) => d.name).join(", ")}. One sale at a time.` : null
}

export async function armCampaign(formData: FormData): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const id = str(formData, "id")
  const { data: cur } = await db.from("campaigns").select("*").eq("id", id).single()
  if (!cur) throw new Error("Not found")
  const c = cur as CampaignRow
  if (c.is_template) fail(id, "Templates can't be switched on. Use 'New from this template'.")
  const issues = problems(c, c.kind === "sale" ? (c.settings as SaleSettings) : null)
  if (new Date(c.ends_at) <= new Date()) issues.push("The end date has already passed.")
  issues.push(...await guardIssues(db, c.kind === "sale" ? (c.settings as SaleSettings) : null))
  if (!c.banner_text && !c.band_title && c.kind === "notice") issues.push("A notice needs a banner line or a band headline.")
  if (issues.length) fail(id, "Not switched on: " + issues.join(" "))
  const clash = await overlap(db, c.id, c.kind, c.starts_at, c.ends_at)
  if (clash) fail(id, "Not switched on: " + clash)
  await db.from("campaigns").update({ armed: true, ended_early_at: null, updated_at: new Date().toISOString() }).eq("id", id)
  await logEvent(serviceClient, "campaign-armed", `id=${id} name=${c.name} ${c.starts_at}..${c.ends_at} by=${user.id}`)
  refreshEverywhere()
  redirect(`/admin/campaigns/${id}?armed=1`)
}

export async function endCampaignNow(formData: FormData): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const id = str(formData, "id")
  const now = new Date().toISOString()
  const { data: cur } = await db.from("campaigns").select("starts_at").eq("id", id).single()
  // Not started yet: just switch it off. Started: stamp the early end (wrap-up runs).
  const started = cur && new Date((cur as { starts_at: string }).starts_at) <= new Date()
  await db.from("campaigns").update(started ? { ended_early_at: now, updated_at: now } : { armed: false, updated_at: now }).eq("id", id)
  await logEvent(serviceClient, "campaign-ended", `id=${id} early=${Boolean(started)} by=${user.id}`)
  refreshEverywhere()
  redirect(`/admin/campaigns/${id}`)
}

export async function saveAsTemplate(formData: FormData): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const id = str(formData, "id")
  const { data: src } = await db.from("campaigns").select("*").eq("id", id).single()
  if (!src) throw new Error("Not found")
  const s = src as CampaignRow
  const { data, error } = await db.from("campaigns").insert({
    kind: s.kind, name: str(formData, "template_name") || s.name, settings: s.settings, armed: false, is_template: true,
    banner_text: s.banner_text, band_title: s.band_title, band_body: s.band_body, phone_text: s.phone_text, link_path: s.link_path,
    starts_at: s.starts_at, ends_at: s.ends_at, created_by: user.id,
  }).select("id").single()
  if (error) throw new Error(error.message)
  redirect(`/admin/campaigns/${data.id}`)
}

export async function deleteDraft(formData: FormData): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const id = str(formData, "id")
  // Only drafts and templates that never ran. Anything that ran keeps its record (wrap-up, bookings point at it).
  const { data } = await db.from("campaigns").delete().eq("id", id).eq("armed", false).is("ended_early_at", null).select("id")
  if (!data?.length) throw new Error("Only a campaign that never went on can be deleted.")
  await logEvent(serviceClient, "campaign-deleted", `id=${id} by=${user.id}`)
  redirect("/admin/campaigns")
}

/** Sends the announcement (or reminder) text to an SMS group, after his explicit click on the confirm screen. */
export async function sendCampaignSms(formData: FormData): Promise<void> {
  const { serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const id = str(formData, "id")
  const which = str(formData, "which") === "reminder" ? "reminder" : "announce"
  const col = which === "reminder" ? "reminder_sms_sent_at" : "announce_sms_sent_at"
  // Claim it first: a double click can only ever send once.
  const { data: claimed } = await db.from("campaigns").update({ [col]: new Date().toISOString() }).eq("id", id).is(col, null).select("id")
  if (!claimed?.length) redirect(`/admin/campaigns/${id}`)
  await sendGroupMessage(formData) // same path and safety as Admin > SMS group texts; redirects to /admin/sms
}

/**
 * Quick sale (the easy button, /admin/campaigns/quick): a handful of plain
 * answers become a full sale, banner, home band and link included. Saved OFF;
 * he switches it on from the sale's page after reading "What people will see".
 */
export async function quickSale(formData: FormData): Promise<void> {
  const { user, serviceClient } = await requireAdmin()
  const db = serviceClient as Db
  const back = (msg: string): never => redirect(`/admin/campaigns/quick?error=${encodeURIComponent(msg.slice(0, 600))}`)
  const name = str(formData, "name")
  if (!name) back("Give the sale a name.")
  const startKey = dateKey(formData, "start_date")
  const endKey = dateKey(formData, "end_date")
  if (!startKey || !endKey) back("Pick a start day and a last day.")
  const starts = easternWallToUtc(startKey as string, 0)
  const ends = easternWallToUtc(endKey as string, 23 * 60 + 59)
  if (ends <= starts) back("The last day is before the start day.")
  if (ends <= new Date()) back("The last day has already passed.")

  const giftOn = formData.get("gift_on") === "on"
  const packOn = formData.get("pack_on") === "on"
  const bayOn = formData.get("bay_on") === "on"
  if (!giftOn && !packOn && !bayOn) back("Tick at least one: gift cards, hour packs or bay time.")
  const giftBonus = num(formData, "gift_bonus") ?? 20
  const p5 = num(formData, "pack_5h") ?? 0
  const p10 = num(formData, "pack_10h") ?? 0
  const bayPct = num(formData, "bay_pct") ?? 20
  const baySlow = formData.get("bay_slow") === "on"

  const settings: SaleSettings & { previewOnly: boolean; bigOk: boolean } = {
    audience: "everyone", lapsedDays: null, code: null, perCustomerLimit: null, totalLimit: null,
    previewOnly: false, bigOk: false,
    bay: {
      on: bayOn, mode: "percent", value: bayPct,
      days: bayOn && baySlow ? [1, 2, 3, 4, 5] : [], fromHour: null, toHour: bayOn && baySlow ? 16 : null,
      sessionsFrom: null, sessionsTo: null,
    },
    giftCards: {
      on: giftOn, mode: "bonus", bonusPer: 100, bonusAmount: giftBonus,
      bonusValidFrom: dateKey(formData, "gift_from"), bonusValidTo: dateKey(formData, "gift_to"),
      bonusDays: formData.get("gift_slow") === "on" ? [1, 2, 3, 4] : [],
    },
    hourPacks: { on: packOn, mode: "prices", prices: { "5h": p5, "10h": p10 }, bonusHours: { "5h": 0, "10h": 0 } },
  }
  if (packOn && !(p5 > 0) && !(p10 > 0)) back("Enter a sale price for at least one hour pack.")
  const issues = await guardIssues(db, settings)
  if (issues.length) back(issues.join(" ").replace(/tick "Yes, I mean it" to allow it\./, "use New sale (the full form) for a deal that big."))

  // Wording, written once here; he can change any of it on the next screen.
  const deals: string[] = []
  if (giftOn) deals.push(`$${giftBonus} bonus with every $100 in gift cards`)
  if (packOn) {
    const hourly = [p5 > 0 ? p5 / 5 : Infinity, p10 > 0 ? p10 / 10 : Infinity]
    deals.push(`hour packs from $${Math.floor(Math.min(...hourly))}/hr`)
  }
  if (bayOn) deals.push(`${bayPct}% off bay time${baySlow ? " weekdays before 4 PM" : ""}`)
  const row = {
    kind: "sale", name, armed: false, is_template: false, created_by: user.id,
    starts_at: starts.toISOString(), ends_at: ends.toISOString(), settings,
    banner_text: `${name.toUpperCase()}: ${deals.join(", ")}`,
    band_title: name,
    band_body: giftOn
      ? "Gift cards are emailed right away, or on the day you pick. Keep the bonus card or give it."
      : packOn ? "Prepay and play any day, any time, for 6 months." : "Book online any time, day or night.",
    link_path: giftOn ? "/gift-cards" : packOn ? "/hour-packs" : "/book",
  }
  const { data, error } = await db.from("campaigns").insert(row).select("id").single()
  if (error) back(error.message)
  await logEvent(serviceClient, "campaign-created", `id=${data.id} kind=sale from=quick by=${user.id}`)
  redirect(`/admin/campaigns/${data.id}?quick=1`)
}
