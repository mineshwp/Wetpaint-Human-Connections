"use client"

import { useState, useEffect, useMemo, useCallback, useRef } from "react"
import Link from "next/link"
import {
  ChevronDown, ChevronRight, ChevronLeft, Plus, Trash2, X, Check,
  Users, UserPlus, Send, Clock, CheckCircle2, XCircle,
  Loader2, BarChart3, FileText, Target, Heart, Building2,
  Search, Pencil, SlidersHorizontal, ArrowUp, ArrowDown, RotateCcw, Copy,
  Sparkles, ListChecks, Lock, Save,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { reportError } from "@/lib/report-error"
import { cn } from "@/lib/utils"
import { ActionPointsEditor } from "./ActionPointsEditor"
import { isMonthPeriod, monthNumber } from "@/lib/kpi/onboarding"
import { RichText, RichTextEditor } from "@/components/ui/rich-text"
import { isRichEmpty } from "@/lib/rich-text"

// ─── Types ─────────────────────────────────────────────────────────────────────

interface TemplateItem {
  id: string; section_id: string; title: string; description: string | null
  min_score: number; max_score: number; position: number; is_active: boolean
  _custom?: boolean; _overridden?: boolean
}
interface TemplateSection {
  id: string; title: string; type: "invitee" | "hr"
  position: number; is_active: boolean
  kpi_template_items: TemplateItem[]
}
interface ReviewInvitee {
  id: string; invitee_id: string; status: "pending" | "accepted" | "declined" | "completed"
  invitee: { id: string; first_name: string; last_name: string }
  kpi_review_invitee_sections?: { section_id: string }[]
}
interface Review {
  id: string; employee_id: string; period: string; title: string
  deadline: string | null; status: "draft" | "active" | "completed"
  status_changed_at?: string | null
  employee: { id: string; first_name: string; last_name: string; job_title: string; status?: string; department: { name: string } | null }
  kpi_review_invitees: ReviewInvitee[]
  action_points?: string | null
  action_points_generated_at?: string | null
}
interface Score {
  id: string; review_id: string; item_id: string
  scorer_id: string | null; score: number | null; comments: string | null
  updated_at?: string | null
}
interface FinalComment {
  id: string; review_id: string; author_id: string | null; comment: string | null
}
interface Employee {
  id: string; first_name: string; last_name: string; job_title: string; email?: string
  profile_photo_url?: string | null
  status?: string
  start_date?: string | null
  show_onboarding_kpi?: boolean
  department?: { name: string } | null
}

// ─── Helpers ────────────────────────────────────────────────────────────────────

const INVITEE_STATUS: Record<string, { label: string; cls: string; icon: React.ElementType }> = {
  pending:   { label: "Pending",   cls: "bg-amber-50 text-amber-700 border-amber-200",       icon: Clock        },
  accepted:  { label: "Accepted",  cls: "bg-blue-50 text-blue-700 border-blue-200",          icon: CheckCircle2 },
  declined:  { label: "Declined",  cls: "bg-red-50 text-red-700 border-red-200",             icon: XCircle      },
  completed: { label: "Completed", cls: "bg-emerald-50 text-emerald-700 border-emerald-200", icon: CheckCircle2 },
}

const AVATAR_COLORS = [
  "#3B82F6","#10B981","#F59E0B","#8B5CF6","#EC4899","#14B8A6","#F97316","#6366F1",
]

// Show whole numbers plainly and half-points with one decimal (e.g. 9, 6.5).
const fmtScore = (n: number) => (n % 1 === 0 ? String(n) : n.toFixed(1))

// Active reviewers (accepted/completed) assigned to a given section.
function assignedReviewers(invitees: ReviewInvitee[], sectionId: string): ReviewInvitee[] {
  return invitees.filter(
    i =>
      (i.status === "accepted" || i.status === "completed") &&
      (i.kpi_review_invitee_sections ?? []).some(s => s.section_id === sectionId)
  )
}

// Section styling config
const SECTION_CONFIG: Record<number, { icon: React.ElementType; colorClass: string; label: string }> = {
  1: { icon: Target,    colorClass: "text-blue-600",  label: "KPI Focus Areas: Personal & Department" },
  2: { icon: Heart,     colorClass: "text-pink-500",  label: "Our Values: Tribe Contract" },
  3: { icon: Building2, colorClass: "text-amber-600", label: "HR Areas: Tribe Contract" },
}

// Status display mapping: DB value → display label
const STATUS_DISPLAY: Record<string, { label: string; chipCls: string }> = {
  draft:     { label: "Pending", chipCls: "bg-amber-50 text-amber-700 border-amber-200" },
  active:    { label: "Published", chipCls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  completed: { label: "Completed", chipCls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
}

// "14 Oct 2026" — when a review was published / completed
function formatShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })
}

