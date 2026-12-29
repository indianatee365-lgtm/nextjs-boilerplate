"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import { Search } from "lucide-react"

export interface SentItem {
  id: string
  phone: string
  name: string | null
  at: string
  kind: string
  body: string | null
  subject?: string | null
}

const TZ = "America/Indiana/Indianapolis"

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ })
}

const label = (kind: string) => (kind === "manual" ? "Sent by hand" : kind.replace(/-/g, " "))

// SMS > Sent (2026-12-29): every text that went out, manual and automated, in
// one list, so Jerrod doesn't have to dig through Activity Log >
// Communications. Search covers name, number, message text and type.
export default function SentList({ items, selectedPhone }: { items: SentItem[]; selectedPhone: string | null }) {
  const [query, setQuery] = useState("")
  const [type, setType] = useState("all")
  const kinds = useMemo(() => Array.from(new Set(items.map((i) => i.kind))).sort(), [items])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const digits = q.replace(/\D/g, "")
    return items.filter((i) => {
      if (type !== "all" && i.kind !== type) return false
      if (!q) return true
      return (
        (i.name ?? "").toLowerCase().includes(q)
        || (i.body ?? "").toLowerCase().includes(q)
        || label(i.kind).includes(q)
        || (digits.length >= 3 && i.phone.replace(/\D/g, "").includes(digits))
      )
    })
  }, [items, query, type])

  return (
    <>
      <div className="space-y-2 border-b border-white/10 p-3">
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-neutral-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, number or text"
            className="input w-full !pl-9 text-base md:text-sm"
          />
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Link href="/admin/sms" className="rounded-full bg-white/5 px-3 py-1 text-neutral-400 hover:text-white">Inbox</Link>
          <span className="rounded-full bg-white/15 px-3 py-1 text-white">Sent</span>
          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            aria-label="Type of text"
            className="input ml-auto !py-1 text-xs"
          >
            <option value="all">All types</option>
            {kinds.map((k) => <option key={k} value={k}>{label(k)}</option>)}
          </select>
        </div>
      </div>

      <div className="thin-scroll min-h-0 flex-1 divide-y divide-white/5 overflow-y-auto">
        {shown.length === 0 && <p className="p-4 text-sm text-neutral-500">{items.length === 0 ? "Nothing sent yet." : "No texts match."}</p>}
        {shown.map((i) => (
          <Link
            key={i.id}
            href={`/admin/sms?view=sent&phone=${encodeURIComponent(i.phone)}`}
            className={`block px-4 py-3 transition-colors hover:bg-white/5 ${selectedPhone === i.phone ? "bg-white/10" : ""}`}
          >
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-neutral-200">{i.name ?? i.phone}</span>
              <span className="shrink-0 text-[11px] text-neutral-500">{when(i.at)}</span>
            </div>
            <p className="mt-0.5 text-[10px] font-medium uppercase tracking-wide text-[#00A651]">{label(i.kind)}</p>
            <p className="mt-0.5 line-clamp-2 text-xs text-neutral-400">
              {i.body ?? <span className="italic text-neutral-600">Words not saved (sent before Dec 29){i.subject ? ` - ${i.subject}` : ""}</span>}
            </p>
          </Link>
        ))}
      </div>
    </>
  )
}
