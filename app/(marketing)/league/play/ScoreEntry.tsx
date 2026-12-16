"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import SubInvite from "../sub/SubInvite"

interface Player { userId: string; name: string; teamName: string; ab: "A" | "B" | null; handicap: number }
type Status = "played" | "absent" | "sub"

/**
 * Phone score entry for one match. Each player: played, absent, or played by
 * a sub (named). Under every box is that player's net double bogey max; a
 * higher number is kept but shown as what it counts as.
 * mode "enter" saves; "confirm" lets the other team confirm or dispute.
 *
 * Until scores are submitted, every change saves itself (action "draft") a
 * second after the last keystroke, so the card on the phone is the record if
 * the simulator crashes, the page reloads or the phone dies. Submitting is
 * what makes them official and asks the other team to confirm.
 */
export default function ScoreEntry({
  matchId,
  players,
  holesLabel,
  pars,
  initial,
  initialSubs,
  signedSubs,
  dateLabel,
  commissioner,
  maxes,
  unplayed,
  mode,
  canEdit,
  draft,
}: {
  matchId: string
  players: Player[]
  holesLabel: number[]
  pars: (number | null)[]
  initial: Record<string, number[] | null>
  initialSubs: Record<string, string>
  /** Subs who signed in and agreed to the waiver: forUserId -> name. */
  signedSubs: Record<string, string>
  dateLabel: string
  commissioner: boolean
  maxes: Record<string, number[] | null>
  /** Positions the commissioner marked unplayed because of a bay problem. */
  unplayed: number[]
  mode: "enter" | "confirm" | "view"
  canEdit: boolean
  /** Nothing submitted yet: changes autosave as a draft. */
  draft: boolean
}) {
  const router = useRouter()
  const [cards, setCards] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(players.map((p) => [p.userId, (initial[p.userId] ?? Array(9).fill("")).map((v) => (v === "" || v === 0 ? "" : String(v)))])))
  const [status, setStatus] = useState<Record<string, Status>>(() =>
    Object.fromEntries(players.map((p) => [p.userId,
      initialSubs[p.userId] ? "sub" : (p.userId in initial && initial[p.userId] === null) ? "absent" : "played"])))
  const [subName, setSubName] = useState<Record<string, string>>(() => ({ ...initialSubs }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [disputing, setDisputing] = useState(false)
  const [note, setNote] = useState("")
  const editing = mode === "enter" && canEdit
  const autosave = editing && draft
  const dirty = useRef(false)
  const [saved, setSaved] = useState<"idle" | "saving" | "saved" | "failed">("idle")
  const [savedAt, setSavedAt] = useState("")

  // Build the payload; blanks go as 0 (not played yet) in a draft.
  function payload(forDraft: boolean): { cards: Record<string, number[] | null>; subs: Record<string, string> } {
    const out: Record<string, number[] | null> = {}
    const subs: Record<string, string> = {}
    for (const p of players) {
      if (status[p.userId] === "absent") { out[p.userId] = null; continue }
      out[p.userId] = cards[p.userId].map((v, i) => (unplayed.includes(i) ? 0 : Number(v) || 0))
      if (status[p.userId] === "sub" && (forDraft || subName[p.userId]?.trim())) subs[p.userId] = (subName[p.userId] ?? "").trim()
    }
    return { cards: out, subs }
  }

  useEffect(() => {
    if (!autosave || !dirty.current) return
    const t = setTimeout(async () => {
      setSaved("saving")
      try {
        const res = await fetch("/api/leagues/scores", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ matchId, action: "draft", ...payload(true) }),
        })
        if (!res.ok) { setSaved("failed"); return }
        dirty.current = false
        setSaved("saved")
        setSavedAt(new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))
      } catch {
        setSaved("failed")
      }
    }, 1000)
    return () => clearTimeout(t)
    // payload reads the same state listed here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, status, subName, autosave])

  const counted = (id: string, i: number) => {
    if (unplayed.includes(i)) return 0
    const v = Number(cards[id]?.[i])
    const max = maxes[id]?.[i]
    return v && max ? Math.min(v, max) : v
  }
  const total = (id: string) => (cards[id] ?? []).reduce((t, _, i) => t + (counted(id, i) || 0), 0)

  async function post(payload: Record<string, unknown>) {
    setBusy(true)
    setError("")
    try {
      const res = await fetch("/api/leagues/scores", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matchId, ...payload }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setError(data.error ?? "Something went wrong."); setBusy(false); return }
      router.refresh()
      setBusy(false)
    } catch {
      setError("Something went wrong. Check your connection and try again.")
      setBusy(false)
    }
  }

  function save() {
    for (const p of players) {
      if (status[p.userId] === "sub" && !subName[p.userId]?.trim()) { setError(`Who subbed for ${p.name}? Enter their name.`); return }
      if (status[p.userId] === "sub" && !signedSubs[p.userId] && !commissioner) { setError(`${subName[p.userId]} (sub for ${p.name}) hasn't signed in yet. Have them scan the sub code below the score card.`); return }
    }
    post({ action: "enter", ...payload(false) })
  }

  // Grid names stay short so all 9 holes fit on a phone; the full details live in the list above it.
  const short = (n: string) => { const [f, ...r] = n.trim().split(/\s+/); return r.length ? `${f} ${r[r.length - 1][0]}.` : f }
  const shown = (p: Player) => (status[p.userId] === "sub" ? (subName[p.userId]?.trim() || "Sub") : p.name)

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-white/10 bg-white/5 p-3">
        <p className="text-sm font-semibold text-white">Tonight&apos;s players</p>
        <ul className="mt-2 divide-y divide-white/5">
          {players.map((p) => {
            const st = status[p.userId]
            return (
              <li key={p.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-white">{shown(p)}</div>
                  <div className="text-xs text-neutral-500">
                    {p.teamName}{p.ab ? ` · ${p.ab}` : ""} &middot; hcp {Math.round(p.handicap)}
                    {st === "sub" && <> &middot; <span className="text-amber-300">sub for {short(p.name)}</span></>}
                    {st === "sub" && (signedSubs[p.userId]
                      ? <> &middot; <span className="text-brand">waiver signed</span></>
                      : <> &middot; <span className="text-amber-300">not signed in yet</span></>)}
                  </div>
                </div>
                {editing && (
                  <div className="flex items-center gap-2">
                    <select value={st} onChange={(e) => { dirty.current = true; setStatus({ ...status, [p.userId]: e.target.value as Status }) }}
                      aria-label={`${p.name} played, absent or sub`}
                      className="rounded border border-white/15 bg-black/40 px-1 py-1 text-xs text-white">
                      <option value="played">Played</option>
                      <option value="sub">Sub played</option>
                      <option value="absent">Absent</option>
                    </select>
                    {st === "sub" && !signedSubs[p.userId] && (
                      <input value={subName[p.userId] ?? ""} onChange={(e) => { dirty.current = true; setSubName({ ...subName, [p.userId]: e.target.value }) }}
                        placeholder="Sub's name" aria-label={`Name of sub for ${p.name}`} maxLength={60}
                        className="w-28 rounded border border-white/15 bg-black/40 px-1 py-1 text-xs text-white" />
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
        {players.some((p) => status[p.userId] === "sub") && (
          <p className="mt-1 text-[11px] text-neutral-400">A sub plays at the player&apos;s handicap, but strokes only bring them back to par for the round.</p>
        )}
      </div>

      <div className="-mx-4 overflow-x-auto border-y border-white/10 sm:mx-0 sm:rounded-xl sm:border">
        <table className="w-full text-sm">
          <thead className="bg-white/5 text-xs text-neutral-400">
            <tr>
              <th className="sticky left-0 z-10 w-16 bg-neutral-900 px-2 py-2 text-left">Hole</th>
              {holesLabel.map((h) => <th key={h} className="px-0 py-2 text-center">{h}</th>)}
              <th className="px-1 py-2 text-center">Tot</th>
            </tr>
            {pars.some((p) => p) && (
              <tr><th className="sticky left-0 z-10 bg-neutral-900 px-2 py-1 text-left font-normal">Par</th>
                {pars.map((p, i) => <th key={i} className="px-0 py-1 text-center font-normal">{p ?? ""}</th>)}
                <th className="px-1 py-1 text-center font-normal">{pars.every((p) => p) ? pars.reduce((t, p) => t! + p!, 0) : ""}</th></tr>
            )}
          </thead>
          <tbody className="divide-y divide-white/5">
            {players.map((p) => {
              const st = status[p.userId]
              return (
                <tr key={p.userId} className="align-top">
                  <td className="sticky left-0 z-10 w-16 max-w-[4.5rem] bg-neutral-900 px-2 py-2">
                    <div className={`truncate text-xs font-medium ${st === "sub" ? "text-amber-300" : "text-white"}`}>{short(shown(p))}</div>
                    <div className="text-[10px] text-neutral-500">{st === "sub" ? "sub" : p.ab ?? ""}</div>
                  </td>
                  {st === "absent"
                    ? <td colSpan={10} className="px-2 py-4 text-center text-xs text-neutral-500">Absent</td>
                    : (cards[p.userId] ?? []).map((v, i) => {
                      const max = maxes[p.userId]?.[i]
                      const over = Boolean(max && Number(v) > max)
                      if (unplayed.includes(i)) {
                        return <td key={i} className="px-px py-2 text-center text-[10px] text-amber-300/80">bay</td>
                      }
                      return (
                        <td key={i} className="px-px py-2 text-center">
                          {editing ? (
                            <input inputMode="numeric" pattern="[0-9]*" maxLength={2} value={v} aria-label={`${p.name} hole ${holesLabel[i]}`}
                              onChange={(e) => {
                                dirty.current = true
                                const next = [...cards[p.userId]]; next[i] = e.target.value.replace(/\D/g, "").slice(0, 2)
                                setCards({ ...cards, [p.userId]: next })
                              }}
                              className={`h-10 w-[30px] rounded-md border bg-black/30 text-center text-base text-white ${over ? "border-amber-400" : "border-white/15"}`} />
                          ) : <span className="block w-[30px] text-white">{v}</span>}
                          <span className={`block text-[10px] leading-4 ${over ? "text-amber-300" : "text-neutral-600"}`}>
                            {over ? `=${max}` : max ? `≤${max}` : ""}
                          </span>
                        </td>
                      )
                    })}
                  {st !== "absent" && <td className="px-1 py-2 text-center font-semibold text-white">{total(p.userId) || ""}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-neutral-500">Totals count each hole at no more than its max (net double bogey). An amber box was over the max and counts as the number under it.</p>

      {editing && players.filter((p) => status[p.userId] === "sub" && !signedSubs[p.userId]).map((p) => (
        <div key={p.userId} className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p className="font-semibold text-amber-200">{subName[p.userId]?.trim() || "The sub"} (for {p.name}) needs to sign in</p>
          <p className="mt-1 text-xs text-amber-100">Everyone who plays here signs the waiver. About a minute on their own phone; the scores can&apos;t be submitted until they do.</p>
          <div className="mt-2"><SubInvite matchId={matchId} forUserId={p.userId} forFirst={p.name.split(" ")[0]} dateLabel={dateLabel} /></div>
          <button type="button" onClick={() => router.refresh()} className="mt-2 text-xs text-amber-200 underline">They signed: check again</button>
        </div>
      ))}

      {error && <p className="text-sm text-red-400">{error}</p>}

      {autosave && (
        <p className={`text-xs ${saved === "failed" ? "text-red-400" : "text-neutral-400"}`}>
          {saved === "saving" ? "Saving..." : saved === "saved" ? `Saved ${savedAt}. Keep going, hole by hole.` : saved === "failed" ? "Not saved: check your connection. It retries on your next change." : "Scores save as you type, hole by hole."}
        </p>
      )}
      {editing && (
        <button onClick={save} disabled={busy} className="btn-primary w-full py-3">
          {busy ? "Saving..." : draft ? "Done: submit final scores" : "Submit scores"}
        </button>
      )}

      {mode === "confirm" && canEdit && !disputing && (
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => post({ action: "confirm" })} disabled={busy} className="btn-primary py-3">{busy ? "..." : "Confirm, these are right"}</button>
          <button onClick={() => setDisputing(true)} disabled={busy} className="btn-secondary py-3">Something&apos;s wrong</button>
        </div>
      )}
      {disputing && (
        <div className="space-y-2">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} aria-label="What's wrong?"
            placeholder="What's wrong? e.g. hole 4 for Mike was a 5, not a 4"
            className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white" />
          <button onClick={() => post({ action: "dispute", note })} disabled={busy || !note.trim()} className="btn-primary w-full py-3">
            Send to the commissioner
          </button>
        </div>
      )}
    </div>
  )
}
