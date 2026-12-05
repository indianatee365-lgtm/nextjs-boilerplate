import Link from "next/link"
import { notFound } from "next/navigation"
import { randomUUID } from "crypto"
import { requireAdmin } from "@/lib/admin/guard"
import {
  DAY_NAMES, campaignState, describeSale, easternParts, endsWord,
  type CampaignRow, type SaleSettings,
} from "@/lib/campaigns/rules"
import { happeningNowBlock } from "@/lib/campaigns/phone"
import { announceEmail, announceSms, reminderEmail, reminderSms } from "@/lib/campaigns/announce"
import { HOUR_PACKS } from "@/lib/hour-packs/packs"
import { GROUP_LABELS, type SmsGroup } from "@/lib/admin/sms-groups"
import {
  armCampaign, createCampaign, deleteDraft, endCampaignNow, saveAsTemplate, saveCampaign, sendCampaignSms,
} from "../actions"

export const metadata = { title: "Campaign | Tee365 Admin" }
export const dynamic = "force-dynamic"

function local(iso: string): { date: string; time: string } {
  const d = new Date(iso)
  const p = easternParts(d)
  const mm = new Intl.DateTimeFormat("en-US", { timeZone: "America/Indiana/Indianapolis", minute: "2-digit" }).format(d).padStart(2, "0")
  return { date: p.dateKey, time: `${String(p.hour).padStart(2, "0")}:${mm}` }
}

const box = "rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6"
const lbl = "block text-sm text-neutral-400"
const inp = "input mt-1 w-full"

function Days({ name, value }: { name: string; value?: number[] }) {
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      {DAY_NAMES.map((d, i) => (
        <label key={d} className="flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-xs text-neutral-300">
          <input type="checkbox" name={name} value={i} defaultChecked={value?.includes(i)} /> {d.slice(0, 3)}
        </label>
      ))}
    </div>
  )
}