// ISO timestamp → "YYYY-MM-DD" for <input type="date"> (local date)
function toDateInput(iso?: string | null): string {
  if (!iso) return ""
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

// Quarter helpers
const QUARTERS = [1, 2, 3, 4] as const
type Quarter = typeof QUARTERS[number]

const QUARTER_LABELS: Record<Quarter, string> = {
  1: "Q1 · Jan–Mar", 2: "Q2 · Apr–Jun", 3: "Q3 · Jul–Sep", 4: "Q4 · Oct–Dec"
}

function periodToQuarter(period: string): Quarter | null {
  // "Q1 2026", "Quarter 1 - 2026", "Quarter 1 2026"
  const m = period.match(/[Qq](?:uarter\s*)?(\d)/i)
  if (m) return parseInt(m[1]) as Quarter
  return null
}

function periodToYear(period: string): number | null {
  const m = period.match(/(\d{4})/)
  return m ? parseInt(m[1], 10) : null
}

function quarterToPeriod(q: Quarter, year: number): string {
  return `Q${q} ${year}`
}

// Onboarding staff are reviewed in Month 1–3; permanent staff in Q1–Q4. A "slot"
// is one review position on a person: "q1".."q4" or "m1".."m3".
const MONTHS = [1, 2, 3] as const
type Month = typeof MONTHS[number]
type Slot = `q${Quarter}` | `m${Month}`
const QUARTER_SLOTS: Slot[] = QUARTERS.map(q => `q${q}` as Slot)
const MONTH_SLOTS: Slot[] = MONTHS.map(m => `m${m}` as Slot)

function slotPeriod(slot: Slot, year: number): string {
  return slot[0] === "m" ? `Month ${slot[1]}` : quarterToPeriod(Number(slot[1]) as Quarter, year)
}
function slotLabel(slot: Slot): string {
  return slot[0] === "m" ? `Onboarding · Month ${slot[1]}` : QUARTER_LABELS[Number(slot[1]) as Quarter]
}
function slotShort(slot: Slot): string {
  return slot[0] === "m" ? `Month ${slot[1]}` : `Q${slot[1]}`
}
/** "Onboarding KPI · Month 1" for month reviews, otherwise the period as-is. */
function periodLabel(period: string): string {
  return isMonthPeriod(period) ? `Onboarding KPI · ${period.trim()}` : period
}
// Month reviews have no year, so they are shown whatever year is selected.
function inYearOrOnboarding(period: string, year: number): boolean {
  return isMonthPeriod(period) || periodToYear(period) === year
}
function reviewSlot(period: string, year: number): Slot | null {
  const mn = monthNumber(period)
  if (mn) return `m${mn}`
  if (periodToYear(period) !== year) return null
  const q = periodToQuarter(period)
  return q ? `q${q}` : null
}

// A review's overall score: per item, average the submitted scores (HR + the
// section's assigned reviewers), then sum across items. Matches the detail
// view's Total Score. `hasScores` is false when no numeric score exists yet.
function computeReviewScore(
  template: TemplateSection[],
  reviewScores: Score[],
  invitees: ReviewInvitee[],
): { current: number; max: number; pct: number; hasScores: boolean } {
  const max = template.reduce((a, s) => a + (s.kpi_template_items ?? []).reduce((b, i) => b + i.max_score, 0), 0)
  const scoreMap = new Map<string, Score>()
  for (const s of reviewScores) scoreMap.set(`${s.item_id}::${s.scorer_id ?? "hr"}`, s)
  let hasScores = false
  const current = template.reduce((total, section) => {
    const revs = assignedReviewers(invitees, section.id)
    return total + (section.kpi_template_items ?? []).reduce((a, item) => {
      const vals: number[] = []
      const hrv = scoreMap.get(`${item.id}::hr`)?.score
      if (hrv != null) vals.push(hrv)
      for (const inv of revs) {
        const v = scoreMap.get(`${item.id}::${inv.invitee_id}`)?.score
        if (v != null) vals.push(v)
      }
      if (vals.length > 0) hasScores = true
      return a + (vals.length > 0 ? vals.reduce((x, y) => x + y, 0) / vals.length : 0)
    }, 0)
  }, 0)
  const pct = max > 0 ? (current / max) * 100 : 0
  return { current, max, pct, hasScores }
}

const SUMMARY_COLS: Record<number, string> = {
  2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4", 5: "sm:grid-cols-5",
}

// Quarter-by-quarter + year summary for one employee. The year score is the
// average of the scored quarters' percentages, shown as a % and as an out-of-10
// rating (with the rating-guide band label when available).
// publishedOnly (staff/manager views): only quarters that have a review are
// shown, so unpublished quarters never appear at all.
/** True when the quarter ended before the person started (they had no KPI then). */
function quarterBeforeStart(q: Quarter, year: number, startDate: string | null | undefined): boolean {
  if (!startDate) return false
  const start = new Date(startDate)
  if (isNaN(start.getTime())) return false
  return new Date(year, q * 3, 0, 23, 59, 59) < start   // last day of the quarter
}

function QuarterScoresSummary({ startDate, reviews, scores, reviewTemplates, ratingScale, year, publishedOnly = false }: {
  reviews: Review[]
  scores: Record<string, Score[]>
  reviewTemplates: Record<string, TemplateSection[]>
  ratingScale: RatingRow[]
  year: number
  publishedOnly?: boolean
  startDate?: string | null
}) {
  const allQuarters = QUARTERS.filter(q =>
    !quarterBeforeStart(q, year, startDate) || reviews.some(r => periodToYear(r.period) === year && periodToQuarter(r.period) === q)
  ).map((q) => {
    const review = reviews.find((r) => periodToYear(r.period) === year && periodToQuarter(r.period) === q)
    if (!review) return { q, review: null as Review | null, pct: null as number | null, hasScores: false }
    const { pct, hasScores } = computeReviewScore(
      reviewTemplates[review.id] ?? [],
      scores[review.id] ?? [],
      review.kpi_review_invitees ?? [],
    )
    return { q, review, pct: hasScores ? pct : null, hasScores }
  })
  const perQuarter = publishedOnly ? allQuarters.filter((x) => x.review) : allQuarters

  const scored = perQuarter.filter((x) => x.pct !== null) as { q: Quarter; pct: number }[]
  const yearPct = scored.length > 0 ? scored.reduce((a, x) => a + x.pct, 0) / scored.length : null
  const yearOutOf10 = yearPct !== null ? yearPct / 10 : null
  const band = yearOutOf10 !== null
    ? ratingScale.find((r) => r.score === Math.min(10, Math.max(1, Math.round(yearOutOf10))))?.label ?? ""
    : ""

  return (
    <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
      <div className="px-4 py-2.5 border-b border-border">
        <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Performance by quarter</p>
      </div>
      <div className={cn("grid grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-border", SUMMARY_COLS[perQuarter.length + 1])}>
        {perQuarter.map(({ q, review, pct }) => (
          <div key={q} className="px-4 py-3 flex flex-col gap-0.5">
            <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">Q{q}</span>
            <span className="text-[10px] text-muted-foreground">
              {review ? (STATUS_DISPLAY[review.status]?.label ?? "") : "Not set up"}
              {review && review.status !== "draft" && review.status_changed_at && ` · ${formatShortDate(review.status_changed_at)}`}
            </span>
            {pct !== null ? (
              <span className="text-lg font-bold text-foreground leading-tight">{fmtScore(pct)}<span className="text-xs font-medium text-muted-foreground">%</span></span>
            ) : (
              <span className="text-lg font-bold text-muted-foreground/40 leading-tight">—</span>
            )}
          </div>
        ))}
        <div className="px-4 py-3 flex flex-col gap-0.5 bg-primary/5 col-span-2 sm:col-span-1">
          <span className="text-[11px] font-semibold text-primary uppercase tracking-wider">Year</span>
          {yearPct !== null ? (
            <>
              <span className="text-lg font-bold text-foreground leading-tight">{fmtScore(yearPct)}<span className="text-xs font-medium text-muted-foreground">%</span></span>
              <span className="text-[10px] text-muted-foreground">
                ≈ {fmtScore(yearOutOf10!)}/10{band ? ` · ${band}` : ""} · avg of {scored.length} quarter{scored.length !== 1 ? "s" : ""}
              </span>
            </>
          ) : (
            <>
              <span className="text-lg font-bold text-muted-foreground/40 leading-tight">—</span>
              <span className="text-[10px] text-muted-foreground">No scores yet</span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function InviteeStatusBadge({ status }: { status: string }) {
  const m = INVITEE_STATUS[status] ?? INVITEE_STATUS.pending
  const Icon = m.icon as React.ElementType
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold", m.cls)}>
      <Icon size={10} /> {m.label}
    </span>
  )
}

function ScoringProgressBadge({ done, total }: { done: number; total: number }) {
  const [label, cls, Icon]: [string, string, React.ElementType] =
    done === 0 ? ["Not scored yet", "bg-amber-50 text-amber-700 border-amber-200", Clock]
    : done < total ? [`In progress · ${done}/${total}`, "bg-blue-50 text-blue-700 border-blue-200", Clock]
    : ["Scored", "bg-emerald-50 text-emerald-700 border-emerald-200", CheckCircle2]
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold", cls)}>
      <Icon size={10} /> {label}
    </span>
  )
}

function Avatar({ name, size = "md", photoUrl }: { name: string; size?: "sm" | "md" | "lg"; photoUrl?: string | null }) {
  const sizeCls = size === "sm" ? "w-6 h-6 text-[10px]" : size === "lg" ? "w-11 h-11 text-sm" : "w-8 h-8 text-xs"
  if (photoUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photoUrl}
        alt={name}
        className={cn("rounded-full object-cover shrink-0", sizeCls)}
      />
    )
  }
  const initials = name.split(" ").map(n => n[0] ?? "").join("").slice(0, 2).toUpperCase()
  const bg = AVATAR_COLORS[(name.charCodeAt(0) + (name.charCodeAt(1) ?? 0)) % AVATAR_COLORS.length]
  return (
    <div
      className={cn("rounded-full flex items-center justify-center font-bold shrink-0 text-white", sizeCls)}
      style={{ backgroundColor: bg }}
    >
      {initials}
    </div>
  )
}

// ─── Scorer Row ─────────────────────────────────────────────────────────────────

type RowSaver = { editing: boolean; save: () => Promise<boolean> }

function ScorerRow({ name, role, scoreObj, canEdit, item, onSave, rowKey, registry, onEditingChange }: {
  name: string; role: string; scoreObj: Score | undefined; canEdit: boolean
  item: TemplateItem; onSave: (score: number | null, comments: string) => Promise<boolean>
  rowKey: string; registry: React.MutableRefObject<Map<string, RowSaver>>
  onEditingChange: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [val, setVal]         = useState(scoreObj?.score?.toString() ?? "")
  const [comm, setComm]       = useState(scoreObj?.comments ?? "")
  const [editKey, setEditKey]   = useState(0)   // bump to reset the editor on Cancel
  const [saving, setSaving]   = useState(false)
  const hasScore = scoreObj?.score !== null && scoreObj?.score !== undefined

  async function handleSave() {
    setSaving(true)
    let ok = false
    try { ok = await onSave(val === "" ? null : Number(val), comm) } finally { setSaving(false) }
    // On failure stay in edit mode so what was typed isn't lost.
    if (ok) setEditing(false)
    return ok
  }

  // Let the card's header Save button save this row too while it is being edited.
  registry.current.set(rowKey, { editing, save: handleSave })
  useEffect(() => {
    onEditingChange()
    const map = registry.current
    return () => { map.delete(rowKey) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing])

  return (
    <div className="border-b border-border last:border-b-0">
      <div className="grid items-start gap-x-2 px-3 py-2.5" style={{ gridTemplateColumns: "minmax(120px,1fr) 64px minmax(100px,2fr) 20px" }}>
        <div className="flex items-center gap-2 min-w-0 pt-0.5">
          <Avatar name={name} size="sm" />
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate">{name}</div>
            <div className="text-[10px] text-muted-foreground">{role}</div>
          </div>
        </div>
        {canEdit && editing ? (
          <input
            type="number" min={item.min_score} max={item.max_score} step={0.5}
            value={val} onChange={e => setVal(e.target.value)} autoFocus
            className="w-full border border-primary rounded-md px-1.5 py-1 text-sm font-bold text-center bg-primary/5 text-primary focus:outline-none focus:ring-1 focus:ring-primary"
          />
        ) : canEdit ? (
          <button
            type="button" onClick={() => setEditing(true)}
            className={cn(
              "rounded-md px-1.5 py-1 text-sm font-bold text-center border transition-colors w-full",
              hasScore
                ? "border-border text-foreground hover:border-primary/50"
                : "border-dashed border-border text-muted-foreground hover:border-primary/50 hover:bg-primary/5",
            )}
          >
            {hasScore ? scoreObj!.score : "—"}
          </button>
        ) : (
          <div className="text-sm font-bold text-center pt-1">
            {hasScore ? scoreObj!.score : <span className="text-muted-foreground">—</span>}
          </div>
        )}
        {canEdit && editing ? (
          <RichTextEditor
            key={editKey} value={comm} onChange={setComm}
            placeholder="Add a comment or evidence…"
            minHeight="3.5rem"
            className="text-xs"
          />
        ) : (
          <div
            onClick={canEdit ? () => setEditing(true) : undefined}
            className={cn("text-xs leading-relaxed pt-0.5", canEdit && "cursor-pointer")}
          >
            {!isRichEmpty(scoreObj?.comments)
              ? <RichText value={scoreObj?.comments} className="text-foreground" />
              : <span className="text-muted-foreground italic">{canEdit ? "Click to add…" : "—"}</span>
            }
          </div>
        )}
        <div className="flex justify-center pt-2">
          <div className={cn("w-2 h-2 rounded-full shrink-0", hasScore ? "bg-emerald-500" : "bg-amber-300")} />
        </div>
      </div>
      {editing && canEdit && (
        <div className="px-3 pb-3 flex gap-2">
          <Button size="sm" onClick={handleSave} disabled={saving} className="h-7 text-xs gap-1 px-3">
            {saving ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Save
          </Button>
          <Button size="sm" variant="ghost"
            onClick={() => { setEditing(false); setVal(scoreObj?.score?.toString() ?? ""); setComm(scoreObj?.comments ?? ""); setEditKey(k => k + 1) }}
            className="h-7 text-xs px-3"
          >
            Cancel
          </Button>
        </div>
      )}
    </div>
  )
}

// ─── KPI Card ───────────────────────────────────────────────────────────────────

function KpiCard({ item, sectionName, scores, invitees, isHR, currentEmployeeId, onScoreChange, onEditItem, onDeleteItem, onResetItem }: {
  item: TemplateItem; sectionName: string
  scores: Score[]; invitees: ReviewInvitee[]; isHR: boolean; currentEmployeeId: string | null
  onScoreChange: (itemId: string, score: number | null, comments: string, scorerId: string | null) => Promise<boolean>
  onEditItem?: (itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onDeleteItem?: (itemId: string, title: string) => void
  onResetItem?: (itemId: string) => void
}) {
  const [editMode, setEditMode]     = useState(false)
  const [editTitle, setEditTitle]   = useState(item.title)
  const [editDesc, setEditDesc]     = useState(item.description ?? "")
  const [editMin, setEditMin]       = useState(item.min_score)
  const [editMax, setEditMax]       = useState(item.max_score)
  const [editSaving, setEditSaving] = useState(false)
  const rowSavers = useRef<Map<string, RowSaver>>(new Map())
  const [, setTick] = useState(0)
  const [headerSaving, setHeaderSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)

  const scoreMap = new Map<string, Score>()
  for (const s of scores) scoreMap.set(`${s.item_id}::${s.scorer_id ?? "hr"}`, s)

  const lastSaved = scores
    .filter(s => s.item_id === item.id && s.updated_at)
    .map(s => s.updated_at as string)
    .sort()
    .pop() ?? null
  const anyEditing = Array.from(rowSavers.current.values()).some(r => r.editing)

  async function saveAllRows() {
    setHeaderSaving(true)
    let ok = true
    try {
      for (const r of Array.from(rowSavers.current.values())) if (r.editing) ok = (await r.save()) && ok
    } finally { setHeaderSaving(false) }
    // Confirm to the user that everything is saved (failures show their own toast).
    if (ok) { setJustSaved(true); setTimeout(() => setJustSaved(false), 2500) }
  }

  // Only reviewers assigned to this item's section can score it. There is no
  // generic "HR / Admin" scorer — HR scores under their own name as a named
  // reviewer. The legacy HR row is shown ONLY if a null-scorer score already
  // exists, so historical/imported data is never hidden.
  const reviewers = assignedReviewers(invitees, item.section_id)
  const hrScoreObj = scoreMap.get(`${item.id}::hr`)
  const showHrRow = hrScoreObj !== undefined

  const numericScores: number[] = []
  if (hrScoreObj?.score != null) numericScores.push(hrScoreObj.score)
  for (const inv of reviewers) {
    const v = scoreMap.get(`${item.id}::${inv.invitee_id}`)?.score
    if (v != null) numericScores.push(v)
  }
  const avgScore = numericScores.length > 0
    ? numericScores.reduce((a, b) => a + b, 0) / numericScores.length
    : null

  const scorerRows: { key: string; name: string; role: string; scoreObj: Score | undefined; canEdit: boolean; scorerId: string | null }[] = []
  if (showHrRow) {
    scorerRows.push({ key: "hr", name: "HR / Admin", role: "HR", scoreObj: hrScoreObj, canEdit: isHR, scorerId: null })
  }
  for (const inv of reviewers) {
    scorerRows.push({
      key: inv.invitee_id,
      name: `${inv.invitee.first_name} ${inv.invitee.last_name}`,
      role: "Reviewer",
      scoreObj: scoreMap.get(`${item.id}::${inv.invitee_id}`),
      // HR can enter/edit any reviewer's score (backdated entry); a reviewer
      // scoring live can edit only their own row.
      canEdit: isHR || inv.invitee_id === currentEmployeeId,
      scorerId: inv.invitee_id,
    })
  }

  async function handleEditSave() {
    if (!onEditItem || !editTitle.trim()) return
    // Editing a global KPI here creates an override for THIS staff only.
    if (!item._custom && !window.confirm(
      "This change applies to this staff member's review only — not the global template. Continue?"
    )) return
    setEditSaving(true)
    await onEditItem(item.id, { title: editTitle.trim(), description: editDesc, min_score: editMin, max_score: editMax })
    setEditSaving(false)
    setEditMode(false)
  }

  return (
    <article className="border border-border rounded-xl overflow-hidden bg-card transition-shadow hover:shadow-sm">
      <div className="flex justify-between items-start px-5 py-4 bg-muted/20 border-b border-border gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1">
            <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
            <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
              {sectionName} · Max {editMode ? editMax : item.max_score}
            </span>
            {item._custom && (
              <span className="text-[9px] font-bold uppercase tracking-wider rounded-full bg-blue-50 text-blue-700 border border-blue-200 px-1.5 py-0.5">This staff only</span>
            )}
            {item._overridden && !item._custom && (
              <span className="text-[9px] font-bold uppercase tracking-wider rounded-full bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.5">Edited for this staff</span>
            )}
          </div>
          {editMode ? (
            <input
              autoFocus
              value={editTitle}
              onChange={e => setEditTitle(e.target.value)}
              className="w-full rounded-lg border border-primary bg-card px-3 py-1.5 text-[15px] font-semibold focus:outline-none focus:ring-1 focus:ring-primary"
            />
          ) : (
            <h3 className="font-semibold text-[15px] text-foreground leading-snug">{item.title}</h3>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {(isHR || scorerRows.some(r => r.canEdit)) && !editMode && (
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <span className={cn("whitespace-nowrap", justSaved && "text-emerald-600 font-medium")}>
                {justSaved ? "All changes saved" : lastSaved
                  ? `Saved ${new Date(lastSaved).toLocaleString("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`
                  : "Not saved yet"}
              </span>
              <button
                type="button"
                title={anyEditing ? "Save changes" : "Confirm everything is saved"}
                aria-label="Save changes"
                disabled={headerSaving}
                onClick={saveAllRows}
                className="w-7 h-7 rounded-lg border border-border flex items-center justify-center text-muted-foreground hover:text-primary hover:border-primary/60 transition-colors disabled:opacity-60"
              >
                {headerSaving ? <Loader2 size={12} className="animate-spin" /> : justSaved ? <Check size={12} className="text-emerald-600" /> : <Save size={12} />}
              </button>
            </div>
          )}
          {isHR && !editMode && (
            <button
              type="button"
              onClick={() => { setEditTitle(item.title); setEditDesc(item.description ?? ""); setEditMin(item.min_score); setEditMax(item.max_score); setEditMode(true) }}
              className="w-7 h-7 rounded-lg border border-border flex items-center justify-center text-muted-foreground hover:text-primary hover:border-primary/60 transition-colors"
            >
              <Pencil size={12} />
            </button>
          )}
          {avgScore !== null && !editMode && (
            <div className="text-right">
              <div className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Avg Score</div>
              <div className="text-2xl font-bold leading-none text-foreground">
                {avgScore % 1 === 0 ? avgScore : avgScore.toFixed(1)}
                <span className="text-muted-foreground font-medium text-sm"> / {item.max_score}</span>
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 divide-border">
        <div className="px-5 py-4 space-y-3">
          <div>
            <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">Description</h4>
            {editMode ? (
              <RichTextEditor value={editDesc} onChange={setEditDesc} minHeight="8rem" />
            ) : !isRichEmpty(item.description) ? (
              <RichText value={item.description} className="text-sm text-muted-foreground" />
            ) : (
              <p className="text-sm text-muted-foreground italic">No description provided.</p>
            )}
          </div>
          {editMode && (
            <div className="space-y-3">
              <div className="flex gap-4">
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1">Min Score</label>
                  <input
                    type="number" min={0} value={editMin}
                    onChange={e => setEditMin(Number(e.target.value))}
                    className="w-24 rounded-lg border border-border bg-card px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-muted-foreground block mb-1">Max Score</label>
                  <input
                    type="number" min={1} value={editMax}
                    onChange={e => setEditMax(Number(e.target.value))}
                    className="w-24 rounded-lg border border-border bg-card px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Button size="sm" onClick={handleEditSave} disabled={!editTitle.trim() || editSaving} className="h-7 text-xs gap-1">
                  {editSaving ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Save
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditMode(false)} className="h-7 text-xs">Cancel</Button>
                <div className="ml-auto flex items-center gap-2">
                  {onResetItem && (item._overridden || item._custom) && (
                    <button
                      type="button"
                      onClick={() => onResetItem(item.id)}
                      className="flex items-center gap-1 text-xs text-muted-foreground hover:text-primary transition-colors px-2 py-1.5 rounded-lg border border-border hover:border-primary/60"
                    >
                      <RotateCcw size={11} /> {item._custom ? "Remove (custom)" : "Reset to template"}
                    </button>
                  )}
                  {onDeleteItem && !item._custom && (
                    <button
                      type="button"
                      onClick={() => onDeleteItem(item.id, item.title)}
                      className="flex items-center gap-1 text-xs text-destructive hover:opacity-70 transition-opacity px-2 py-1.5 rounded-lg border border-destructive/30 hover:bg-destructive/5"
                    >
                      <Trash2 size={11} /> Remove for this staff
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="px-5 pb-4 space-y-3">
          <h4 className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Scoring</h4>
          <div className="border border-border rounded-xl overflow-hidden">
            <div className="grid items-center gap-x-2 px-3 py-2 bg-muted/30 border-b border-border" style={{ gridTemplateColumns: "minmax(120px,1fr) 64px minmax(100px,2fr) 20px" }}>
              <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Person</span>
              <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider text-center">Score</span>
              <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Comment</span>
              <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider text-center">✓</span>
            </div>
            {scorerRows.length === 0
              ? <div className="px-3 py-4 text-xs text-muted-foreground text-center italic">No reviewers assigned to this section.</div>
              : scorerRows.map(row => (
                  <ScorerRow
                    key={row.key} name={row.name} role={row.role}
                    scoreObj={row.scoreObj} canEdit={row.canEdit} item={item}
                    onSave={(score, comm) => onScoreChange(item.id, score, comm, row.scorerId)}
                    rowKey={row.key} registry={rowSavers} onEditingChange={() => setTick(t => t + 1)}
                  />
                ))
            }
            <div className="px-3 py-2.5 border-t border-dashed border-border bg-muted/10 flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                Final score is the average of all submitted scores
              </span>
            </div>
          </div>
          {avgScore !== null && (
            <div className="px-4 py-3 bg-primary/5 border border-primary/20 rounded-xl flex items-center justify-between">
              <span className="text-[11px] font-semibold text-primary uppercase tracking-wider">Final Score</span>
              <span className="text-xl font-bold text-primary">
                {avgScore % 1 === 0 ? avgScore : avgScore.toFixed(1)}
                <span className="text-primary/60 font-medium text-sm"> / {item.max_score}</span>
              </span>
            </div>
          )}
        </div>
      </div>
    </article>
  )
}

// ─── Section Accordion ──────────────────────────────────────────────────────────

function SectionAccordion({ section, scores, invitees, isHR, currentEmployeeId, onScoreChange, onAddItem, onEditItem, onDeleteItem, onResetItem, onCopyItems, copySources, defaultOpen }: {
  section: TemplateSection; scores: Score[]; invitees: ReviewInvitee[]
  isHR: boolean; currentEmployeeId: string | null
  onScoreChange: (itemId: string, score: number | null, comments: string, scorerId: string | null) => Promise<boolean>
  onAddItem?: (sectionId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onEditItem?: (itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onDeleteItem?: (itemId: string, title: string) => void
  onResetItem?: (itemId: string) => void
  onCopyItems?: (fromReviewId: string, sectionId: string) => Promise<void>
  copySources?: { reviewId: string; period: string; count: number }[]
  defaultOpen?: boolean
}) {
  const [open, setOpen]           = useState(defaultOpen ?? false)
  const [showAdd, setShowAdd]     = useState(false)
  const [newTitle, setNewTitle]   = useState("")
  const [newDesc, setNewDesc]     = useState("")
  const [newMax, setNewMax]       = useState(10)
  const [addSaving, setAddSaving] = useState(false)
  const [copyBusy, setCopyBusy]   = useState<string | null>(null)

  const items = section.kpi_template_items ?? []
  const sectionMax = items.reduce((a, i) => a + i.max_score, 0)
  const scoreMap = new Map<string, Score>()
  for (const s of scores) scoreMap.set(`${s.item_id}::${s.scorer_id ?? "hr"}`, s)

  // Reviewers assigned to this section score every item in it. An HR/Admin
  // score (scorer_id null) also counts where present or on HR sections.
  const reviewers = assignedReviewers(invitees, section.id)
  // No generic HR/Admin scorer — only surface it if a legacy null-scorer score exists.
  const sectionHasHr = items.some(i => scoreMap.get(`${i.id}::hr`) !== undefined)

  const sectionCurrent = items.reduce((total, item) => {
    const vals: number[] = []
    const hrv = scoreMap.get(`${item.id}::hr`)?.score
    if (hrv != null) vals.push(hrv)
    for (const inv of reviewers) {
      const v = scoreMap.get(`${item.id}::${inv.invitee_id}`)?.score
      if (v != null) vals.push(v)
    }
    if (vals.length === 0) return total
    return total + vals.reduce((a, b) => a + b, 0) / vals.length
  }, 0)

  const progressPct = sectionMax > 0 ? Math.min(100, (sectionCurrent / sectionMax) * 100) : 0
  const cfg = SECTION_CONFIG[section.position] ?? { icon: BarChart3, colorClass: "text-primary", label: section.title }
  const SectionIcon = cfg.icon
  const sectionLabel = section.title?.trim() ? section.title : cfg.label

  const scorerNames = [
    ...(sectionHasHr ? ["HR / Admin"] : []),
    ...reviewers.map(i => i.invitee.first_name),
  ].join(", ")

  return (
    <div className={cn("rounded-xl border bg-card overflow-hidden transition-all", open ? "border-border shadow-md" : "border-border shadow-sm")}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            setOpen(o => !o)
          }
        }}
        className={cn("w-full flex items-center gap-3 px-5 py-4 text-left transition-colors cursor-pointer select-none", open ? "border-b border-border" : "hover:bg-muted/20")}
      >
        <SectionIcon size={18} className={cn("shrink-0", cfg.colorClass)} />
        <div className="flex-1 min-w-0">
          <p className="font-bold text-[14px] text-foreground leading-snug">{sectionLabel}</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {items.length} item{items.length !== 1 ? "s" : ""} · max {sectionMax} pts
            {scorerNames ? ` · ${scorerNames}` : " · No reviewers assigned"}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0" onClick={e => e.stopPropagation()}>
          <div className="w-24 h-1.5 bg-muted rounded-full overflow-hidden hidden sm:block">
            <div className="h-full bg-primary rounded-full transition-all duration-300" style={{ width: `${progressPct}%` }} />
          </div>
          <span className="text-sm font-bold text-foreground min-w-[52px] text-right">
            {fmtScore(sectionCurrent)}<span className="text-muted-foreground font-medium text-xs">/{sectionMax}</span>
          </span>
        </div>
        {isHR && (
          <Button size="sm" variant="outline" onClick={e => { e.stopPropagation(); setOpen(true); setShowAdd(true) }} className="h-7 text-xs gap-1.5 shrink-0 hidden sm:inline-flex">
            <Plus size={11} /> Add KPI (this staff)
          </Button>
        )}
        <div className={cn("w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground transition-transform shrink-0", !open && "-rotate-90")}>
          <ChevronDown size={14} />
        </div>
      </div>

      {open && (
        <div className="bg-[#FAFBFC] p-5 flex flex-col gap-4">
          {isHR && onCopyItems && copySources && copySources.length > 0 && (
            <div className="rounded-xl border border-dashed border-primary/30 bg-primary/5 p-3 flex flex-wrap items-center gap-2">
              <Copy size={13} className="text-primary shrink-0" />
              <span className="text-xs text-muted-foreground">Copy this staff member&apos;s KPIs (titles &amp; descriptions only) from:</span>
              {copySources.map(cs => (
                <Button key={cs.reviewId} size="sm" variant="outline" disabled={copyBusy !== null}
                  onClick={async () => { setCopyBusy(cs.reviewId); await onCopyItems(cs.reviewId, section.id); setCopyBusy(null) }}
                  className="h-7 text-xs gap-1">
                  {copyBusy === cs.reviewId ? <Loader2 size={10} className="animate-spin" /> : <Copy size={10} />} {cs.period} ({cs.count})
                </Button>
              ))}
            </div>
          )}
          {items.length === 0 && !showAdd ? (
            <div className="border-2 border-dashed border-border rounded-xl p-8 text-center bg-card">
              <div className="w-10 h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto mb-3">
                <BarChart3 size={18} />
              </div>
              <p className="font-semibold text-sm">No KPIs in this section for this staff member</p>
              {isHR && <button type="button" onClick={() => setShowAdd(true)} className="mt-2 text-xs text-primary hover:underline">+ Add a KPI for this staff member</button>}
            </div>
          ) : (
            items.map((item) => (
              <KpiCard
                key={item.id} item={item} sectionName={sectionLabel}
                scores={scores} invitees={invitees} isHR={isHR} currentEmployeeId={currentEmployeeId}
                onScoreChange={onScoreChange} onEditItem={onEditItem} onDeleteItem={onDeleteItem} onResetItem={onResetItem}
              />
            ))
          )}

          {isHR && showAdd && (
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-3">
              <p className="text-sm font-semibold">New KPI — this staff member only</p>
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">KPI Name</label>
                <input autoFocus value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="e.g. Client satisfaction score"
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Description</label>
                <RichTextEditor value={newDesc} onChange={setNewDesc} placeholder="What does this KPI measure?" />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">Max Score</label>
                <input type="number" min={1} value={newMax} onChange={e => setNewMax(Number(e.target.value))}
                  className="w-20 rounded-lg border border-border bg-card px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={!newTitle.trim() || addSaving}
                  onClick={async () => {
                    if (!onAddItem || !newTitle.trim()) return
                    setAddSaving(true)
                    await onAddItem(section.id, { title: newTitle.trim(), description: newDesc, min_score: 0, max_score: newMax })
                    setNewTitle(""); setNewDesc(""); setNewMax(10); setShowAdd(false); setAddSaving(false)
                  }}
                  className="gap-1 h-7 text-xs"
                >
                  {addSaving ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Add KPI
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setShowAdd(false); setNewTitle(""); setNewDesc("") }} className="h-7 text-xs">Cancel</Button>
              </div>
            </div>
          )}

          {isHR && !showAdd && items.length > 0 && (
            <button type="button" onClick={() => setShowAdd(true)}
              className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border py-3 text-xs text-muted-foreground hover:border-primary/50 hover:text-primary hover:bg-primary/5 transition-colors"
            >
              <Plus size={13} /> Add KPI (this staff member only)
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Invitee Panel ──────────────────────────────────────────────────────────────

function InviteePanel({ review, allEmployees, template, onAddInvitee, onRemoveInvitee, onSetSections }: {
  review: Review; allEmployees: Employee[]; template: TemplateSection[]
  onAddInvitee: (reviewId: string, ids: string[], sendEmail: boolean, sectionIds: string[]) => Promise<void>
  onSetSections: (reviewId: string, reviewInviteeId: string, sectionIds: string[]) => Promise<void>
  onRemoveInvitee: (reviewId: string, id: string) => Promise<void>
}) {
  const [showPanel, setShowPanel] = useState(false)
  const [selected, setSelected]   = useState<string[]>([])
  const [adding, setAdding]       = useState(false)
  const [sendEmail, setSendEmail] = useState(false)
  const [addSections, setAddSections] = useState<string[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editSections, setEditSections] = useState<string[]>([])
  const [savingSections, setSavingSections] = useState(false)

  const invitees   = review.kpi_review_invitees ?? []
  const alreadyIds = new Set(invitees.map(i => i.invitee_id))
  const available  = allEmployees.filter(e => !alreadyIds.has(e.id) && e.id !== review.employee_id)
  const sections   = [...template].sort((a, b) => a.position - b.position)
  const secName    = (s: TemplateSection) => (s.title?.trim() ? s.title : SECTION_CONFIG[s.position]?.label ?? "Section")

  function toggle(list: string[], id: string) {
    return list.includes(id) ? list.filter(x => x !== id) : [...list, id]
  }

  async function handleAdd() {
    if (!selected.length) return
    setAdding(true)
    await onAddInvitee(review.id, selected, sendEmail, addSections)
    setSelected([]); setAddSections([]); setAdding(false); setShowPanel(false)
  }

  async function handleSaveSections(reviewInviteeId: string) {
    setSavingSections(true)
    await onSetSections(review.id, reviewInviteeId, editSections)
    setSavingSections(false)
    setEditingId(null)
  }

  return (
    <div className="mb-4 space-y-2">
      <div className="px-4 py-3 bg-card border border-border rounded-xl shadow-sm space-y-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-muted-foreground">Reviewers</span>
          <Button size="sm" variant="outline" onClick={() => setShowPanel(o => !o)} className="h-7 text-xs gap-1 ml-auto shrink-0">
            <UserPlus size={12} /> Add reviewer
          </Button>
        </div>
        {invitees.length === 0 && <p className="text-xs text-muted-foreground italic">None added yet</p>}
        {invitees.map(inv => {
          const assigned = (inv.kpi_review_invitee_sections ?? []).map(s => s.section_id)
          const isEditing = editingId === inv.id
          return (
            <div key={inv.id} className="rounded-lg border border-border bg-muted/10 px-3 py-2">
              <div className="flex items-center gap-2">
                <Avatar name={`${inv.invitee.first_name} ${inv.invitee.last_name}`} size="sm" />
                <span className="text-xs font-medium">{inv.invitee.first_name} {inv.invitee.last_name}</span>
                <InviteeStatusBadge status={inv.status} />
                <span className="text-[10px] text-muted-foreground">
                  {assigned.length} section{assigned.length !== 1 ? "s" : ""}
                </span>
                <button
                  type="button"
                  onClick={() => { setEditingId(isEditing ? null : inv.id); setEditSections(assigned) }}
                  className="ml-auto text-[11px] text-primary hover:underline"
                >
                  {isEditing ? "Close" : "Sections"}
                </button>
                <button type="button" onClick={() => onRemoveInvitee(review.id, inv.invitee_id)} className="text-muted-foreground hover:text-destructive transition-colors">
                  <X size={12} />
                </button>
              </div>
              {isEditing && (
                <div className="mt-2 pt-2 border-t border-border space-y-2">
                  <p className="text-[11px] font-semibold text-muted-foreground">Sections this reviewer may score:</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {sections.map(s => (
                      <label key={s.id} className="flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5 cursor-pointer">
                        <input type="checkbox" checked={editSections.includes(s.id)}
                          onChange={() => setEditSections(prev => toggle(prev, s.id))}
                          className="h-3.5 w-3.5 rounded border-border accent-primary shrink-0" />
                        <span className="text-xs truncate">{secName(s)}</span>
                      </label>
                    ))}
                    {sections.length === 0 && <p className="text-xs text-muted-foreground italic">No sections in the template yet.</p>}
                  </div>
                  <Button size="sm" onClick={() => handleSaveSections(inv.id)} disabled={savingSections} className="h-7 text-xs gap-1">
                    {savingSections ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Save sections
                  </Button>
                </div>
              )}
            </div>
          )
        })}
      </div>

      {showPanel && (
        <div className="rounded-xl border border-border bg-card p-4 space-y-3 shadow-sm">
          <p className="text-xs font-semibold text-muted-foreground">Select reviewers to add:</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-36 overflow-y-auto">
            {available.map(emp => (
              <button key={emp.id} type="button"
                onClick={() => setSelected(prev => toggle(prev, emp.id))}
                className={cn("flex items-center gap-2 rounded-lg border px-2 py-1.5 text-xs text-left transition-colors",
                  selected.includes(emp.id) ? "border-primary bg-primary/10 text-primary" : "border-border bg-card hover:bg-muted/40")}
              >
                <Avatar name={`${emp.first_name} ${emp.last_name}`} size="sm" photoUrl={emp.profile_photo_url} />
                {emp.first_name} {emp.last_name}
              </button>
            ))}
            {available.length === 0 && <p className="text-xs text-muted-foreground col-span-3 italic">All employees already added</p>}
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-muted-foreground">Assign sections they may score:</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {sections.map(s => (
                <label key={s.id} className="flex items-center gap-2 rounded-md border border-border bg-muted/10 px-2 py-1.5 cursor-pointer">
                  <input type="checkbox" checked={addSections.includes(s.id)}
                    onChange={() => setAddSections(prev => toggle(prev, s.id))}
                    className="h-3.5 w-3.5 rounded border-border accent-primary shrink-0" />
                  <span className="text-xs truncate">{secName(s)}</span>
                </label>
              ))}
              {sections.length === 0 && <p className="text-xs text-muted-foreground italic">No sections in the template yet.</p>}
            </div>
          </div>

          <label className="flex items-start gap-2 rounded-lg border border-border bg-muted/10 px-3 py-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={sendEmail}
              onChange={e => setSendEmail(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border accent-primary shrink-0"
            />
            <span className="text-xs text-muted-foreground leading-relaxed">
              <span className="font-semibold text-foreground">Email invitees to score</span> — sends a link asking them to submit scores.
              Leave unchecked for backdated reviews already scored elsewhere.
            </span>
          </label>
          <div className="flex gap-2">
            <Button size="sm" onClick={handleAdd} disabled={!selected.length || adding} className="h-7 text-xs gap-1">
              {adding ? <Loader2 size={10} className="animate-spin" /> : <Send size={10} />}
              {sendEmail ? `Add & email (${selected.length})` : `Add (${selected.length})`}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setShowPanel(false); setSelected([]); setAddSections([]) }} className="h-7 text-xs">Cancel</Button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Confirm Delete Modal ───────────────────────────────────────────────────────

function ConfirmDeleteModal({ onConfirm, onCancel, deleting }: {
  onConfirm: () => void; onCancel: () => void; deleting: boolean
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onCancel() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onCancel])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onCancel}>
      <div className="w-full max-w-sm rounded-2xl bg-card border border-border p-6 shadow-xl space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-full bg-destructive/10 flex items-center justify-center shrink-0">
            <Trash2 size={16} className="text-destructive" />
          </div>
          <div>
            <p className="font-bold text-sm">Delete KPI Review</p>
            <p className="text-xs text-muted-foreground mt-1">This will permanently delete the review and all associated scores and invitees. This cannot be undone.</p>
          </div>
        </div>
        <div className="flex gap-2 justify-end">
          <Button size="sm" variant="outline" onClick={onCancel} disabled={deleting} className="h-8 text-xs">Cancel</Button>
          <Button size="sm" onClick={onConfirm} disabled={deleting} className="h-8 text-xs gap-1 bg-destructive hover:bg-destructive/90 text-destructive-foreground">
            {deleting ? <Loader2 size={10} className="animate-spin" /> : <Trash2 size={10} />}
            Delete
          </Button>
        </div>
      </div>
    </div>
  )
}

// ─── Create Review Modal ────────────────────────────────────────────────────────

function CreateReviewModal({ employees, currentPeriod, selectedYear, preselectedEmployeeId, preselectedSlot, onSave, onClose, saving }: {
  employees: Employee[]; currentPeriod: string; selectedYear: number
  preselectedEmployeeId?: string; preselectedSlot?: Slot
  onSave: (d: { employee_id: string; period: string; title: string; deadline: string }) => Promise<void>
  onClose: () => void; saving: boolean
}) {
  const [employeeId, setEmployeeId] = useState(preselectedEmployeeId ?? employees[0]?.id ?? "")
  // Default to the picked quarter in the selected year; otherwise the current
  // period if it's in the selected year, else Q1 of the selected year.
  const defaultPeriodFor = (empId: string) =>
    employees.find(e => e.id === empId)?.status === "onboarding"
      ? "Month 1"
      : periodToYear(currentPeriod) === selectedYear ? currentPeriod : `Q1 ${selectedYear}`
  const [period, setPeriod]         = useState(
    preselectedSlot
      ? slotPeriod(preselectedSlot, selectedYear)
      : defaultPeriodFor(preselectedEmployeeId ?? employees[0]?.id ?? "")
  )
  const employeeOnboarding = employees.find(e => e.id === employeeId)?.status === "onboarding"
  const [customTitle, setCustomTitle] = useState<string | null>(null)
  const [deadline, setDeadline]     = useState("")

  const autoTitle = useMemo(() => {
    const sel = employees.find(e => e.id === employeeId)
    return sel ? `${sel.first_name} ${sel.last_name} — ${period} Review` : `${period} Performance Review`
  }, [employeeId, period, employees])
  const title = customTitle ?? autoTitle

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-card border border-border p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-lg">Create KPI Review</h2>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors"><X size={18} /></button>
        </div>
        <div className="space-y-3">
          <div>
            <label className="text-xs font-semibold text-muted-foreground block mb-1.5">Employee</label>
            <select value={employeeId} onChange={e => { setEmployeeId(e.target.value); setPeriod(defaultPeriodFor(e.target.value)) }}
              className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            >
              {employees.map(e => <option key={e.id} value={e.id}>{e.first_name} {e.last_name}{e.status === "onboarding" ? " (onboarding)" : ""}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-semibold text-muted-foreground block mb-1.5">Period</label>
            {employeeOnboarding || (employees.find(e => e.id === employeeId)?.show_onboarding_kpi && isMonthPeriod(period)) ? (
              <select value={period} onChange={e => setPeriod(e.target.value)}
                className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                {MONTH_SLOTS.map(sl => <option key={sl} value={slotPeriod(sl, selectedYear)}>{slotPeriod(sl, selectedYear)}</option>)}
              </select>
            ) : (
              <input value={period} onChange={e => setPeriod(e.target.value)} placeholder="e.g. Q1 2026"
                className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
            )}
          </div>
          <div>
            <label className="text-xs font-semibold text-muted-foreground block mb-1.5">Title</label>
            <input value={title} onChange={e => setCustomTitle(e.target.value)}
              className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
          </div>
          <div>
            <label className="text-xs font-semibold text-muted-foreground block mb-1.5">Scoring Deadline</label>
            <input type="date" value={deadline} onChange={e => setDeadline(e.target.value)}
              className="w-full rounded-xl border border-border bg-card px-3 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
          </div>
        </div>
        <div className="flex gap-2 pt-1">
          <Button className="flex-1" onClick={() => onSave({ employee_id: employeeId, period, title, deadline })} disabled={saving || !employeeId || !period || !title}>
            {saving ? <Loader2 size={14} className="animate-spin mr-2" /> : null} Create Review
          </Button>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </div>
  )
}

// ─── Final Comments ─────────────────────────────────────────────────────────────

/** Plain-language reason a save failed (network, signed out, or the server's message). */
async function saveErrorReason(res: Response | null): Promise<string> {
  if (!res) return "can't reach the server, check your connection and try again."
  if (res.status === 401) return "your session has expired. What you typed is still on screen: copy it, then refresh the page, sign in and save again."
  const data = await res.json().catch(() => null)
  return (typeof data?.error === "string" && data.error ? data.error : `error ${res.status}`) + (res.status >= 500 ? " — please try again." : "")
}

function FinalCommentRow({ name, role, comment, canEdit, onSave }: {
  name: string; role: string; comment: string; canEdit: boolean
  onSave: (text: string) => Promise<void>
}) {
  const [val, setVal] = useState(comment)
  const [saving, setSaving] = useState(false)
  const [editKey, setEditKey] = useState(0)   // bump to reload the editor from saved text
  // Re-sync the field when the saved comment changes (e.g. after reload) —
  // React's "adjust state during render" pattern, no effect needed.
  const [syncedComment, setSyncedComment] = useState(comment)
  if (comment !== syncedComment) { setSyncedComment(comment); setVal(comment); setEditKey(k => k + 1) }
  const dirty = val !== comment

  return (
    <div className="px-5 py-3">
      <div className="flex items-center gap-2 mb-1.5">
        <Avatar name={name} size="sm" />
        <span className="text-xs font-semibold">{name}</span>
        <span className="text-[10px] text-muted-foreground">{role}</span>
      </div>
      {canEdit ? (
        <>
          <RichTextEditor
            key={editKey} value={val} onChange={setVal}
            placeholder="Add a final comment…"
            minHeight="3.5rem"
          />
          {dirty && (
            <div className="mt-1.5 flex gap-2">
              <Button size="sm" disabled={saving} onClick={async () => { setSaving(true); try { await onSave(val) } finally { setSaving(false) } }} className="h-7 text-xs gap-1">
                {saving ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { setVal(comment); setEditKey(k => k + 1) }} className="h-7 text-xs">Cancel</Button>
            </div>
          )}
        </>
      ) : (
        !isRichEmpty(comment)
          ? <RichText value={comment} className="text-sm text-muted-foreground" />
          : <p className="text-sm text-muted-foreground italic">No final comment</p>
      )}
    </div>
  )
}

function FinalComments({ invitees, comments, scores, isHR, currentEmployeeId, onSave }: {
  invitees: ReviewInvitee[]; comments: FinalComment[]; scores: Score[]
  isHR: boolean; currentEmployeeId: string | null
  onSave: (authorId: string | null, comment: string) => Promise<void>
}) {
  const byAuthor = new Map<string, FinalComment>()
  for (const c of comments) if (c.author_id) byAuthor.set(c.author_id, c)

  // Only reviewers who submitted at least one numeric score can leave a final
  // comment. Anyone who already left one is always kept (never hide saved data).
  const scoredIds = new Set(
    scores.filter(s => s.scorer_id != null && s.score != null).map(s => s.scorer_id as string)
  )
  // The viewer's own row (when they are an active reviewer) always shows, so
  // they can write their closing remarks before or after scoring.
  const rows = invitees
    .filter(i => scoredIds.has(i.invitee_id) || (byAuthor.get(i.invitee_id)?.comment ?? "") !== ""
      || (i.invitee_id === currentEmployeeId && (i.status === "accepted" || i.status === "completed")))
    .map(i => ({ key: i.invitee_id, authorId: i.invitee_id, name: `${i.invitee.first_name} ${i.invitee.last_name}`, role: "Reviewer" }))

  // Reviewers (non-HR view) see their own editable row plus any comment already left.
  const visible = isHR ? rows : rows.filter(r => r.authorId === currentEmployeeId || (byAuthor.get(r.authorId)?.comment ?? "") !== "")
  const withComment = visible.filter(r => (byAuthor.get(r.authorId)?.comment ?? "") !== "").length

  // Nothing to show to staff / read-only viewers until a reviewer has written something.
  if (!isHR && visible.length === 0) return null

  return <FinalCommentsAccordion visible={visible} byAuthor={byAuthor} withComment={withComment} isHR={isHR} currentEmployeeId={currentEmployeeId} onSave={onSave} />
}

function FinalCommentsAccordion({ visible, byAuthor, withComment, isHR, currentEmployeeId, onSave }: {
  visible: { key: string; authorId: string; name: string; role: string }[]
  byAuthor: Map<string, FinalComment>
  withComment: number
  isHR: boolean; currentEmployeeId: string | null
  onSave: (authorId: string | null, comment: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)

  return (
    <div className={cn("rounded-2xl border bg-card overflow-hidden transition-all", open ? "border-border shadow-md" : "border-border shadow-sm")}>
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(o => !o) } }}
        className={cn("w-full flex items-center gap-3 px-5 py-4 text-left transition-colors cursor-pointer select-none", open ? "border-b border-border bg-muted/20" : "hover:bg-muted/20")}
      >
        <FileText size={16} className="text-primary shrink-0" />
        <div className="flex-1 min-w-0">
          <h3 className="font-bold text-[14px] leading-snug">Final Comments</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Closing remarks from each reviewer{visible.length > 0 ? ` · ${withComment}/${visible.length} written` : ""}.
          </p>
        </div>
        <div className={cn("w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground transition-transform shrink-0", !open && "-rotate-90")}>
          <ChevronDown size={14} />
        </div>
      </div>

      {open && (
        <div className="divide-y divide-border">
          {visible.length === 0 ? (
            <p className="px-5 py-4 text-xs text-muted-foreground italic">No reviewers have scored this review yet.</p>
          ) : visible.map(r => (
            <FinalCommentRow
              key={r.key} name={r.name} role={r.role}
              comment={byAuthor.get(r.authorId)?.comment ?? ""}
              canEdit={isHR || r.authorId === currentEmployeeId}
              onSave={(text) => onSave(r.authorId, text)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// ─── Action Points ──────────────────────────────────────────────────────────────

// Action points as staff and managers see them: only text HR has approved
// (AI-drafted, then checked and edited by HR — see ActionPointsEditor).
function ActionPoints({ isHR, isOwnReview, actionPoints, generatedAt }: {
  isHR: boolean
  /** The viewer is the staff member being reviewed — address them directly. */
  isOwnReview: boolean
  actionPoints?: string | null
  generatedAt?: string | null
}) {
  const [open, setOpen] = useState(false)
  const points = (actionPoints ?? "")
    .split("\n")
    .map(l => l.replace(/^\s*[-*•]\s?/, "").trim())
    .filter(Boolean)

  return (
    <div className="rounded-xl border bg-card overflow-hidden shadow-sm border-border">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(o => !o) } }}
        className={cn("w-full flex items-center gap-3 px-5 py-4 text-left transition-colors cursor-pointer select-none", open ? "border-b border-border" : "hover:bg-muted/20")}
      >
        <ListChecks size={18} className="shrink-0 text-primary" />
        <div className="flex-1 min-w-0">
          <p className="font-bold text-[14px] text-foreground leading-snug">Action Points</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {isOwnReview
              ? "What you should work on next quarter to improve your score"
              : "What this staff member should work on next quarter to improve their score"}
          </p>
        </div>
        {generatedAt && (
          <span className="hidden sm:inline-flex items-center gap-1 text-[10px] text-muted-foreground shrink-0">
            <Sparkles size={11} className="text-primary" /> AI-assisted, reviewed by HR
          </span>
        )}
        <div className={cn("w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground transition-transform shrink-0", !open && "-rotate-90")}>
          <ChevronDown size={14} />
        </div>
      </div>

      {open && (
        <div className="bg-[#FAFBFC] p-5">
          {points.length > 0 ? (
            <ul className="space-y-2">
              {points.map((p, i) => (
                <li key={i} className="flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5">
                  <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
                  <span className="text-sm text-foreground">{p}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="border-2 border-dashed border-border rounded-xl p-8 text-center bg-card">
              <div className="w-10 h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center mx-auto mb-3">
                <Sparkles size={18} />
              </div>
              <p className="font-semibold text-sm">No action points yet</p>
              <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
                {isHR
                  ? "HR drafts and approves these after publishing the review."
                  : isOwnReview
                    ? "These appear once HR has reviewed and approved them."
                    : "These appear once HR has reviewed and approved them."}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Quarter Panel (within staff row) ──────────────────────────────────────────

function QuarterPanel({ review, template, scores, finalComments, allEmployees, currentEmployeeId, isHR, onScoreChange, onSaveFinalComment, onAddInvitee, onRemoveInvitee, onSetSections, onStatusChange, onDelete, onAddItem, onEditItem, onRemoveItem, onResetItem, onCopyItems, otherReviews, onUpdateReviewDetails }: {
  review: Review; template: TemplateSection[]; scores: Score[]; finalComments: FinalComment[]
  allEmployees: Employee[]; currentEmployeeId: string | null; isHR: boolean
  onScoreChange: (reviewId: string, itemId: string, score: number | null, comments: string, scorerId: string | null) => Promise<boolean>
  onSaveFinalComment: (reviewId: string, authorId: string | null, comment: string) => Promise<void>
  onAddInvitee: (reviewId: string, ids: string[], sendEmail: boolean, sectionIds: string[]) => Promise<void>
  onSetSections: (reviewId: string, reviewInviteeId: string, sectionIds: string[]) => Promise<void>
  onRemoveInvitee: (reviewId: string, id: string) => Promise<void>
  onStatusChange: (reviewId: string, status: string) => Promise<void>
  onDelete: (reviewId: string) => void
  onAddItem?: (reviewId: string, sectionId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onEditItem?: (reviewId: string, itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onRemoveItem?: (reviewId: string, itemId: string, title: string) => void
  onResetItem?: (reviewId: string, itemId: string) => void
  onCopyItems?: (reviewId: string, fromReviewId: string, sectionId: string) => Promise<void>
  otherReviews?: { id: string; period: string; sections: { title: string; count: number }[] }[]
  onUpdateReviewDetails?: (reviewId: string, data: { title: string; period: string; deadline: string | null; status_changed_at?: string | null }) => Promise<void>
}) {
  const invitees       = review.kpi_review_invitees ?? []
  // `template` is this review's merged template (global + overrides − hidden + custom).
  const reviewTemplate = template

  const [editDetails, setEditDetails]   = useState(false)
  const [detailTitle, setDetailTitle]   = useState(review.title)
  const [detailPeriod, setDetailPeriod] = useState(review.period)
  const [detailDeadline, setDetailDeadline] = useState(review.deadline ?? "")
  const [detailStatusDate, setDetailStatusDate] = useState(toDateInput(review.status_changed_at))
  const [savingDetails, setSavingDetails]   = useState(false)

  async function handleSaveDetails() {
    if (!onUpdateReviewDetails || !detailTitle.trim() || !detailPeriod.trim()) return
    setSavingDetails(true)
    await onUpdateReviewDetails(review.id, {
      title: detailTitle.trim(),
      period: detailPeriod.trim(),
      deadline: detailDeadline || null,
      // Noon UTC so the date doesn't shift across timezones
      ...(review.status !== "draft" && detailStatusDate !== toDateInput(review.status_changed_at)
        ? { status_changed_at: detailStatusDate ? `${detailStatusDate}T12:00:00Z` : null } : {}),
    })
    setSavingDetails(false)
    setEditDetails(false)
  }

  const overallMax = reviewTemplate.reduce((a, s) => a + s.kpi_template_items.reduce((b, i) => b + i.max_score, 0), 0)
  const scoreMap = new Map<string, Score>()
  for (const s of scores) scoreMap.set(`${s.item_id}::${s.scorer_id ?? "hr"}`, s)
  const overallCurrent = reviewTemplate.reduce((total, section) => {
    const revs = assignedReviewers(invitees, section.id)
    return total + (section.kpi_template_items ?? []).reduce((a, item) => {
      const vals: number[] = []
      const hrv = scoreMap.get(`${item.id}::hr`)?.score
      if (hrv != null) vals.push(hrv)
      for (const inv of revs) {
        const v = scoreMap.get(`${item.id}::${inv.invitee_id}`)?.score
        if (v != null) vals.push(v)
      }
      return a + (vals.length > 0 ? vals.reduce((x, y) => x + y, 0) / vals.length : 0)
    }, 0)
  }, 0)

  const statusInfo = STATUS_DISPLAY[review.status] ?? STATUS_DISPLAY.draft
  const inviteeNames = invitees.map(i => `${i.invitee.first_name} ${i.invitee.last_name}`).join(", ")

  return (
    <div className="space-y-4">
      {/* Review meta strip */}
      <div className="flex flex-wrap items-center gap-3 bg-card border border-border rounded-xl px-4 py-3 shadow-sm">
        {inviteeNames && (
          <div className="flex flex-col gap-0.5">
            <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Scorers</span>
            <span className="text-xs font-medium">{inviteeNames}</span>
          </div>
        )}
        {overallMax > 0 && (
          <>
            {inviteeNames && <div className="hidden sm:block w-px h-8 bg-border" />}
            <div className="flex flex-col gap-0.5">
              <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Total Score</span>
              <span className="text-sm font-bold">{fmtScore(overallCurrent)}<span className="text-muted-foreground font-medium text-xs"> / {overallMax}</span></span>
            </div>
          </>
        )}
        <div className="hidden sm:block w-px h-8 bg-border" />
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Status</span>
          <span className={cn("inline-flex items-center text-xs font-semibold px-2 py-0.5 rounded-full border", statusInfo.chipCls)}>
            {statusInfo.label}
          </span>
        </div>
        {isHR && (
          <>
            <div className="hidden sm:block w-px h-8 bg-border" />
            <div className="flex items-center gap-2 ml-auto">
              {onUpdateReviewDetails && (
                <button
                  type="button"
                  onClick={() => {
                    setDetailTitle(review.title); setDetailPeriod(review.period)
                    setDetailDeadline(review.deadline ?? ""); setDetailStatusDate(toDateInput(review.status_changed_at)); setEditDetails(v => !v)
                  }}
                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-primary transition-colors px-2 py-1.5 rounded-lg border border-border hover:border-primary/60"
                >
                  <Pencil size={11} /> Edit details
                </button>
              )}
              <select
                value={review.status}
                onChange={e => onStatusChange(review.id, e.target.value)}
                className="text-xs rounded-lg border border-border bg-card px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-primary"
              >
                <option value="draft">Set Pending</option>
                <option value="active">Publish</option>
                <option value="completed">Complete</option>
              </select>
              <button
                type="button"
                onClick={() => onDelete(review.id)}
                className="flex items-center gap-1 text-xs text-destructive hover:opacity-70 transition-opacity px-2 py-1.5 rounded-lg border border-destructive/30 hover:bg-destructive/5"
              >
                <Trash2 size={11} /> Delete
              </button>
            </div>
          </>
        )}
      </div>

      {isHR && editDetails && onUpdateReviewDetails && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 p-4 space-y-3">
          <p className="text-sm font-semibold">Edit Review Details</p>
          <div className="grid sm:grid-cols-3 gap-3">
            <div className="sm:col-span-3">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Title</label>
              <input value={detailTitle} onChange={e => setDetailTitle(e.target.value)}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">Period</label>
              <input value={detailPeriod} onChange={e => setDetailPeriod(e.target.value)} placeholder="e.g. Q3 2026"
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">Deadline</label>
              <input type="date" value={detailDeadline} onChange={e => setDetailDeadline(e.target.value)}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
            </div>
            {review.status !== "draft" && (
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1">{review.status === "completed" ? "Completed" : "Published"} date</label>
                <input type="date" value={detailStatusDate} onChange={e => setDetailStatusDate(e.target.value)}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
              </div>
            )}
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={handleSaveDetails} disabled={!detailTitle.trim() || !detailPeriod.trim() || savingDetails} className="h-7 text-xs gap-1">
              {savingDetails ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditDetails(false)} className="h-7 text-xs">Cancel</Button>
          </div>
        </div>
      )}

      {isHR && (
        <InviteePanel review={review} allEmployees={allEmployees} template={template} onAddInvitee={onAddInvitee} onRemoveInvitee={onRemoveInvitee} onSetSections={onSetSections} />
      )}

      {isHR
        ? <ActionPointsEditor reviewId={review.id} reviewStatus={review.status} />
        : <ActionPoints isHR={isHR} isOwnReview={review.employee_id === currentEmployeeId} actionPoints={review.action_points} generatedAt={review.action_points_generated_at} />}

      <div className="flex flex-col gap-3">
        {reviewTemplate.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-muted-foreground gap-3">
            <BarChart3 size={28} className="opacity-30" />
            <p className="text-sm">No KPI template configured yet.</p>
          </div>
        ) : reviewTemplate.map((section) => {
          // Which of this employee's other reviews have custom KPIs in a
          // section with the same title — offered as copy sources.
          const copySources = (otherReviews ?? [])
            .map(or => ({
              reviewId: or.id,
              period: or.period,
              count: or.sections.find(s => (s.title ?? "").trim().toLowerCase() === (section.title ?? "").trim().toLowerCase())?.count ?? 0,
            }))
            .filter(cs => cs.count > 0)
          return (
          <SectionAccordion
            key={section.id} section={section}
            scores={scores} invitees={review.kpi_review_invitees ?? []}
            isHR={isHR} currentEmployeeId={currentEmployeeId}
            onScoreChange={(itemId, score, comments, scorerId) => onScoreChange(review.id, itemId, score, comments, scorerId)}
            onAddItem={onAddItem ? (sectionId, data) => onAddItem(review.id, sectionId, data) : undefined}
            onEditItem={onEditItem ? (itemId, data) => onEditItem(review.id, itemId, data) : undefined}
            onDeleteItem={onRemoveItem ? (itemId, title) => onRemoveItem(review.id, itemId, title) : undefined}
            onResetItem={onResetItem ? (itemId) => onResetItem(review.id, itemId) : undefined}
            onCopyItems={onCopyItems ? (fromReviewId, sectionId) => onCopyItems(review.id, fromReviewId, sectionId) : undefined}
            copySources={copySources}
            defaultOpen={false}
          />
          )
        })}
      </div>

      <FinalComments
        invitees={review.kpi_review_invitees ?? []}
        comments={finalComments}
        scores={scores}
        isHR={isHR}
        currentEmployeeId={currentEmployeeId}
        onSave={(authorId, comment) => onSaveFinalComment(review.id, authorId, comment)}
      />
    </div>
  )
}

// ─── Staff Row (compact — opens the single-person detail view) ────────────────────

function StaffRow({ employee, reviews, scores, reviewTemplates, onOpen, publishedOnly = false, onToggleOnboardingKpi, year }: {
  employee: Employee
  year?: number
  onToggleOnboardingKpi?: (employeeId: string, show: boolean) => void
  publishedOnly?: boolean
  reviews: Review[]
  scores: Record<string, Score[]>
  reviewTemplates: Record<string, TemplateSection[]>
  onOpen: (employeeId: string, slot?: Slot) => void
}) {
  const onboarding = employee.status === "onboarding"
  const reviewByQuarter = useMemo(() => {
    const map: Partial<Record<Quarter, Review>> = {}
    for (const r of reviews) {
      const q = periodToQuarter(r.period)
      if (q) map[q] = r
    }
    return map
  }, [reviews])
  const reviewByMonth = useMemo(() => {
    const map: Partial<Record<Month, Review>> = {}
    for (const r of reviews) {
      const m = monthNumber(r.period)
      if (m) map[m] = r
    }
    return map
  }, [reviews])

  // Year total = average of the scored quarters' percentages (same math as the
  // quarter chips), so admins see the overall picture at a glance.
  const yearPct = useMemo(() => {
    const pcts: number[] = []
    for (const q of QUARTERS) {
      const review = reviewByQuarter[q]
      if (!review) continue
      const { pct, hasScores } = computeReviewScore(reviewTemplates[review.id] ?? [], scores[review.id] ?? [], review.kpi_review_invitees ?? [])
      if (hasScores) pcts.push(pct)
    }
    return pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null
  }, [reviewByQuarter, reviewTemplates, scores])

  const name = `${employee.first_name} ${employee.last_name}`
  const deptName = (employee as { department?: { name: string } | null }).department?.name ?? ""
  const showMonths = !!employee.show_onboarding_kpi

  // A filled review chip: label, score and status. Per item the score is the
  // AVERAGE of all submitted scores (same math as the detail view).
  function reviewChip(slot: Slot, label: string, review: Review) {
    const statusInfo = STATUS_DISPLAY[review.status] ?? STATUS_DISPLAY.draft
    const { current, max } = computeReviewScore(reviewTemplates[review.id] ?? [], scores[review.id] ?? [], review.kpi_review_invitees ?? [])
    return (
      <button
        key={slot}
        type="button"
        onClick={() => onOpen(employee.id, slot)}
        className={cn("inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-all hover:shadow-sm", statusInfo.chipCls)}
      >
        {label} · {max > 0 ? `${fmtScore(current)}/${max}` : "—"} · {statusInfo.label}
      </button>
    )
  }

  return (
    <div className="border-b border-border last:border-b-0">
      <div
        className="flex flex-col gap-2.5 px-4 py-3 hover:bg-muted/20 transition-colors cursor-pointer"
        onClick={() => onOpen(employee.id)}
      >
        <div className="flex items-center gap-3">
          <Avatar name={name} size="md" photoUrl={employee.profile_photo_url} />
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-sm text-foreground">{name}</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {employee.job_title}{deptName ? ` · ${deptName}` : ""}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0" onClick={e => e.stopPropagation()}>
          {!onboarding && onToggleOnboardingKpi && (
            <label
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground cursor-pointer select-none"
              title="Show the 3-month (Month 1–3) KPI for this person. Existing 3-month KPIs are never deleted."
            >
              <input
                type="checkbox"
                checked={showMonths}
                onChange={e => onToggleOnboardingKpi(employee.id, e.target.checked)}
                className="h-3.5 w-3.5 accent-sky-600"
              />
              3-month KPI
            </label>
          )}
          {onboarding && (
            <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-700">
              Onboarding
            </span>
          )}
          </div>
          <div className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground shrink-0">
            <ChevronRight size={14} />
          </div>
        </div>

        {/* Review chips — click one to open that review directly. Onboarding staff
            show Month 1–3 (no quarters or year); permanent staff show Q1–Q4 plus
            any onboarding KPI they already have on record. */}
        <div className="flex items-center gap-1.5 flex-wrap pl-[52px]" onClick={e => e.stopPropagation()}>
          {!onboarding && MONTHS.map(m => {
            const review = reviewByMonth[m]
            if (review) return reviewChip(`m${m}`, `Onboarding M${m}`, review)
            if (!showMonths || publishedOnly) return null
            return (
              <button
                key={`m${m}`}
                type="button"
                onClick={() => onOpen(employee.id, `m${m}`)}
                className="inline-flex items-center rounded-full border border-dashed border-sky-300 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 hover:border-sky-500 transition-all"
              >
                Onboarding M{m}
              </button>
            )
          })}
          {(onboarding ? MONTHS : QUARTERS).map(n => {
            const slot = (onboarding ? `m${n}` : `q${n}`) as Slot
            const review = onboarding ? reviewByMonth[n as Month] : reviewByQuarter[n as Quarter]
            if (review) return reviewChip(slot, slotShort(slot), review)
            if (publishedOnly) return null
            if (!onboarding && year && quarterBeforeStart(n as Quarter, year, employee.start_date)) return null
            return (
              <button
                key={slot}
                type="button"
                onClick={() => onOpen(employee.id, slot)}
                className="inline-flex items-center rounded-full border border-dashed border-border px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:border-primary/50 hover:text-primary transition-all"
              >
                {slotShort(slot)}
              </button>
            )
          })}

          {/* Year total — permanent staff only */}
          {!onboarding && (
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold",
                yearPct !== null ? "border-primary/30 bg-primary/5 text-primary" : "border-dashed border-border text-muted-foreground"
              )}
              title="Average of scored quarters"
            >
              Year · {yearPct !== null ? `${fmtScore(yearPct)}/100` : "—"}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Employee Review Detail (single-person full view) ─────────────────────────────

function EmployeeReviewDetail({ employee, reviews, scores, reviewTemplates, finalComments, allEmployees, currentEmployeeId, onScoreChange, onSaveFinalComment, onAddInvitee, onRemoveInvitee, onSetSections, onStatusChange, onDelete, onAddItem, onEditItem, onRemoveItem, onResetItem, onCopyItems, onUpdateReviewDetails, onCreateReview, onBack, initialSlot, ratingScale, selectedYear }: {
  employee: Employee
  reviews: Review[]
  scores: Record<string, Score[]>
  reviewTemplates: Record<string, TemplateSection[]>
  finalComments: Record<string, FinalComment[]>
  allEmployees: Employee[]
  currentEmployeeId: string | null
  onScoreChange: (reviewId: string, itemId: string, score: number | null, comments: string, scorerId: string | null) => Promise<boolean>
  onSaveFinalComment: (reviewId: string, authorId: string | null, comment: string) => Promise<void>
  onAddInvitee: (reviewId: string, ids: string[], sendEmail: boolean, sectionIds: string[]) => Promise<void>
  onSetSections: (reviewId: string, reviewInviteeId: string, sectionIds: string[]) => Promise<void>
  onRemoveInvitee: (reviewId: string, id: string) => Promise<void>
  onStatusChange: (reviewId: string, status: string) => Promise<void>
  onDelete: (reviewId: string) => void
  onAddItem?: (reviewId: string, sectionId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onEditItem?: (reviewId: string, itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onRemoveItem?: (reviewId: string, itemId: string, title: string) => void
  onResetItem?: (reviewId: string, itemId: string) => void
  onCopyItems?: (reviewId: string, fromReviewId: string, sectionId: string) => Promise<void>
  onUpdateReviewDetails?: (reviewId: string, data: { title: string; period: string; deadline: string | null; status_changed_at?: string | null }) => Promise<void>
  onCreateReview: (employeeId: string, slot: Slot) => void
  onBack: () => void
  initialSlot?: Slot
  ratingScale: RatingRow[]
  selectedYear: number
}) {
  const onboarding = employee.status === "onboarding"
  const reviewBySlot = useMemo(() => {
    const map: Partial<Record<Slot, Review>> = {}
    for (const r of reviews) {
      const slot = reviewSlot(r.period, selectedYear)
      if (slot) map[slot] = r
    }
    return map
  }, [reviews, selectedYear])

  // Onboarding staff: Month 1–3 only. Permanent staff: Q1–Q4, then their
  // onboarding KPI (the Month reviews that already exist) kept on record.
  const visibleSlots = useMemo<Slot[]>(() => {
    const pick = (slots: Slot[]) => {
      const nextEmpty = slots.find(sl => !reviewBySlot[sl])
      return slots.filter(sl => reviewBySlot[sl] || sl === nextEmpty)
    }
    if (onboarding) return pick(MONTH_SLOTS)
    const months = employee.show_onboarding_kpi ? pick(MONTH_SLOTS) : MONTH_SLOTS.filter(sl => reviewBySlot[sl])
    // Quarters before they started have no KPI unless HR already added one.
    const quarters = QUARTER_SLOTS.filter(sl => reviewBySlot[sl] || !quarterBeforeStart(Number(sl[1]) as Quarter, selectedYear, employee.start_date))
    return [...pick(quarters), ...months]
  }, [reviewBySlot, onboarding, employee.show_onboarding_kpi, employee.start_date, selectedYear])

  const name = `${employee.first_name} ${employee.last_name}`
  const deptName = (employee as { department?: { name: string } | null }).department?.name ?? ""

  const [activeSlot, setActiveSlot] = useState<Slot>(initialSlot ?? visibleSlots[0] ?? (onboarding ? "m1" : "q1"))
  const activeReview = reviewBySlot[activeSlot]

  // This employee's OTHER reviews, with per-section custom-KPI counts — used to
  // offer "copy from a previous quarter" on sections that hold per-staff KPIs.
  const otherReviews = useMemo(() => {
    if (!activeReview) return []
    return reviews
      .filter(r => r.id !== activeReview.id)
      .map(r => ({
        id: r.id,
        period: r.period,
        sections: (reviewTemplates[r.id] ?? []).map(s => ({
          title: s.title,
          count: (s.kpi_template_items ?? []).filter(i => i._custom).length,
        })),
      }))
  }, [reviews, reviewTemplates, activeReview])

  return (
    <div className="space-y-4">
      {/* Back + person header */}
      <div className="flex items-center gap-3">
        <Button size="sm" variant="outline" onClick={onBack} className="gap-1.5 h-9 text-xs shrink-0">
          <ChevronLeft size={14} /> All employees
        </Button>
        <div className="flex items-center gap-3 flex-1 min-w-0 rounded-2xl border border-border bg-card px-4 py-2.5 shadow-sm">
          <Avatar name={name} size="md" photoUrl={employee.profile_photo_url} />
          <div className="min-w-0 flex-1">
            <div className="font-bold text-sm text-foreground truncate">{name}</div>
            <div className="text-xs text-muted-foreground truncate">
              {employee.job_title}{deptName ? ` · ${deptName}` : ""}
            </div>
          </div>
          {onboarding && (
            <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-700 shrink-0">
              Onboarding
            </span>
          )}
        </div>
      </div>

      {/* Quarters and the year score only show once they are permanent */}
      {!onboarding && (
        <QuarterScoresSummary reviews={reviews} scores={scores} reviewTemplates={reviewTemplates} ratingScale={ratingScale} year={selectedYear} startDate={employee.start_date} />
      )}

      {/* Review tab bar */}
      <div className="flex items-center gap-0 border-b border-border overflow-x-auto">
        {visibleSlots.map(sl => {
          const rv = reviewBySlot[sl]
          return (
            <button
              key={sl}
              type="button"
              onClick={() => setActiveSlot(sl)}
              className={cn(
                "px-3 py-2 text-xs font-semibold border-b-2 -mb-px transition-colors whitespace-nowrap",
                activeSlot === sl
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {slotLabel(sl)}
              {rv && (
                <span className={cn(
                  "ml-1.5 inline-flex items-center rounded-full border px-1.5 py-0 text-[10px] font-medium",
                  STATUS_DISPLAY[rv.status]?.chipCls ?? ""
                )}>
                  {STATUS_DISPLAY[rv.status]?.label}
                  {rv.status !== "draft" && rv.status_changed_at && ` · ${formatShortDate(rv.status_changed_at)}`}
                </span>
              )}
            </button>
          )
        })}
      </div>

      {activeReview ? (
        <QuarterPanel
          review={activeReview}
          template={reviewTemplates[activeReview.id] ?? []}
          scores={scores[activeReview.id] ?? []}
          finalComments={finalComments[activeReview.id] ?? []}
          allEmployees={allEmployees}
          currentEmployeeId={currentEmployeeId}
          isHR={true}
          onScoreChange={onScoreChange}
          onSaveFinalComment={onSaveFinalComment}
          onAddInvitee={onAddInvitee}
          onRemoveInvitee={onRemoveInvitee}
          onSetSections={onSetSections}
          onStatusChange={onStatusChange}
          onDelete={onDelete}
          onAddItem={onAddItem}
          onEditItem={onEditItem}
          onRemoveItem={onRemoveItem}
          onResetItem={onResetItem}
          onCopyItems={onCopyItems}
          otherReviews={otherReviews}
          onUpdateReviewDetails={onUpdateReviewDetails}
        />
      ) : (
        <div className="flex flex-col items-center justify-center py-12 text-muted-foreground gap-3">
          <BarChart3 size={28} className="opacity-30" />
          <p className="text-sm font-medium">No {activeSlot[0] === "m" ? `Month ${activeSlot[1]}` : `Q${activeSlot[1]}`} review set up yet</p>
          <Button size="sm" onClick={() => onCreateReview(employee.id, activeSlot)} className="gap-1.5 h-8 text-xs">
            <Plus size={13} /> Set up {slotShort(activeSlot)}
          </Button>
        </div>
      )}
    </div>
  )
}

// ─── HR Admin View ──────────────────────────────────────────────────────────────

function HRAdminView({ onToggleOnboardingKpi, reviewTemplates, reviews, scores, finalComments, allEmployees, currentEmployeeId, onScoreChange, onSaveFinalComment, onAddInvitee, onRemoveInvitee, onSetSections, onStatusChange, onDelete, onAddItem, onEditItem, onRemoveItem, onResetItem, onCopyItems, onUpdateReviewDetails, onShowCreate, onManageTemplate, onShowRatingGuide, ratingScale, selectedYear, setSelectedYear, availableYears }: {
  onToggleOnboardingKpi: (employeeId: string, show: boolean) => void
  reviewTemplates: Record<string, TemplateSection[]>
  reviews: Review[]
  scores: Record<string, Score[]>
  finalComments: Record<string, FinalComment[]>
  allEmployees: Employee[]
  currentEmployeeId: string | null
  onScoreChange: (reviewId: string, itemId: string, score: number | null, comments: string, scorerId: string | null) => Promise<boolean>
  onSaveFinalComment: (reviewId: string, authorId: string | null, comment: string) => Promise<void>
  onAddInvitee: (reviewId: string, ids: string[], sendEmail: boolean, sectionIds: string[]) => Promise<void>
  onSetSections: (reviewId: string, reviewInviteeId: string, sectionIds: string[]) => Promise<void>
  onRemoveInvitee: (reviewId: string, id: string) => Promise<void>
  onStatusChange: (reviewId: string, status: string) => Promise<void>
  onDelete: (reviewId: string) => void
  onAddItem?: (reviewId: string, sectionId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onEditItem?: (reviewId: string, itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onRemoveItem?: (reviewId: string, itemId: string, title: string) => void
  onResetItem?: (reviewId: string, itemId: string) => void
  onCopyItems?: (reviewId: string, fromReviewId: string, sectionId: string) => Promise<void>
  onUpdateReviewDetails?: (reviewId: string, data: { title: string; period: string; deadline: string | null; status_changed_at?: string | null }) => Promise<void>
  onShowCreate: (employeeId?: string, slot?: Slot) => void
  onManageTemplate: () => void
  onShowRatingGuide: () => void
  ratingScale: RatingRow[]
  selectedYear: number
  setSelectedYear: (y: number) => void
  availableYears: number[]
}) {
  const [searchQ, setSearchQ]         = useState("")
  const [deptFilter, setDeptFilter]   = useState("all")
  const [statusFilter, setStatusFilter] = useState("all")
  const [sortOrder, setSortOrder]     = useState<"az" | "za">("az")
  const [selectedId, setSelectedId]   = useState<string | null>(null)
  const [stageFilter, setStageFilter] = useState<"all" | "onboarding" | "permanent">("all")
  const [selectedSlot, setSelectedSlot] = useState<Slot | undefined>(undefined)

  // Only reviews in the selected year drive the quarter stats.
  const yearReviews = useMemo(() => reviews.filter(r => periodToYear(r.period) === selectedYear), [reviews, selectedYear])

  // Build a map: employee_id → reviews[] (selected year's quarters, plus every
  // onboarding Month review since those have no year).
  const reviewsByEmployee = useMemo(() => {
    const map: Record<string, Review[]> = {}
    for (const r of reviews.filter(r => inYearOrOnboarding(r.period, selectedYear))) {
      if (!map[r.employee_id]) map[r.employee_id] = []
      map[r.employee_id].push(r)
    }
    return map
  }, [reviews, selectedYear])

  // Stat cards — published/draft per quarter for the selected year.
  const totalStaff = allEmployees.length
  const onboardingCount = allEmployees.filter(e => e.status === "onboarding").length
  const permanentCount = totalStaff - onboardingCount
  const quarterStats = QUARTERS.map(q => {
    const qReviews = yearReviews.filter(r => periodToQuarter(r.period) === q)
    return {
      q,
      published: qReviews.filter(r => r.status === "active" || r.status === "completed").length,
      draft: qReviews.filter(r => r.status === "draft").length,
    }
  })

  // Departments for filter
  const departments = useMemo(() => {
    const depts = new Set<string>()
    for (const e of allEmployees) {
      const d = (e as { department?: { name: string } | null }).department?.name
      if (d) depts.add(d)
    }
    return Array.from(depts).sort()
  }, [allEmployees])

  // Filtered staff list
  const filteredEmployees = useMemo(() => {
    const list = allEmployees.filter(emp => {
      const deptName = (emp as { department?: { name: string } | null }).department?.name ?? ""
      if (deptFilter !== "all" && deptName !== deptFilter) return false

      const isOnb = emp.status === "onboarding"
      if (stageFilter === "onboarding" && !isOnb) return false
      if (stageFilter === "permanent" && isOnb) return false

      if (statusFilter !== "all") {
        const empReviews = reviewsByEmployee[emp.id] ?? []
        // Status filter looks at the first review: Month 1 while onboarding, else Q1.
        const q1 = empReviews.find(r => isOnb ? monthNumber(r.period) === 1 : periodToQuarter(r.period) === 1)
        if (statusFilter === "published" && q1?.status !== "active") return false
        if (statusFilter === "draft" && q1?.status !== "draft") return false
        if (statusFilter === "notstarted" && q1) return false
      }

      if (searchQ) {
        const q = searchQ.toLowerCase()
        const fullName = `${emp.first_name} ${emp.last_name}`.toLowerCase()
        const deptName2 = (emp as { department?: { name: string } | null }).department?.name?.toLowerCase() ?? ""
        if (!fullName.includes(q) && !emp.job_title?.toLowerCase().includes(q) && !deptName2.includes(q)) return false
      }

      return true
    })
    return [...list].sort((a, b) => {
      const an = `${a.first_name} ${a.last_name}`.trim().toLowerCase()
      const bn = `${b.first_name} ${b.last_name}`.trim().toLowerCase()
      return sortOrder === "az" ? an.localeCompare(bn) : bn.localeCompare(an)
    })
  }, [allEmployees, deptFilter, stageFilter, statusFilter, searchQ, reviewsByEmployee, sortOrder])

  // Detail view — a single person, full screen, with a Back button.
  const selectedEmp = selectedId ? allEmployees.find(e => e.id === selectedId) : undefined
  if (selectedEmp) {
    return (
      <EmployeeReviewDetail
        key={selectedEmp.id}
        employee={selectedEmp}
        reviews={reviewsByEmployee[selectedEmp.id] ?? []}
        scores={scores}
        reviewTemplates={reviewTemplates}
        finalComments={finalComments}
        allEmployees={allEmployees}
        currentEmployeeId={currentEmployeeId}
        onScoreChange={onScoreChange}
        onSaveFinalComment={onSaveFinalComment}
        onAddInvitee={onAddInvitee}
        onRemoveInvitee={onRemoveInvitee}
        onSetSections={onSetSections}
        onStatusChange={onStatusChange}
        onDelete={onDelete}
        onAddItem={onAddItem}
        onEditItem={onEditItem}
        onRemoveItem={onRemoveItem}
        onResetItem={onResetItem}
        onCopyItems={onCopyItems}
        onUpdateReviewDetails={onUpdateReviewDetails}
        onCreateReview={(empId, slot) => onShowCreate(empId, slot)}
        onBack={() => setSelectedId(null)}
        initialSlot={selectedSlot}
        ratingScale={ratingScale}
        selectedYear={selectedYear}
      />
    )
  }

  return (
    <div className="space-y-5">
      {/* Page header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">KPI Reviews — {selectedYear}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {totalStaff} staff member{totalStaff !== 1 ? "s" : ""}{onboardingCount > 0 ? ` (${onboardingCount} onboarding)` : ""} · {selectedYear} review year
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          <select
            value={selectedYear}
            onChange={e => setSelectedYear(Number(e.target.value))}
            className="h-9 rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground outline-none focus:border-ring"
            aria-label="Review year"
          >
            {availableYears.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          <Button size="sm" variant="outline" onClick={onShowRatingGuide} className="gap-1.5 h-9 text-xs">
            <BarChart3 size={13} /> Rating Guide
          </Button>
          <Button size="sm" variant="outline" onClick={onManageTemplate} className="gap-1.5 h-9 text-xs">
            <SlidersHorizontal size={13} /> Manage Template
          </Button>
          <Link href="/kpi/report"
            className="inline-flex items-center gap-1.5 h-9 rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-muted transition-colors">
            <FileText size={13} /> Quarterly report
          </Link>
          <Button size="sm" onClick={() => onShowCreate()} className="gap-1.5 h-9 text-xs">
            <Plus size={13} /> New Review
          </Button>
        </div>
      </div>

      {/* Stat cards — total staff + published/draft per quarter */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <div className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Total Staff</div>
          <div className="text-2xl font-bold">{totalStaff}</div>
        </div>
        {quarterStats.map(({ q, published, draft }) => (
          <div key={q} className="rounded-xl border border-border bg-card px-4 py-3">
            <div className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-1">Q{q} Published</div>
            <div className="text-2xl font-bold text-emerald-700">
              {published}<span className="text-sm font-medium text-muted-foreground"> / {permanentCount}</span>
            </div>
            <div className="text-[11px] text-amber-700 mt-0.5">{draft} pending</div>
          </div>
        ))}
      </div>

      {/* Filter bar */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={searchQ}
            onChange={e => setSearchQ(e.target.value)}
            placeholder="Search name, title, department…"
            className="w-full rounded-xl border border-border bg-card pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>
        <select
          value={deptFilter}
          onChange={e => setDeptFilter(e.target.value)}
          className="rounded-xl border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary sm:w-48"
        >
          <option value="all">All departments</option>
          {departments.map(d => <option key={d} value={d}>{d}</option>)}
        </select>
        <select
          value={stageFilter}
          onChange={e => setStageFilter(e.target.value as "all" | "onboarding" | "permanent")}
          className="rounded-xl border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary sm:w-44"
          aria-label="Staff stage"
        >
          <option value="all">All staff</option>
          <option value="onboarding">Onboarding</option>
          <option value="permanent">Permanent</option>
        </select>
        <select
          value={statusFilter}
          onChange={e => setStatusFilter(e.target.value)}
          className="rounded-xl border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary sm:w-44"
        >
          <option value="all">All status</option>
          <option value="published">Published</option>
          <option value="draft">Pending</option>
          <option value="notstarted">Not started</option>
        </select>
        <select
          value={sortOrder}
          onChange={e => setSortOrder(e.target.value as "az" | "za")}
          className="rounded-xl border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary sm:w-40"
          aria-label="Sort by name"
        >
          <option value="az">Name A–Z</option>
          <option value="za">Name Z–A</option>
        </select>
      </div>

      {/* Staff list */}
      {filteredEmployees.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-40 text-muted-foreground gap-3 border border-dashed border-border rounded-2xl">
          <Users size={28} className="opacity-30" />
          <p className="text-sm">No staff match your filters.</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-border bg-card overflow-hidden shadow-sm">
          {filteredEmployees.map(emp => (
            <StaffRow
              key={emp.id}
              employee={emp}
              reviews={reviewsByEmployee[emp.id] ?? []}
              scores={scores}
              reviewTemplates={reviewTemplates}
              onOpen={(id, slot) => { setSelectedId(id); setSelectedSlot(slot) }}
              onToggleOnboardingKpi={onToggleOnboardingKpi}
              year={selectedYear}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// ─── My Assignments tab (non-HR / HR-as-invitee) ────────────────────────────────

type CardMode = "mine" | "team" | "score"

// One review as a card. Modes:
//  - "mine":  the viewer's own published review — read-only
//  - "team":  a published review of someone the manager can see — read-only
//  - "score": a review the viewer was invited to score — accept/decline, score
//             while draft, view-only once HR publishes (HR can still edit)
function ReviewCards({ list, mode, scores, reviewTemplates, finalComments, currentEmployeeId, isHR, onScoreChange, onSaveFinalComment, loadAll, showToast, onShowRatingGuide }: {
  list: Review[]
  mode: CardMode
  scores: Record<string, Score[]>
  reviewTemplates: Record<string, TemplateSection[]>
  finalComments: Record<string, FinalComment[]>
  currentEmployeeId: string | null
  isHR: boolean
  onScoreChange: (reviewId: string, itemId: string, score: number | null, comments: string, scorerId: string | null) => Promise<boolean>
  onSaveFinalComment: (reviewId: string, authorId: string | null, comment: string) => Promise<void>
  loadAll: (opts?: { silent?: boolean }) => Promise<void>
  showToast: (msg: string) => void
  onShowRatingGuide: () => void
}) {
  // Each quarter starts collapsed to its header (title, status, score); click to open.
  const [openIds, setOpenIds] = useState<Set<string>>(new Set())
  const toggle = (id: string) => setOpenIds(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  // Opening a review you were invited to (still pending) accepts the invitation.
  const openCard = (id: string, inv?: { id: string; status: string }) => {
    const opening = !openIds.has(id)
    toggle(id)
    if (opening && inv?.status === "pending") {
      fetch(`/api/kpi/invitees/${inv.id}/respond`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response: "accepted" }),
      }).then(() => loadAll({ silent: true })).catch(() => {})
    }
  }

  return (
    <div className="space-y-4">
      {[...list]
        // Onboarding months first, then quarters in date order.
        .sort((a, b) => (Number(!isMonthPeriod(a.period)) - Number(!isMonthPeriod(b.period))) || ((monthNumber(a.period) ?? 0) - (monthNumber(b.period) ?? 0)) || ((periodToYear(a.period) ?? 0) - (periodToYear(b.period) ?? 0)) || ((periodToQuarter(a.period) ?? 0) - (periodToQuarter(b.period) ?? 0)))
        .map(review => {
        const myInv = mode === "score" ? review.kpi_review_invitees.find(i => i.invitee_id === currentEmployeeId) : undefined
        const published = review.status === "active" || review.status === "completed"
        // How much of MY assigned scoring is done (reviewer's own rows only).
        const myProgress = (() => {
          if (!myInv) return null
          const mine = new Set((myInv.kpi_review_invitee_sections ?? []).map(x => x.section_id))
          const itemIds = (reviewTemplates[review.id] ?? [])
            .filter(sec => mine.has(sec.id))
            .flatMap(sec => (sec.kpi_template_items ?? []).map(it => it.id))
          const scored = new Set((scores[review.id] ?? [])
            .filter(x => x.scorer_id === currentEmployeeId && x.score != null).map(x => x.item_id))
          // No sections assigned (e.g. silently-added reviewer): judge by whether they've scored anything.
          if (itemIds.length === 0) return { done: scored.size, total: scored.size || 1 }
          return { done: itemIds.filter(id => scored.has(id)).length, total: itemIds.length }
        })()
        // A pending invite can open and score straight away: opening/scoring auto-accepts.
        const inviteeActive = !!myInv && (myInv.status === "pending" || myInv.status === "accepted" || myInv.status === "completed")
        const showBody = mode === "score" ? inviteeActive : (published || mode === "mine" || mode === "team")
        // Only a reviewer on a draft (or HR) gets editable rows; null = view only.
        const editorId = mode === "score" && (!published || isHR) ? currentEmployeeId : null
        const isOpen = showBody && openIds.has(review.id)
        const total = showBody
          ? computeReviewScore(reviewTemplates[review.id] ?? [], scores[review.id] ?? [], review.kpi_review_invitees ?? [])
          : null
        return (
          <div key={review.id} className={cn("rounded-2xl border border-border bg-card overflow-hidden transition-all", isOpen ? "shadow-md" : "shadow-sm")}>
            <div
              role={showBody ? "button" : undefined}
              tabIndex={showBody ? 0 : undefined}
              aria-expanded={showBody ? isOpen : undefined}
              onClick={showBody ? () => openCard(review.id, myInv) : undefined}
              onKeyDown={showBody ? e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openCard(review.id, myInv) } } : undefined}
              className={cn("px-5 py-4 flex items-center justify-between gap-4", isOpen && "border-b border-border", showBody && "cursor-pointer select-none transition-colors", showBody && !isOpen && "hover:bg-muted/20")}
            >
              <div className="min-w-0">
                <p className="font-bold text-base leading-snug">{review.title}</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {review.employee.first_name} {review.employee.last_name} · {periodLabel(review.period)}
                  {review.deadline && ` · Due ${new Date(review.deadline).toLocaleDateString("en-ZA", { dateStyle: "medium" })}`}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {myInv && (myInv.status === "pending" || myInv.status === "declined" || !myProgress
                  ? <InviteeStatusBadge status={myInv.status} />
                  : <ScoringProgressBadge done={myProgress.done} total={myProgress.total} />)}
                {myInv?.status === "pending" && (
                  <>
                    <Button size="sm" className="h-7 text-xs gap-1"
                      onClick={async (e) => {
                        e.stopPropagation()
                        await fetch(`/api/kpi/invitees/${myInv.id}/respond`, {
                          method: "POST", headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ response: "accepted" }),
                        })
                        showToast("Invitation accepted"); await loadAll({ silent: true })
                      }}
                    >
                      <Check size={11} /> Accept
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs gap-1 text-destructive border-destructive/40 hover:bg-destructive/10"
                      onClick={async (e) => {
                        e.stopPropagation()
                        await fetch(`/api/kpi/invitees/${myInv.id}/respond`, {
                          method: "POST", headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ response: "declined" }),
                        })
                        showToast("Invitation declined"); await loadAll({ silent: true })
                      }}
                    >
                      <X size={11} /> Decline
                    </Button>
                  </>
                )}
                {mode !== "score" && (
                  <span className={cn("inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold", (STATUS_DISPLAY[review.status] ?? STATUS_DISPLAY.draft).chipCls)}>
                    {(STATUS_DISPLAY[review.status] ?? STATUS_DISPLAY.draft).label}
                  </span>
                )}
                {total?.hasScores && (
                  <span className="hidden sm:inline text-sm font-bold text-foreground tabular-nums">
                    {fmtScore(total.pct)}<span className="text-xs font-medium text-muted-foreground">%</span>
                  </span>
                )}
                {showBody && (
                  <div className={cn("w-7 h-7 rounded-full border border-border flex items-center justify-center text-muted-foreground transition-transform shrink-0", !isOpen && "-rotate-90")}>
                    <ChevronDown size={14} />
                  </div>
                )}
              </div>
            </div>
            {isOpen && (
              <div className="px-5 py-5 space-y-3">
                <div className="flex justify-end">
                  <Button size="sm" variant="outline" onClick={onShowRatingGuide} className="gap-1.5 h-8 text-xs">
                    <BarChart3 size={13} /> Rating Guide
                  </Button>
                </div>
                {published && !editorId && (
                  <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                    <Lock size={12} /> Published by HR — view only.
                  </p>
                )}
                {!published && mode !== "score" && (
                  <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                    <Lock size={12} /> Pending — KPIs for this quarter. Scores appear once HR publishes the review.
                  </p>
                )}
                {published && <ActionPoints isHR={false} isOwnReview={mode === "mine"} actionPoints={review.action_points} generatedAt={review.action_points_generated_at} />}
                {(reviewTemplates[review.id] ?? []).map((section) => (
                  <SectionAccordion
                    key={section.id} section={section}
                    scores={scores[review.id] ?? []} invitees={review.kpi_review_invitees ?? []}
                    isHR={false} currentEmployeeId={editorId}
                    onScoreChange={(itemId, score, comments, scorerId) => onScoreChange(review.id, itemId, score, comments, scorerId)}
                    defaultOpen={false}
                  />
                ))}
                <FinalComments
                  invitees={review.kpi_review_invitees ?? []}
                  comments={finalComments[review.id] ?? []}
                  scores={scores[review.id] ?? []}
                  isHR={false}
                  currentEmployeeId={editorId}
                  onSave={(authorId, comment) => onSaveFinalComment(review.id, authorId, comment)}
                />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function EmptyState({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center justify-center h-48 text-muted-foreground gap-3">
      <FileText size={36} className="opacity-30" />
      <p className="text-sm">{text}</p>
    </div>
  )
}

type SharedViewProps = {
  reviews: Review[]
  scores: Record<string, Score[]>
  reviewTemplates: Record<string, TemplateSection[]>
  finalComments: Record<string, FinalComment[]>
  currentEmployeeId: string | null
  isHR: boolean
  onScoreChange: (reviewId: string, itemId: string, score: number | null, comments: string, scorerId: string | null) => Promise<boolean>
  onSaveFinalComment: (reviewId: string, authorId: string | null, comment: string) => Promise<void>
  loadAll: (opts?: { silent?: boolean }) => Promise<void>
  showToast: (msg: string) => void
  ratingScale: RatingRow[]
  selectedYear: number
  onShowRatingGuide: () => void
}

// My KPI — the viewer's own published reviews, with their quarter summary.
function MyKpiView(props: SharedViewProps) {
  const { reviews, currentEmployeeId, selectedYear, scores, reviewTemplates, ratingScale } = props
  // Every quarter shows; ones HR hasn't published yet are "Pending" (KPIs only).
  const mine = reviews.filter(r =>
    r.employee_id === currentEmployeeId && inYearOrOnboarding(r.period, selectedYear))
  return (
    <div className="space-y-4">
      {/* Intro for permanent staff only: not anyone still onboarding (status or Month 1–3 only). */}
      {mine.some(r => !isMonthPeriod(r.period)) && !mine.some(r => r.employee?.status === "onboarding") && (
        <div className="rounded-2xl border border-border bg-card px-6 py-5 text-sm leading-relaxed text-foreground shadow-sm">
          Dear Tribe member, as part of a successful year in your role, we have setup specific KPI&apos;s for you to achieve over the next 5 month period - providing you with clear insight into the areas you are succeeding in and the areas that need more work. In order to receive a higher than inflation increase on your annual salary increase. A % scoring for both is given to set the R based amount for the annual cycle.
        </div>
      )}
      {mine.some(r => !isMonthPeriod(r.period)) && (
        <QuarterScoresSummary reviews={mine} scores={scores} reviewTemplates={reviewTemplates} ratingScale={ratingScale} year={selectedYear} />
      )}
      {mine.length === 0
        ? <EmptyState text={`No KPI reviews for you in ${selectedYear} yet.`} />
        : <ReviewCards {...props} list={mine} mode="mine" />}
    </div>
  )
}

// Reviews to Score — every review the viewer was invited to score.
function ReviewsToScoreView(props: SharedViewProps) {
  const { reviews, currentEmployeeId, selectedYear } = props
  // All quarters start closed; click a heading to open it.
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const toggleGroup = (label: string) =>
    setOpenGroups(prev => {
      const next = new Set(prev)
      if (next.has(label)) next.delete(label)
      else next.add(label)
      return next
    })
  const list = reviews.filter(r =>
    inYearOrOnboarding(r.period, selectedYear) && r.kpi_review_invitees?.some(i => i.invitee_id === currentEmployeeId))
  if (list.length === 0) return <EmptyState text={`You haven't been asked to score any reviews in ${selectedYear}.`} />

  // One group per quarter (current quarter first, then newest to oldest), with
  // onboarding Month reviews last; people A–Z inside each group.
  const now = new Date()
  const currentQuarter = now.getFullYear() === selectedYear ? Math.floor(now.getMonth() / 3) + 1 : null
  const groups = new Map<string, { label: string; rank: number; reviews: Review[] }>()
  for (const r of list) {
    const q = isMonthPeriod(r.period) ? null : periodToQuarter(r.period)
    const key = q ? `Q${q}` : "other"
    const g = groups.get(key) ?? {
      label: q ? `Q${q} ${selectedYear}` : "Onboarding",
      rank: q ? (q === currentQuarter ? 100 : q) : -1,
      reviews: [],
    }
    g.reviews.push(r)
    groups.set(key, g)
  }
  const personName = (r: Review) => `${r.employee?.last_name ?? ""} ${r.employee?.first_name ?? ""}`.toLowerCase()
  return (
    <div className="space-y-4">
      {[...groups.values()].sort((a, b) => b.rank - a.rank).map(g => {
        const isOpen = openGroups.has(g.label)
        return (
          <section key={g.label}>
            <button
              type="button"
              onClick={() => toggleGroup(g.label)}
              aria-expanded={isOpen}
              className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left text-sm font-semibold hover:bg-muted/50"
            >
              <ChevronDown size={14} className={cn("text-muted-foreground transition-transform", isOpen ? "" : "-rotate-90")} />
              {g.label}
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{g.reviews.length}</span>
            </button>
            {isOpen && (
              <div className="mt-3">
                <ReviewCards {...props} list={[...g.reviews].sort((a, b) => personName(a).localeCompare(personName(b)))} mode="score" />
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}

type TeamMember = { id: string; first_name: string; last_name: string; job_title: string; profile_photo_url?: string | null; status?: string; department?: { name: string } | null }

// My Team — published reviews for everyone the manager can see.
function MyTeamView(props: SharedViewProps) {
  const { reviews, selectedYear, scores, reviewTemplates, ratingScale } = props
  const [team, setTeam] = useState<{ label: string | null; members: TeamMember[] } | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [q, setQ] = useState("")

  useEffect(() => {
    let cancelled = false
    fetch("/api/kpi/team").then(r => (r.ok ? r.json() : null)).then(d => { if (!cancelled) setTeam(d ?? { label: null, members: [] }) })
    return () => { cancelled = true }
  }, [])

  if (!team) return <div className="flex justify-center py-16"><Loader2 size={22} className="animate-spin text-muted-foreground" /></div>

  const yearPublished = (id: string) => reviews.filter(r => r.employee_id === id && inYearOrOnboarding(r.period, selectedYear))
  const open = openId ? team.members.find(m => m.id === openId) : null

  if (open) {
    const theirs = yearPublished(open.id)
    return (
      <div className="space-y-4">
        <button type="button" onClick={() => setOpenId(null)} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ChevronLeft size={14} /> My Team
        </button>
        <div className="flex items-center gap-3">
          <Avatar name={`${open.first_name} ${open.last_name}`} size="lg" photoUrl={open.profile_photo_url} />
          <div>
            <p className="font-bold text-lg leading-snug">{open.first_name} {open.last_name}</p>
            <p className="text-xs text-muted-foreground">{open.job_title}{open.department?.name ? ` · ${open.department.name}` : ""}</p>
          </div>
        </div>
        {theirs.some(r => !isMonthPeriod(r.period)) && (
          <QuarterScoresSummary reviews={theirs} scores={scores} reviewTemplates={reviewTemplates} ratingScale={ratingScale} year={selectedYear} />
        )}
        {theirs.length === 0
          ? <EmptyState text={`No reviews for ${open.first_name} in ${selectedYear} yet.`} />
          : <ReviewCards {...props} list={theirs} mode="team" />}
      </div>
    )
  }

  const shown = team.members.filter(m => !q || `${m.first_name} ${m.last_name} ${m.job_title} ${m.department?.name ?? ""}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-sm text-muted-foreground">{team.label}{team.members.length ? ` · ${team.members.length} ${team.members.length === 1 ? "person" : "people"}` : ""}</p>
        {team.members.length > 5 && (
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search team"
              className="h-9 rounded-lg border border-border bg-card pl-8 pr-3 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
          </div>
        )}
      </div>
      {team.members.length === 0 ? (
        <EmptyState text="Nobody is in your team yet. HR sets this up in Settings → Who can see what." />
      ) : (
        <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
          {shown.map(m => (
            <StaffRow key={m.id} employee={m as Employee} reviews={yearPublished(m.id)} scores={scores} reviewTemplates={reviewTemplates}
              onOpen={(id) => setOpenId(id)} />
          ))}
          {shown.length === 0 && <p className="px-4 py-6 text-sm text-muted-foreground italic">Nobody matches.</p>}
        </div>
      )}
    </div>
  )
}

// ─── Manage Template Modal ──────────────────────────────────────────────────────

// Global KPI item editor for one section (Manage Template). Changes here
// apply to the global template — i.e. all staff (except a staff member who
// has their own override for that KPI).
function GlobalItemsEditor({ section, onAdd, onEdit, onDelete }: {
  section: TemplateSection
  onAdd: (sectionId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onEdit: (itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) => Promise<void>
  onDelete: (itemId: string, title: string) => void
}) {
  const items = (section.kpi_template_items ?? []).slice().sort((a, b) => a.position - b.position)
  const [editId, setEditId] = useState<string | null>(null)
  const [t, setT] = useState(""); const [d, setD] = useState(""); const [mn, setMn] = useState(0); const [mx, setMx] = useState(10)
  const [busy, setBusy] = useState(false)
  const [showAdd, setShowAdd] = useState(false)
  const [nt, setNt] = useState(""); const [nd, setNd] = useState(""); const [nmx, setNmx] = useState(10)

  function startEdit(it: TemplateItem) { setEditId(it.id); setT(it.title); setD(it.description ?? ""); setMn(it.min_score); setMx(it.max_score) }
  async function saveEdit(id: string) { if (!t.trim()) return; setBusy(true); await onEdit(id, { title: t.trim(), description: d, min_score: mn, max_score: mx }); setBusy(false); setEditId(null) }
  async function saveAdd() { if (!nt.trim()) return; setBusy(true); await onAdd(section.id, { title: nt.trim(), description: nd, min_score: 0, max_score: nmx }); setNt(""); setNd(""); setNmx(10); setBusy(false); setShowAdd(false) }

  return (
    <div className="mt-2 pt-2 border-t border-border space-y-2">
      {items.length === 0 && <p className="text-[11px] text-muted-foreground italic">No global KPIs in this section.</p>}
      {items.map(it => editId === it.id ? (
        <div key={it.id} className="rounded-md border border-primary/30 bg-primary/5 p-2 space-y-2">
          <input value={t} onChange={e => setT(e.target.value)} className="w-full rounded border border-border bg-card px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
          <RichTextEditor value={d} onChange={setD} placeholder="Description" className="text-xs" />
          <div className="flex gap-2 items-center flex-wrap">
            <label className="text-[10px] text-muted-foreground">Min <input type="number" value={mn} onChange={e => setMn(Number(e.target.value))} className="ml-1 w-14 rounded border border-border bg-card px-1 py-0.5 text-xs" /></label>
            <label className="text-[10px] text-muted-foreground">Max <input type="number" value={mx} onChange={e => setMx(Number(e.target.value))} className="ml-1 w-14 rounded border border-border bg-card px-1 py-0.5 text-xs" /></label>
            <Button size="sm" onClick={() => saveEdit(it.id)} disabled={busy || !t.trim()} className="h-6 text-[11px] ml-auto">Save</Button>
            <Button size="sm" variant="ghost" onClick={() => setEditId(null)} className="h-6 text-[11px]">Cancel</Button>
          </div>
        </div>
      ) : (
        <div key={it.id} className="flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1.5">
          <span className="text-xs flex-1 truncate">{it.title}</span>
          <span className="text-[10px] text-muted-foreground shrink-0">max {it.max_score}</span>
          <button type="button" onClick={() => startEdit(it)} className="text-muted-foreground hover:text-primary shrink-0"><Pencil size={11} /></button>
          <button type="button" onClick={() => onDelete(it.id, it.title)} className="text-destructive hover:opacity-70 shrink-0"><Trash2 size={11} /></button>
        </div>
      ))}
      {showAdd ? (
        <div className="rounded-md border border-primary/30 bg-primary/5 p-2 space-y-2">
          <input autoFocus value={nt} onChange={e => setNt(e.target.value)} placeholder="KPI name" className="w-full rounded border border-border bg-card px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
          <RichTextEditor key={nd === "" ? "empty" : "filled"} value={nd} onChange={setNd} placeholder="Description" className="text-xs" />
          <div className="flex gap-2 items-center">
            <label className="text-[10px] text-muted-foreground">Max <input type="number" value={nmx} onChange={e => setNmx(Number(e.target.value))} className="ml-1 w-14 rounded border border-border bg-card px-1 py-0.5 text-xs" /></label>
            <Button size="sm" onClick={saveAdd} disabled={busy || !nt.trim()} className="h-6 text-[11px] ml-auto">Add KPI</Button>
            <Button size="sm" variant="ghost" onClick={() => setShowAdd(false)} className="h-6 text-[11px]">Cancel</Button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={() => setShowAdd(true)} className="text-[11px] text-primary hover:underline">+ Add KPI (all staff)</button>
      )}
    </div>
  )
}

interface RatingRow { score: number; label: string; annual_increase: string; birthday_bonus: string }

// The KPI rating guide (1-10 → annual increase / birthday bonus). Everyone can
// view it; HR can edit. Reference only — no scores are calculated from it.
function RatingGuideModal({ isHR, onClose, showToast }: {
  isHR: boolean
  onClose: () => void
  showToast: (msg: string) => void
}) {
  const [rows, setRows]       = useState<RatingRow[]>([])
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft]     = useState<RatingRow[]>([])
  const [saving, setSaving]   = useState(false)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const res = await fetch("/api/kpi/rating-scale")
        const data = res.ok ? await res.json() : []
        if (alive) setRows(Array.isArray(data) ? data : [])
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  function startEdit() { setDraft(rows.map(r => ({ ...r }))); setEditing(true) }
  function setCell(score: number, key: keyof RatingRow, value: string) {
    setDraft(d => d.map(r => r.score === score ? { ...r, [key]: value } : r))
  }
  async function save() {
    setSaving(true)
    const res = await fetch("/api/kpi/rating-scale", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows: draft }),
    })
    if (res.ok) {
      const data = await res.json()
      setRows(Array.isArray(data) ? data : draft)
      setEditing(false)
      showToast("Rating guide saved")
    } else {
      showToast("Failed to save rating guide")
    }
    setSaving(false)
  }

  const view = editing ? draft : rows

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-card border border-border p-6 shadow-xl space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-bold text-lg">KPI Rating Guide</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Rating is on a scale of 1–10. Used as a reference for annual increases and birthday bonuses.</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isHR && !editing && (
              <Button size="sm" variant="outline" onClick={startEdit} className="h-8 text-xs gap-1"><Pencil size={12} /> Edit</Button>
            )}
            {isHR && editing && (
              <>
                <Button size="sm" onClick={save} disabled={saving} className="h-8 text-xs gap-1">
                  {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />} Save
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)} className="h-8 text-xs">Cancel</Button>
              </>
            )}
            <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors"><X size={18} /></button>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10"><Loader2 size={22} className="animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-primary text-primary-foreground text-left">
                  <th className="px-3 py-2 font-semibold">Rating (1–10)</th>
                  <th className="px-3 py-2 font-semibold">% Score for Annual Increase</th>
                  <th className="px-3 py-2 font-semibold">% R for Birthday Bonus</th>
                </tr>
              </thead>
              <tbody>
                {view.map(r => (
                  <tr key={r.score} className="border-t border-border">
                    <td className="px-3 py-2 align-middle">
                      <span className="font-semibold text-foreground">{r.score}</span>
                      {editing ? (
                        <input value={r.label} onChange={e => setCell(r.score, "label", e.target.value)}
                          placeholder="label"
                          className="ml-2 w-40 rounded border border-border bg-card px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
                      ) : (
                        <span className="text-muted-foreground"> – {r.label}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 align-middle">
                      {editing ? (
                        <input value={r.annual_increase} onChange={e => setCell(r.score, "annual_increase", e.target.value)}
                          placeholder="—"
                          className="w-48 rounded border border-border bg-card px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
                      ) : (
                        <span className={r.annual_increase ? "text-foreground" : "text-muted-foreground"}>{r.annual_increase || "—"}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 align-middle">
                      {editing ? (
                        <input value={r.birthday_bonus} onChange={e => setCell(r.score, "birthday_bonus", e.target.value)}
                          placeholder="—"
                          className="w-32 rounded border border-border bg-card px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-primary" />
                      ) : (
                        <span className={r.birthday_bonus ? "text-foreground" : "text-muted-foreground"}>{r.birthday_bonus || "—"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isHR && <p className="text-[11px] text-muted-foreground">This guide is maintained by HR.</p>}
      </div>
    </div>
  )
}

function ManageTemplateModal({ currentPeriod, onClose, onCurrentPeriodChange, showToast }: {
  currentPeriod: string
  onClose: () => void
  onCurrentPeriodChange: (value: string) => void
  showToast: (msg: string) => void
}) {
  const [expandedSection, setExpandedSection] = useState<string | null>(null)

  // Which template (period) is being edited, and its data.
  const [periods, setPeriods]         = useState<string[]>([])
  const [selectedPeriod, setSelectedPeriod] = useState(currentPeriod)
  const [sections, setSections]       = useState<TemplateSection[]>([])
  const [loading, setLoading]         = useState(true)
  const [curPeriod, setCurPeriod]     = useState(currentPeriod)

  const [newTitle, setNewTitle]       = useState("")
  const [newType, setNewType]         = useState<"hr" | "invitee">("invitee")
  const [addingSection, setAddingSection] = useState(false)
  const [editId, setEditId]           = useState<string | null>(null)
  const [editVal, setEditVal]         = useState("")
  const [savingEdit, setSavingEdit]   = useState(false)
  const [savingCurrent, setSavingCurrent] = useState(false)

  // New-period (copy-from) panel.
  const [showNewPeriod, setShowNewPeriod] = useState(false)
  const [newPeriodName, setNewPeriodName] = useState("")
  const [sourcePeriod, setSourcePeriod]   = useState(currentPeriod)
  const [cloning, setCloning]             = useState(false)

  const sorted = [...sections].sort((a, b) => a.position - b.position)

  const load = useCallback(async (period: string) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/kpi/template?period=${encodeURIComponent(period)}`)
      if (!res.ok) { showToast("Failed to load template"); return }
      const data = await res.json()
      setSections(Array.isArray(data.sections) ? data.sections : [])
      const list: string[] = Array.isArray(data.periods) ? data.periods : []
      // Keep the selected period visible even if it has no sections yet.
      setPeriods(list.includes(period) ? list : [...list, period])
      if (data.currentPeriod) setCurPeriod(data.currentPeriod)
    } finally {
      setLoading(false)
    }
  }, [showToast])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(selectedPeriod) }, [selectedPeriod, load])

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") onClose() }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  async function createSection(title: string, type: "hr" | "invitee") {
    const res = await fetch("/api/kpi/template/sections", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, type, period: selectedPeriod }),
    })
    if (res.ok) { showToast("Section added"); await load(selectedPeriod) }
    else showToast("Failed to add section")
  }

  async function renameSection(id: string, title: string) {
    const res = await fetch(`/api/kpi/template/sections/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    })
    if (res.ok) { showToast("Section renamed"); await load(selectedPeriod) }
    else showToast("Failed to rename section")
  }

  async function reorderSection(id: string, direction: "up" | "down") {
    const idx = sorted.findIndex(s => s.id === id)
    const swapIdx = direction === "up" ? idx - 1 : idx + 1
    if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return
    const a = sorted[idx], b = sorted[swapIdx]
    const results = await Promise.all([
      fetch(`/api/kpi/template/sections/${a.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: b.position }) }),
      fetch(`/api/kpi/template/sections/${b.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ position: a.position }) }),
    ])
    if (results.every(r => r.ok)) await load(selectedPeriod)
    else showToast("Failed to reorder sections")
  }

  async function deleteSection(id: string, title: string) {
    if (!window.confirm(`Delete section "${title || "(untitled)"}" and all its KPI items from the ${selectedPeriod} template? Existing scores are kept but the section will no longer appear in ${selectedPeriod} reviews.`)) return
    const res = await fetch(`/api/kpi/template/sections/${id}`, { method: "DELETE" })
    if (res.ok) { showToast("Section deleted"); await load(selectedPeriod) }
    else showToast("Failed to delete section")
  }

  async function addItem(sectionId: string, data: { title: string; description: string; min_score: number; max_score: number }) {
    const res = await fetch(`/api/kpi/template/sections/${sectionId}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    })
    if (res.ok) { showToast("KPI added"); await load(selectedPeriod) }
    else showToast("Failed to add KPI")
  }

  async function editItem(itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) {
    const res = await fetch(`/api/kpi/template/items/${itemId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    })
    if (res.ok) { showToast("KPI updated"); await load(selectedPeriod) }
    else showToast("Failed to update KPI")
  }

  async function deleteItem(itemId: string, title: string) {
    if (!window.confirm(`Delete KPI "${title}" from the ${selectedPeriod} template? It will be removed for ALL staff in ${selectedPeriod}. Existing scores are kept.`)) return
    const res = await fetch(`/api/kpi/template/items/${itemId}`, { method: "DELETE" })
    if (res.ok) { showToast("KPI deleted"); await load(selectedPeriod) }
    else showToast("Failed to delete KPI")
  }

  async function setAsCurrent() {
    setSavingCurrent(true)
    const res = await fetch("/api/kpi/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "current_period", value: selectedPeriod }),
    })
    if (res.ok) { setCurPeriod(selectedPeriod); onCurrentPeriodChange(selectedPeriod); showToast(`Current period set to ${selectedPeriod}`) }
    else showToast("Failed to update current period")
    setSavingCurrent(false)
  }

  async function createPeriod() {
    const name = newPeriodName.trim()
    if (!name) return
    if (periods.includes(name)) { showToast(`A template for "${name}" already exists`); return }
    setCloning(true)
    const res = await fetch("/api/kpi/template/clone", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from_period: sourcePeriod, to_period: name }),
    })
    if (res.ok) {
      showToast(`Created ${name} from ${sourcePeriod}`)
      setShowNewPeriod(false)
      setNewPeriodName("")
      setSelectedPeriod(name) // triggers load()
    } else {
      const err = await res.json().catch(() => ({}))
      showToast(err.error ?? "Failed to create period")
    }
    setCloning(false)
  }

  async function saveRename(id: string) {
    if (!editVal.trim()) { setEditId(null); return }
    setSavingEdit(true)
    await renameSection(id, editVal.trim())
    setSavingEdit(false)
    setEditId(null)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4" onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-card border border-border p-6 shadow-xl space-y-6" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-bold text-lg">Manage KPI Template</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Select a period to edit its sections and KPIs, or start a new period from an existing one</p>
          </div>
          <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground transition-colors"><X size={18} /></button>
        </div>

        {/* Template / period selector */}
        <div className="rounded-xl border border-border bg-muted/10 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">Editing template</p>
            <button type="button" onClick={() => { setSourcePeriod(selectedPeriod); setShowNewPeriod(v => !v) }}
              className="h-7 px-2 rounded-lg border border-border flex items-center gap-1 text-[11px] text-muted-foreground hover:text-primary hover:border-primary/60 transition-colors">
              <Plus size={11} /> New period
            </button>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select value={selectedPeriod} onChange={e => setSelectedPeriod(e.target.value)}
              className="flex-1 min-w-[140px] rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary">
              {periods.map(p => (
                <option key={p} value={p}>{p}{p === curPeriod ? "  •  current" : ""}</option>
              ))}
            </select>
            {selectedPeriod === curPeriod ? (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 px-2">
                <Check size={12} /> Current period
              </span>
            ) : (
              <Button size="sm" variant="outline" disabled={savingCurrent} onClick={setAsCurrent} className="h-9 text-xs gap-1">
                {savingCurrent ? <Loader2 size={11} className="animate-spin" /> : <Check size={11} />} Set as current
              </Button>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">The current period is what new reviews default to. Editing a template updates every review in that period.</p>

          {showNewPeriod && (
            <div className="rounded-lg border border-dashed border-primary/40 bg-primary/5 p-3 space-y-2 mt-1">
              <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">New period</p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input value={newPeriodName} onChange={e => setNewPeriodName(e.target.value)} placeholder="Name, e.g. Q1 2027"
                  className="flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
                <select value={sourcePeriod} onChange={e => setSourcePeriod(e.target.value)}
                  className="rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                  {periods.map(p => <option key={p} value={p}>Copy from {p}</option>)}
                </select>
                <Button size="sm" disabled={!newPeriodName.trim() || cloning} onClick={createPeriod} className="h-9 text-xs gap-1">
                  {cloning ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Create
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">Copies section titles and KPI titles/descriptions only — no reviews or scores.</p>
            </div>
          )}
        </div>

        {/* Sections */}
        <div className="space-y-3">
          <p className="text-sm font-semibold">Sections <span className="text-muted-foreground font-normal">· {selectedPeriod}</span></p>
          {loading ? (
            <div className="flex items-center justify-center py-6"><Loader2 size={20} className="animate-spin text-muted-foreground" /></div>
          ) : sorted.length === 0 ? (
            <p className="text-xs text-muted-foreground italic">No sections in this period yet — add one below, or use “New period” to copy from another.</p>
          ) : null}
          <div className="space-y-2">
            {sorted.map((section, idx) => (
              <div key={section.id} className="rounded-xl border border-border bg-card">
               <div className="flex items-center gap-2 px-3 py-2.5">
                <div className="flex flex-col">
                  <button type="button" disabled={idx === 0} onClick={() => reorderSection(section.id, "up")}
                    className="text-muted-foreground hover:text-primary disabled:opacity-20 disabled:cursor-not-allowed">
                    <ArrowUp size={13} />
                  </button>
                  <button type="button" disabled={idx === sorted.length - 1} onClick={() => reorderSection(section.id, "down")}
                    className="text-muted-foreground hover:text-primary disabled:opacity-20 disabled:cursor-not-allowed">
                    <ArrowDown size={13} />
                  </button>
                </div>
                <div className="flex-1 min-w-0">
                  {editId === section.id ? (
                    <input autoFocus value={editVal} onChange={e => setEditVal(e.target.value)}
                      onKeyDown={e => { if (e.key === "Enter") saveRename(section.id) }}
                      className="w-full rounded-lg border border-primary bg-card px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
                  ) : (
                    <p className="text-sm font-medium truncate">{section.title || "(untitled section)"}</p>
                  )}
                  <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                    {section.kpi_template_items?.length ?? 0} item{(section.kpi_template_items?.length ?? 0) !== 1 ? "s" : ""}
                  </span>
                </div>
                {editId === section.id ? (
                  <>
                    <Button size="sm" onClick={() => saveRename(section.id)} disabled={savingEdit} className="h-7 text-xs gap-1">
                      {savingEdit ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditId(null)} className="h-7 text-xs">Cancel</Button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => setExpandedSection(expandedSection === section.id ? null : section.id)}
                      className="h-7 px-2 rounded-lg border border-border flex items-center gap-1 text-[11px] text-muted-foreground hover:text-primary hover:border-primary/60 transition-colors">
                      <ChevronDown size={11} className={cn("transition-transform", expandedSection === section.id ? "" : "-rotate-90")} /> KPIs
                    </button>
                    <button type="button" onClick={() => { setEditId(section.id); setEditVal(section.title) }}
                      className="w-7 h-7 rounded-lg border border-border flex items-center justify-center text-muted-foreground hover:text-primary hover:border-primary/60 transition-colors">
                      <Pencil size={12} />
                    </button>
                    <button type="button" onClick={() => deleteSection(section.id, section.title)}
                      className="w-7 h-7 rounded-lg border border-destructive/30 flex items-center justify-center text-destructive hover:bg-destructive/5 transition-colors">
                      <Trash2 size={12} />
                    </button>
                  </>
                )}
               </div>
               {expandedSection === section.id && (
                 <div className="px-3 pb-3">
                   <GlobalItemsEditor section={section} onAdd={addItem} onEdit={editItem} onDelete={deleteItem} />
                 </div>
               )}
              </div>
            ))}
          </div>

          {/* Add section */}
          <div className="rounded-xl border border-dashed border-border p-4 space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Add a section</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="Section name, e.g. Leadership"
                className="flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
              <select value={newType} onChange={e => setNewType(e.target.value as "hr" | "invitee")}
                className="rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                <option value="invitee">Scored by peers</option>
                <option value="hr">Scored by HR</option>
              </select>
              <Button size="sm" disabled={!newTitle.trim() || addingSection}
                onClick={async () => { setAddingSection(true); await createSection(newTitle.trim(), newType); setNewTitle(""); setNewType("invitee"); setAddingSection(false) }}
                className="h-9 text-xs gap-1">
                {addingSection ? <Loader2 size={11} className="animate-spin" /> : <Plus size={11} />} Add
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">Use &quot;KPIs&quot; on a section to add or edit its KPIs for all staff. Per-staff changes are made inside each person&apos;s review.</p>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Main Page ──────────────────────────────────────────────────────────────────

type Tab = "reviews" | "mykpi" | "team" | "toscore"

export function KpiPageClient({ isHR, currentEmployeeId, isManager = false }: { isHR: boolean; currentEmployeeId: string | null; isManager?: boolean }) {
  const [tab, setTab]                     = useState<Tab>(isHR ? "reviews" : "mykpi")
  const [reviewTemplates, setReviewTemplates] = useState<Record<string, TemplateSection[]>>({})
  const [reviews, setReviews]             = useState<Review[]>([])
  const [scores, setScores]               = useState<Record<string, Score[]>>({})
  const [finalComments, setFinalComments] = useState<Record<string, FinalComment[]>>({})
  const [allEmployees, setAllEmployees]   = useState<Employee[]>([])
  const [loading, setLoading]             = useState(true)
  const [showCreate, setShowCreate]       = useState(false)
  const [createPreselect, setCreatePreselect] = useState<{ employeeId?: string; slot?: Slot }>({})
  const [creating, setCreating]           = useState(false)
  const [currentPeriod, setCurrentPeriod] = useState("Q1 2026")
  const [toast, setToast]                 = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget]   = useState<string | null>(null)
  const [deleting, setDeleting]           = useState(false)
  const [showManage, setShowManage]       = useState(false)
  const [showRatingGuide, setShowRatingGuide] = useState(false)
  const [ratingScale, setRatingScale]     = useState<RatingRow[]>([])
  const [selectedYear, setSelectedYear]   = useState<number>(new Date().getFullYear())

  // Years offered in the filter: every year that has reviews, plus the current
  // period's year and the next year (so a new year can always be started).
  const availableYears = useMemo(() => {
    const years = new Set<number>()
    for (const r of reviews) { const y = periodToYear(r.period); if (y) years.add(y) }
    const base = periodToYear(currentPeriod) ?? new Date().getFullYear()
    years.add(base)
    years.add(base + 1)
    years.add(selectedYear)
    return Array.from(years).sort((a, b) => a - b)
  }, [reviews, currentPeriod, selectedYear])

  function showToast(msg: string) {
    setToast(msg)
    setTimeout(() => setToast(null), 6000)
  }

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    // Silent refreshes skip the full-screen spinner so the list (and any
    // expanded staff row) stays mounted and keeps its open state.
    if (!opts?.silent) setLoading(true)
    try {
      const [rRes, eRes, settRes, rsRes] = await Promise.all([
        fetch("/api/kpi/reviews"),
        isHR ? fetch("/api/employees/active") : Promise.resolve(null),
        isHR ? fetch("/api/kpi/settings") : Promise.resolve(null),
        fetch("/api/kpi/rating-scale"),
      ])
      const [rData, eData, settData, rsData] = await Promise.all([
        rRes.ok ? rRes.json() : [],
        eRes?.ok ? eRes!.json() : [],
        settRes?.ok ? settRes!.json() : null,
        rsRes.ok ? rsRes.json() : [],
      ])
      const revs: Review[] = Array.isArray(rData) ? rData : []
      setReviews(revs)
      setAllEmployees(Array.isArray(eData) ? eData : [])
      setRatingScale(Array.isArray(rsData) ? rsData : [])
      if (settData?.current_period) setCurrentPeriod(settData.current_period)

      if (revs.length > 0) {
        // One request per chunk of reviews (not three per review), so the page
        // opens with a handful of round trips instead of hundreds.
        const CHUNK = 60
        const chunks: string[][] = []
        for (let i = 0; i < revs.length; i += CHUNK) chunks.push(revs.slice(i, i + CHUNK).map(r => r.id))
        const details: { scores?: Record<string, Score[]>; templates?: Record<string, TemplateSection[]>; finalComments?: Record<string, FinalComment[]> }[] =
          await Promise.all(chunks.map(ids =>
            fetch(`/api/kpi/review-details?ids=${ids.join(",")}`)
              .then(res => res.ok ? res.json() : {})
              .catch(() => ({}))
          ))
        const smap: Record<string, Score[]> = {}
        const tmap: Record<string, TemplateSection[]> = {}
        const fmap: Record<string, FinalComment[]> = {}
        for (const r of revs) { smap[r.id] = []; tmap[r.id] = []; fmap[r.id] = [] }
        for (const d of details) {
          for (const [id, data] of Object.entries(d.scores ?? {})) smap[id] = Array.isArray(data) ? data : []
          for (const [id, data] of Object.entries(d.templates ?? {})) tmap[id] = Array.isArray(data) ? data : []
          for (const [id, data] of Object.entries(d.finalComments ?? {})) fmap[id] = Array.isArray(data) ? data : []
        }
        setScores(smap)
        setReviewTemplates(tmap)
        setFinalComments(fmap)
      }
    } catch {
      showToast("Failed to load data")
    } finally {
      if (!opts?.silent) setLoading(false)
    }
  }, [isHR])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void loadAll() }, [loadAll])

  async function handleScoreChange(reviewId: string, itemId: string, score: number | null, comments: string, scorerId: string | null) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/scores`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item_id: itemId, score, comments, scorer_id: scorerId }),
    }).catch(() => null)
    if (res?.ok) {
      const updated: Score = await res.json()
      setScores(prev => {
        const list = (prev[reviewId] ?? []).filter(s => !(s.item_id === itemId && s.scorer_id === updated.scorer_id))
        return { ...prev, [reviewId]: [...list, updated] }
      })
      return true
    }
    const reason = await saveErrorReason(res)
    showToast(`Score not saved — ${reason}`)
    reportError({ message: reason, route: `/api/kpi/reviews/${reviewId}/scores`, method: "PUT", status: res?.status ?? 0, section: "KPI · Scores", detail: "client" })
    return false
  }

  async function handleSaveFinalComment(reviewId: string, authorId: string | null, comment: string) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/final-comments`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author_id: authorId, comment }),
    }).catch(() => null)
    if (res?.ok) {
      const updated: FinalComment = await res.json()
      setFinalComments(prev => {
        const list = (prev[reviewId] ?? []).filter(c => (c.author_id ?? "hr") !== (updated.author_id ?? "hr"))
        return { ...prev, [reviewId]: [...list, updated] }
      })
      showToast("Final comment saved")
    } else {
      const reason = await saveErrorReason(res)
      showToast(`Comment not saved — ${reason}`)
      reportError({ message: reason, route: `/api/kpi/reviews/${reviewId}/final-comments`, method: "PUT", status: res?.status ?? 0, section: "KPI · Final comments", detail: "client" })
    }
  }

  async function handleAddInvitee(reviewId: string, inviteeIds: string[], sendEmail: boolean, sectionIds: string[]) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/invitees`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invitee_ids: inviteeIds, send_email: sendEmail, section_ids: sectionIds }),
    })
    if (res.ok) {
      const data = await res.json().catch(() => null)
      if (sendEmail) showToast(`Reviewers added · ${data?.emailed ?? 0} emailed`)
      else showToast("Reviewers added")
      await loadAll({ silent: true })
    } else showToast("Failed to add reviewers")
  }

  async function handleSetSections(reviewId: string, reviewInviteeId: string, sectionIds: string[]) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/invitees`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ review_invitee_id: reviewInviteeId, section_ids: sectionIds }),
    })
    if (res.ok) { showToast("Sections updated"); await loadAll({ silent: true }) }
    else showToast("Failed to update sections")
  }

  async function handleRemoveInvitee(reviewId: string, inviteeId: string) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/invitees`, {
      method: "DELETE", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invitee_id: inviteeId }),
    })
    if (res.ok) await loadAll({ silent: true })
    else showToast("Failed to remove invitee")
  }

  async function handleToggleOnboardingKpi(employeeId: string, show: boolean) {
    const setFlag = (v: boolean) =>
      setAllEmployees(prev => prev.map(e => e.id === employeeId ? { ...e, show_onboarding_kpi: v } : e))
    setFlag(show)
    try {
      const res = await fetch(`/api/kpi/employees/${employeeId}/onboarding-kpi`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ show_onboarding_kpi: show }),
      })
      if (!res.ok) throw new Error()
    } catch {
      setFlag(!show)
      showToast("Couldn't change the 3-month KPI setting. Please try again.")
    }
  }

  async function handleStatusChange(reviewId: string, status: string) {
    const prev = reviews.find(r => r.id === reviewId)?.status
    setReviews(rs => rs.map(r => r.id === reviewId ? { ...r, status: status as Review["status"] } : r))
    const res = await fetch(`/api/kpi/reviews/${reviewId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    })
    if (!res.ok) {
      if (prev) setReviews(rs => rs.map(r => r.id === reviewId ? { ...r, status: prev } : r))
      showToast("Failed to update status")
      return
    }
    if (status === "active") showToast("Review published")
    // Completing triggers AI action points server-side — reload so they show.
    if (status === "completed") {
      const data = await res.json().catch(() => null)
      showToast(data?.actionPoints?.generated
        ? "Completed — AI action points drafted for your approval"
        : data?.actionPoints?.reason && !["disabled", "kept_hr_draft"].includes(data.actionPoints.reason)
          ? `Completed — action points not drafted: ${data.actionPoints.message ?? data.actionPoints.reason}`
          : "Review completed")
      await loadAll({ silent: true })
    }
  }

  async function handleDeleteReview(reviewId: string) {
    setDeleteTarget(reviewId)
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    const res = await fetch(`/api/kpi/reviews/${deleteTarget}`, { method: "DELETE" })
    setDeleting(false)
    setDeleteTarget(null)
    if (res.ok) {
      setReviews(prev => prev.filter(r => r.id !== deleteTarget))
      showToast("Review deleted")
    } else {
      showToast("Failed to delete review")
    }
  }

  // ── Per-review (per-staff) KPI edits ──────────────────────────────────
  async function handleReviewEditItem(reviewId: string, itemId: string, data: { title: string; description: string; min_score: number; max_score: number }) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/items/${itemId}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
    if (res.ok) { showToast("KPI updated for this staff member only"); await loadAll({ silent: true }) }
    else showToast("Failed to update KPI")
  }

  async function handleReviewAddItem(reviewId: string, sectionId: string, data: { title: string; description: string; min_score: number; max_score: number }) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/items`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ section_id: sectionId, ...data }),
    })
    if (res.ok) { showToast("KPI added for this staff member only"); await loadAll({ silent: true }) }
    else showToast("Failed to add KPI")
  }

  async function handleReviewRemoveItem(reviewId: string, itemId: string, title: string) {
    if (!window.confirm(`Remove "${title}" from this staff member's review only? Other staff are unaffected.`)) return
    const res = await fetch(`/api/kpi/reviews/${reviewId}/items/${itemId}?action=remove`, { method: "DELETE" })
    if (res.ok) { showToast("KPI removed for this staff member"); await loadAll({ silent: true }) }
    else showToast("Failed to remove KPI")
  }

  async function handleReviewResetItem(reviewId: string, itemId: string) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/items/${itemId}?action=reset`, { method: "DELETE" })
    if (res.ok) { showToast("KPI reset to the global template"); await loadAll({ silent: true }) }
    else showToast("Failed to reset KPI")
  }

  // Copy this staff member's custom KPIs (titles/descriptions only, no scores)
  // from another of their reviews into this review's matching section.
  async function handleCopyReviewItems(reviewId: string, fromReviewId: string, sectionId: string) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}/items/copy`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from_review_id: fromReviewId, section_id: sectionId }),
    })
    if (res.ok) {
      const { copied } = await res.json()
      showToast(copied > 0 ? `Copied ${copied} KPI${copied === 1 ? "" : "s"}` : "Nothing new to copy — all KPIs already present")
      await loadAll({ silent: true })
    } else {
      const err = await res.json().catch(() => ({}))
      showToast(err.error ?? "Failed to copy KPIs")
    }
  }

  async function handleUpdateReviewDetails(reviewId: string, data: { title: string; period: string; deadline: string | null; status_changed_at?: string | null }) {
    const res = await fetch(`/api/kpi/reviews/${reviewId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
    if (res.ok) {
      setReviews(rs => rs.map(r => r.id === reviewId ? { ...r, ...data } : r))
      showToast("Review details updated")
    } else showToast("Failed to update review details")
  }

  async function handleCreate(d: { employee_id: string; period: string; title: string; deadline: string }) {
    setCreating(true)
    const res = await fetch("/api/kpi/reviews", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(d),
    })
    if (res.ok) {
      const created = await res.json().catch(() => null)
      const inh = created?.inherited as { baseline: string | null; sectionsCreated: number; itemsCopied: number } | undefined
      let msg = "Review created"
      if (inh?.itemsCopied) msg = `Review created — copied ${inh.itemsCopied} KPI${inh.itemsCopied === 1 ? "" : "s"} from ${inh.baseline}`
      else if (inh?.sectionsCreated) msg = `Review created — template set up from ${inh.baseline}`
      showToast(msg); setShowCreate(false); setCreatePreselect({}); await loadAll({ silent: true })
    }
    else { const err = await res.json(); showToast(err.error ?? "Failed to create review") }
    setCreating(false)
  }

  function handleShowCreate(employeeId?: string, slot?: Slot) {
    setCreatePreselect({ employeeId, slot })
    setShowCreate(true)
  }

  // Reviews the viewer was asked to score (any year) — the tab shows only then.
  const toScoreCount = reviews.filter(r => r.kpi_review_invitees?.some(i => i.invitee_id === currentEmployeeId)).length
  const pendingInvites = reviews.filter(r => r.kpi_review_invitees?.some(i => i.invitee_id === currentEmployeeId && i.status === "pending")).length
  const tabs: { id: Tab; label: string; icon: React.ElementType; badge?: number }[] = [
    ...(isHR ? [{ id: "reviews" as Tab, label: "All Reviews", icon: BarChart3 }] : []),
    { id: "mykpi" as Tab, label: "My KPI", icon: Target },
    ...(isManager ? [{ id: "team" as Tab, label: "My Team", icon: Users }] : []),
    ...(toScoreCount > 0 || tab === "toscore" ? [{ id: "toscore" as Tab, label: "Reviews to Score", icon: FileText, badge: pendingInvites }] : []),
  ]

  return (
    <div className="space-y-0">
      {/* Toast */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 bg-foreground text-background text-sm px-4 py-2.5 rounded-xl shadow-lg">
          {toast}
        </div>
      )}

      {/* Tab bar — only shown for non-HR (who have only one tab) or when HR is on assignments tab */}
      {(!isHR || tab !== "reviews") && (
        <div className="flex items-center gap-1 mb-6 border-b border-border">
          {tabs.map(t => {
            const Icon = t.icon
            return (
              <button key={t.id} type="button" onClick={() => setTab(t.id)}
                className={cn("flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors",
                  tab === t.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}
              >
                <Icon size={15} /> {t.label}
                {!!t.badge && <span className="ml-1 rounded-full bg-primary text-primary-foreground text-[10px] font-bold px-1.5 py-0.5">{t.badge}</span>}
              </button>
            )
          })}
        </div>
      )}

      {isHR && tab === "reviews" && (
        <div className="flex items-center gap-1 mb-4">
          {tabs.map(t => {
            const Icon = t.icon
            return (
              <button key={t.id} type="button" onClick={() => setTab(t.id)}
                className={cn("flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 -mb-px transition-colors",
                  tab === t.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}
              >
                <Icon size={15} /> {t.label}
                {!!t.badge && <span className="ml-1 rounded-full bg-primary text-primary-foreground text-[10px] font-bold px-1.5 py-0.5">{t.badge}</span>}
              </button>
            )
          })}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center h-64">
          <Loader2 size={28} className="animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {tab === "reviews" && isHR && (
            <HRAdminView
              onToggleOnboardingKpi={handleToggleOnboardingKpi}
              reviewTemplates={reviewTemplates}
              reviews={reviews}
              scores={scores}
              finalComments={finalComments}
              allEmployees={allEmployees}
              currentEmployeeId={currentEmployeeId}
              onScoreChange={handleScoreChange}
              onSaveFinalComment={handleSaveFinalComment}
              onAddInvitee={handleAddInvitee}
              onRemoveInvitee={handleRemoveInvitee}
              onSetSections={handleSetSections}
              onStatusChange={handleStatusChange}
              onDelete={handleDeleteReview}
              onAddItem={handleReviewAddItem}
              onCopyItems={handleCopyReviewItems}
              onEditItem={handleReviewEditItem}
              onRemoveItem={handleReviewRemoveItem}
              onResetItem={handleReviewResetItem}
              onUpdateReviewDetails={handleUpdateReviewDetails}
              onShowCreate={handleShowCreate}
              onManageTemplate={() => setShowManage(true)}
              onShowRatingGuide={() => setShowRatingGuide(true)}
              ratingScale={ratingScale}
              selectedYear={selectedYear}
              setSelectedYear={setSelectedYear}
              availableYears={availableYears}
            />
          )}

          {(tab === "mykpi" || tab === "team" || tab === "toscore") && (
            <>
              <div className="flex items-start justify-between gap-4 mb-6">
                <div>
                  <h1 className="text-2xl font-bold tracking-tight">
                    {tab === "mykpi" ? "My KPI" : tab === "team" ? "My Team" : "Reviews to Score"}
                  </h1>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    {tab === "mykpi" ? "Your KPIs for every quarter, with scores once published"
                      : tab === "team" ? "KPI reviews for the people you manage"
                      : "Reviews HR has asked you to score"}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <select
                    value={selectedYear}
                    onChange={e => setSelectedYear(Number(e.target.value))}
                    className="h-9 rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground outline-none focus:border-ring"
                    aria-label="Review year"
                  >
                    {availableYears.map(y => <option key={y} value={y}>{y}</option>)}
                  </select>
                  <Button size="sm" variant="outline" onClick={() => setShowRatingGuide(true)} className="gap-1.5 h-9 text-xs">
                    <BarChart3 size={13} /> Rating Guide
                  </Button>
                </div>
              </div>
              {(() => {
                const shared = {
                  reviews, scores, reviewTemplates, finalComments, currentEmployeeId, isHR,
                  onScoreChange: handleScoreChange, onSaveFinalComment: handleSaveFinalComment,
                  loadAll, showToast, ratingScale, selectedYear,
                  onShowRatingGuide: () => setShowRatingGuide(true),
                }
                if (tab === "mykpi") return <MyKpiView {...shared} />
                if (tab === "team") return <MyTeamView {...shared} />
                return <ReviewsToScoreView {...shared} />
              })()}
            </>
          )}
        </>
      )}

      {showCreate && (
        <CreateReviewModal
          employees={allEmployees}
          currentPeriod={currentPeriod}
          selectedYear={selectedYear}
          preselectedEmployeeId={createPreselect.employeeId}
          preselectedSlot={createPreselect.slot}
          onSave={handleCreate}
          onClose={() => { setShowCreate(false); setCreatePreselect({}) }}
          saving={creating}
        />
      )}

      {deleteTarget && (
        <ConfirmDeleteModal
          onConfirm={confirmDelete}
          onCancel={() => setDeleteTarget(null)}
          deleting={deleting}
        />
      )}

      {showManage && isHR && (
        <ManageTemplateModal
          currentPeriod={currentPeriod}
          onClose={() => { setShowManage(false); void loadAll({ silent: true }) }}
          onCurrentPeriodChange={setCurrentPeriod}
          showToast={showToast}
        />
      )}

      {showRatingGuide && (
        <RatingGuideModal
          isHR={isHR}
          onClose={() => setShowRatingGuide(false)}
          showToast={showToast}
        />
      )}
    </div>
  )
}