export default async function CampaignPage({ params, searchParams }: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ error?: string; saved?: string; armed?: string; quick?: string }>
}) {
  const { id } = await params
  const sp = await searchParams
  const { serviceClient } = await requireAdmin()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (serviceClient as any).from("campaigns").select("*").eq("id", id).maybeSingle()
  if (!data) notFound()
  const c = data as CampaignRow
  const state = campaignState(c)
  const s = (c.kind === "sale" ? c.settings : {}) as SaleSettings
  const start = local(c.starts_at)
  const end = local(c.ends_at)
  const lines = describeSale(c, HOUR_PACKS)
  const email = announceEmail(c)
  const remind = reminderEmail(c)
  const sms = c.announce_sms_text || announceSms(c)
  const rsms = c.reminder_sms_text || reminderSms(c)
  const mailLink = (e: { subject: string; body: string }, name: string) =>
    `/admin/audience/new?${new URLSearchParams({ name, segment: "all", subject: e.subject, body: e.body }).toString()}`
  const editable = state !== "ended"
  const preview = Boolean((c.settings as { previewOnly?: boolean })?.previewOnly)
  const bigOk = Boolean((c.settings as { bigOk?: boolean })?.bigOk)
  const b = s.bay
  const g = s.giftCards
  const h = s.hourPacks

  return (
    <main className="mx-auto max-w-4xl px-4 py-10 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/admin/campaigns" className="text-sm text-neutral-400 hover:text-white">← Campaigns</Link>
        <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white">
          {preview && state !== "ended" ? "PREVIEW (admins only) · " : ""}{state === "live" ? `LIVE, ends ${endsWord(c.ends_at)}` : state === "scheduled" ? "Switched on, starts later" : state === "draft" ? "Off (draft)" : state === "template" ? "Template" : "Ended"}
        </span>
      </div>
      <h1 className="text-2xl font-semibold text-white">{c.name}</h1>
      {sp.error && <p className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{sp.error}</p>}
      {sp.saved && <p className="rounded-xl border border-green-500/40 bg-green-500/10 p-3 text-sm text-green-300">Saved.{c.armed ? " The site and phone agent update within a minute." : ""}</p>}
      {sp.armed && <p className="rounded-xl border border-green-500/40 bg-green-500/10 p-3 text-sm text-green-300">Switched on. {state === "live" ? "It's live now." : `It goes live ${start.date} at ${start.time}.`} It turns off by itself at the end time.</p>}

      {sp.quick && !c.armed && state === "draft" && (
        <section className="rounded-2xl border border-green-500/40 bg-green-500/10 p-5 space-y-3">
          <h2 className="text-lg font-semibold text-white">Your sale is set up. It is OFF.</h2>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-neutral-200">
            <li>Read &quot;What people will see&quot; just below: the banner, the home page box, and what the phone agent will say.</li>
            <li>Want different wording? Change it further down and press Save.</li>
            <li>Happy with it? Tick the box and press Switch on. It turns itself off after the last day.</li>
          </ol>
          <form action={armCampaign} className="space-y-2">
            <input type="hidden" name="id" value={c.id} />
            <label className="flex items-center gap-2 text-sm text-neutral-200"><input type="checkbox" required /> I read &quot;What people will see&quot;.</label>
            <button className="btn-primary px-5 py-2.5">Switch on ({start.date} to {end.date})</button>
          </form>
          <p className="text-xs text-neutral-400">Announcement email and text are at the bottom of this page. Nothing sends unless you press send.</p>
        </section>
      )}

      {/* What people will see */}
      <section className={box}>
        <h2 className="text-lg font-semibold text-white">What people will see</h2>
        {c.banner_text ? (
          <p className="mt-3 rounded-lg px-3 py-2 text-center text-sm font-semibold text-black" style={{ backgroundColor: "var(--brand)" }}>{c.banner_text}{c.kind === "sale" ? ` · Ends ${endsWord(c.ends_at)}` : ""} →</p>
        ) : <p className="mt-3 text-sm text-neutral-500">No site banner (add a banner line below).</p>}
        {c.band_title && (
          <div className="mt-3 rounded-lg border border-brand/40 bg-brand/10 p-3">
            <p className="font-bold text-white">{c.band_title}</p>
            {c.band_body && <p className="text-sm text-neutral-300">{c.band_body}</p>}
          </div>
        )}
        {c.kind === "sale" && (
          <ul className="mt-3 space-y-1 text-sm text-neutral-200">
            {lines.length ? lines.map((l) => <li key={l}>• {l}</li>) : <li className="text-neutral-500">Nothing on sale yet.</li>}
          </ul>
        )}
        <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-neutral-500">Phone agent, while it&apos;s live</p>
        <pre className="mt-1 whitespace-pre-wrap rounded-lg bg-black/40 p-3 text-xs text-neutral-300">{happeningNowBlock([c])}</pre>
      </section>

      {/* Settings */}
      <form action={saveCampaign} className="space-y-6">
        <input type="hidden" name="id" value={c.id} />
        <fieldset disabled={!editable} className="space-y-6">
          <section className={box + " space-y-4"}>
            <h2 className="text-lg font-semibold text-white">Name and dates (Eastern)</h2>
            <label className={lbl}>Name (customers see it, e.g. &quot;Presidents Day Sale&quot;)<input name="name" defaultValue={c.name} className={inp} /></label>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className={lbl}>Starts<input type="date" name="start_date" defaultValue={start.date} className={inp} /></label>
              <label className={lbl}>at<input type="time" name="start_time" defaultValue={start.time} className={inp} /></label>
              <label className={lbl}>Ends<input type="date" name="end_date" defaultValue={end.date} className={inp} /></label>
              <label className={lbl}>at<input type="time" name="end_time" defaultValue={end.time} className={inp} /></label>
            </div>
            <label className="flex items-start gap-2 rounded-xl border border-yellow-500/30 bg-yellow-500/5 p-3 text-sm text-neutral-200">
              <input type="checkbox" name="preview_only" defaultChecked={preview} className="mt-1" />
              <span><strong>Preview only.</strong> While ticked, only admin accounts see it on the site and get the sale price. Customers and the phone agent see nothing. Untick and Save to make it public.</span>
            </label>
            {c.kind === "sale" && (
              <label className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/5 p-3 text-sm text-neutral-200">
                <input type="checkbox" name="big_ok" defaultChecked={bigOk} className="mt-1" />
                <span><strong>Yes, I mean it.</strong> Needed for anything over 40% off. Dollar, flat-rate, free-hour, bonus and pack deals can never go past half off.</span>
              </label>
            )}
          </section>

          {c.kind === "sale" && (
            <>
              <section className={box + " space-y-4"}>
                <label className="flex items-center gap-2 text-lg font-semibold text-white"><input type="checkbox" name="bay_on" defaultChecked={b?.on} /> Bay time</label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className={lbl}>Deal
                    <select name="bay_mode" defaultValue={b?.mode ?? "percent"} className={inp}>
                      <option value="percent">Percent off</option>
                      <option value="per_hour">$ off every hour</option>
                      <option value="per_booking">$ off each booking</option>
                      <option value="flat_rate">Flat sale rate ($ an hour)</option>
                      <option value="free_hours">Book X hours, Y free</option>
                    </select>
                  </label>
                  <label className={lbl}>Amount (% or $)<input name="bay_value" type="number" step="0.01" defaultValue={b?.value ?? ""} className={inp} /></label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className={lbl}>Pay for (hrs)<input name="bay_buy" type="number" step="0.5" defaultValue={b?.buyHours ?? ""} className={inp} /></label>
                    <label className={lbl}>Free (hrs)<input name="bay_free" type="number" step="0.5" defaultValue={b?.freeHours ?? ""} className={inp} /></label>
                  </div>
                </div>
                <div>
                  <span className={lbl}>Only these days (none ticked = every day)</span>
                  <Days name="bay_days" value={b?.days} />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <label className={lbl}>Start times from (0-23)<input name="bay_from_hour" type="number" min={0} max={23} defaultValue={b?.fromHour ?? ""} className={inp} /></label>
                  <label className={lbl}>until before (1-24)<input name="bay_to_hour" type="number" min={1} max={24} defaultValue={b?.toHour ?? ""} className={inp} /></label>
                  <label className={lbl}>Sessions from<input name="bay_sessions_from" type="date" defaultValue={b?.sessionsFrom ?? ""} className={inp} /></label>
                  <label className={lbl}>Sessions through<input name="bay_sessions_to" type="date" defaultValue={b?.sessionsTo ?? ""} className={inp} /></label>
                </div>
                <p className="text-xs text-neutral-500">Example: &quot;weekdays before 4 PM&quot; = tick Mon to Fri, until before 16. Leave session dates blank to cover any session booked while the sale runs. Stacks with member and veteran discounts (sale first).</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className={lbl}>Who gets it
                    <select name="audience" defaultValue={s.audience ?? "everyone"} className={inp}>
                      <option value="everyone">Everyone</option>
                      <option value="members">Members only</option>
                      <option value="new">First-time customers only</option>
                      <option value="lapsed">Haven&apos;t booked in a while</option>
                    </select>
                  </label>
                  <label className={lbl}>&quot;A while&quot; = days<input name="lapsed_days" type="number" defaultValue={s.lapsedDays ?? 60} className={inp} /></label>
                  <label className={lbl}>Promo code (blank = automatic)<input name="code" defaultValue={s.code ?? ""} className={inp + " uppercase"} /></label>
                  <label className={lbl}>Limit per customer (bookings)<input name="per_customer_limit" type="number" defaultValue={s.perCustomerLimit ?? ""} className={inp} /></label>
                  <label className={lbl}>Total limit (bookings)<input name="total_limit" type="number" defaultValue={s.totalLimit ?? ""} className={inp} /></label>
                </div>
              </section>

              <section className={box + " space-y-4"}>
                <label className="flex items-center gap-2 text-lg font-semibold text-white"><input type="checkbox" name="gift_on" defaultChecked={g?.on} /> Gift cards</label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <label className={lbl}>Deal
                    <select name="gift_mode" defaultValue={g?.mode ?? "bonus"} className={inp}>
                      <option value="bonus">Bonus card</option>
                      <option value="percent">Percent off</option>
                    </select>
                  </label>
                  <label className={lbl}>Percent off<input name="gift_percent" type="number" defaultValue={g?.percent ?? ""} className={inp} /></label>
                  <label className={lbl}>Bonus $<input name="gift_bonus_amount" type="number" defaultValue={g?.bonusAmount ?? ""} className={inp} /></label>
                  <label className={lbl}>for every $<input name="gift_bonus_per" type="number" defaultValue={g?.bonusPer ?? ""} className={inp} /></label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className={lbl}>Bonus card good from<input name="gift_valid_from" type="date" defaultValue={g?.bonusValidFrom ?? ""} className={inp} /></label>
                  <label className={lbl}>through<input name="gift_valid_to" type="date" defaultValue={g?.bonusValidTo ?? ""} className={inp} /></label>
                </div>
                <div><span className={lbl}>Bonus card works on (none ticked = any day)</span><Days name="gift_days" value={g?.bonusDays} /></div>
              </section>

              <section className={box + " space-y-4"}>
                <label className="flex items-center gap-2 text-lg font-semibold text-white"><input type="checkbox" name="pack_on" defaultChecked={h?.on} /> Hour packs</label>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <label className={lbl}>Deal
                    <select name="pack_mode" defaultValue={h?.mode ?? "prices"} className={inp}>
                      <option value="prices">Sale prices</option>
                      <option value="percent">Percent off</option>
                      <option value="bonus_hours">Bonus hours</option>
                    </select>
                  </label>
                  <label className={lbl}>Percent off<input name="pack_percent" type="number" defaultValue={h?.percent ?? ""} className={inp} /></label>
                  {HOUR_PACKS.map((p) => (
                    <label key={p.id} className={lbl}>{p.hours}h sale $ (now ${p.priceCents / 100})<input name={`pack_price_${p.id}`} type="number" defaultValue={h?.prices?.[p.id] || ""} className={inp} /></label>
                  ))}
                  {HOUR_PACKS.map((p) => (
                    <label key={p.id + "b"} className={lbl}>{p.hours}h bonus hours<input name={`pack_bonus_${p.id}`} type="number" step="0.5" defaultValue={h?.bonusHours?.[p.id] || ""} className={inp} /></label>
                  ))}
                </div>
              </section>
            </>
          )}

          <section className={box + " space-y-4"}>
            <h2 className="text-lg font-semibold text-white">Where it shows</h2>
            <label className={lbl}>Site banner line (top of every page)<input name="banner_text" defaultValue={c.banner_text ?? ""} placeholder="Presidents Day Sale: 20% off bay time" className={inp} /></label>
            <label className={lbl}>Home page band headline (blank = no band)<input name="band_title" defaultValue={c.band_title ?? ""} className={inp} /></label>
            <label className={lbl}>Home page band text<textarea name="band_body" defaultValue={c.band_body ?? ""} rows={2} className={inp} /></label>
            <label className={lbl}>Banner and band link to<input name="link_path" defaultValue={c.link_path ?? "/book"} className={inp} /></label>
            <label className={lbl}>What the phone agent says (blank = she describes the deal from the settings above)<textarea name="phone_text" defaultValue={c.phone_text ?? ""} rows={2} className={inp} /></label>
            <label className={lbl}>Announcement text message<textarea name="announce_sms_text" defaultValue={c.announce_sms_text ?? ""} placeholder={announceSms(c)} rows={3} className={inp} /></label>
            <label className={lbl}>&quot;Ends soon&quot; text message<textarea name="reminder_sms_text" defaultValue={c.reminder_sms_text ?? ""} placeholder={reminderSms(c)} rows={2} className={inp} /></label>
          </section>

          <button className="btn-primary w-full py-3">Save</button>
        </fieldset>
      </form>

      {/* On / off */}
      <section className={box + " space-y-3"}>
        <h2 className="text-lg font-semibold text-white">On and off</h2>
        {!c.armed && state !== "ended" && state !== "template" && (
          <form action={armCampaign} className="space-y-2">
            <input type="hidden" name="id" value={c.id} />
            <label className="flex items-center gap-2 text-sm text-neutral-300"><input type="checkbox" required /> I checked &quot;What people will see&quot; above.</label>
            <button className="btn-primary px-5 py-2.5">Switch on ({start.date} {start.time} to {end.date} {end.time})</button>
          </form>
        )}
        {c.armed && state !== "ended" && (
          <form action={endCampaignNow} className="space-y-2">
            <input type="hidden" name="id" value={c.id} />
            <label className="flex items-center gap-2 text-sm text-neutral-300"><input type="checkbox" required /> End it now everywhere.</label>
            <button className="rounded-lg border border-red-500/50 px-5 py-2.5 text-sm font-semibold text-red-300 hover:bg-red-500/10">{state === "live" ? "End now" : "Switch off"}</button>
          </form>
        )}
        <div className="flex flex-wrap gap-2 pt-2">
          <form action={createCampaign}><input type="hidden" name="from" value={c.id} /><button className="btn-secondary px-4 py-2 text-sm">{state === "template" ? "New from this template" : "Duplicate (new dates)"}</button></form>
          {state !== "template" && <form action={saveAsTemplate}><input type="hidden" name="id" value={c.id} /><button className="btn-secondary px-4 py-2 text-sm">Save as template</button></form>}
          {!c.armed && !c.ended_early_at && <form action={deleteDraft}><input type="hidden" name="id" value={c.id} /><button className="px-4 py-2 text-sm text-neutral-500 hover:text-red-300">Delete</button></form>}
        </div>
      </section>

      {/* Announcements */}
      {state !== "template" && (
        <section className={box + " space-y-4"}>
          <h2 className="text-lg font-semibold text-white">Announcements (nothing sends without you)</h2>
          <div className="flex flex-wrap gap-2">
            <Link href={mailLink(email, `${c.name} announcement`)} className="btn-secondary px-4 py-2 text-sm">Announcement email: preview and send</Link>
            <Link href={mailLink(remind, `${c.name} ends soon`)} className="btn-secondary px-4 py-2 text-sm">&quot;Ends soon&quot; email: preview and send</Link>
          </div>
          <p className="text-xs text-neutral-500">Opens the normal email tool filled in: pick who gets it, send yourself a test, then send.</p>
          {([["announce", sms, c.announce_sms_sent_at], ["reminder", rsms, c.reminder_sms_sent_at]] as const).map(([which, text, sentAt]) => (
            <form key={which} action={sendCampaignSms} className="space-y-2 rounded-xl border border-white/10 p-3">
              <input type="hidden" name="id" value={c.id} />
              <input type="hidden" name="which" value={which} />
              <input type="hidden" name="nonce" value={randomUUID()} />
              <input type="hidden" name="body" value={text} />
              <p className="text-sm font-semibold text-white">{which === "announce" ? "Announcement text" : "\"Ends soon\" text"}</p>
              <pre className="whitespace-pre-wrap rounded-lg bg-black/40 p-2 text-xs text-neutral-300">{text}</pre>
              {sentAt ? (
                <p className="text-xs text-green-400">Sent {new Date(sentAt).toLocaleString("en-US", { timeZone: "America/Indiana/Indianapolis" })}.</p>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <select name="group" defaultValue="all" className="input text-sm">
                    {(Object.keys(GROUP_LABELS) as SmsGroup[]).map((k) => <option key={k} value={k}>{GROUP_LABELS[k]}</option>)}
                  </select>
                  <label className="flex items-center gap-1 text-xs text-neutral-300"><input type="checkbox" required /> Send this text now</label>
                  <button className="btn-secondary px-4 py-2 text-sm">Send text</button>
                </div>
              )}
            </form>
          ))}
          <p className="text-xs text-neutral-500">Texts go only to people who agreed to texts, through the same sender as Admin &gt; SMS. Edit the wording above and Save first.</p>
        </section>
      )}

      {/* Wrap-up */}
      {state === "ended" && (
        <section className={box}>
          <h2 className="text-lg font-semibold text-white">Wrap-up</h2>
          {c.wrapup ? (
            <pre className="mt-2 whitespace-pre-wrap text-sm text-neutral-300">{String((c.wrapup as { text?: string }).text ?? JSON.stringify(c.wrapup, null, 1))}</pre>
          ) : <p className="mt-2 text-sm text-neutral-400">The report is texted to you and shows here within a day of the end.</p>}
        </section>
      )}
    </main>
  )
}
