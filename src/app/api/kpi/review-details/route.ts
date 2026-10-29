import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { getUserRole, getEmployeeIdForUser, getTeamScope, applyTeamScope } from "@/lib/auth"
import { isPublished } from "@/lib/kpi/access"
import { buildReviewTemplate, type RawSection, type ReviewItemOverride } from "@/lib/kpi/review-template"

const MAX_IDS = 300
const PAGE = 1000 // PostgREST caps a response at 1000 rows
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Read every row of a query, paging past the 1000-row response cap. */
async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1)
    if (error) throw error
    rows.push(...(data ?? []))
    if (!data || data.length < PAGE) return rows
  }
}

/**
 * Everything the KPI page needs for MANY reviews in one round trip: each
 * review's scores, its template (overrides applied) and its final comments.
 * Replaces three requests per review (/scores, /template, /final-comments),
 * with the same access rules as those routes:
 *  - scores + final comments: canViewReview (HR; invitees; once published the
 *    staff member and managers who can see them)
 *  - template: the same people, plus the staff member / their manager on a
 *    not-yet-published draft (so the quarter shows as Pending with its KPIs)
 * Reviews the caller can't read come back as empty lists, as before.
 *
 * GET /api/kpi/review-details?ids=<id>,<id>,…
 */
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  const ids = Array.from(new Set((req.nextUrl.searchParams.get("ids") ?? "").split(",").filter(Boolean)))
  if (ids.length > MAX_IDS || ids.some((id) => !UUID.test(id))) {
    return NextResponse.json({ error: "Invalid ids" }, { status: 400 })
  }

  const scores: Record<string, unknown[]> = {}
  const templates: Record<string, unknown[]> = {}
  const finalComments: Record<string, unknown[]> = {}
  for (const id of ids) { scores[id] = []; templates[id] = []; finalComments[id] = [] }
  if (ids.length === 0) return NextResponse.json({ scores, templates, finalComments })

  const [role, myEmployeeId] = await Promise.all([
    getUserRole(supabase, user.id),
    getEmployeeIdForUser(supabase, user.id),
  ])
  if (!role || role === "applicant") return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const admin = createAdminClient()

  try {
    // Status/owner of every requested review. Service client: drafts are hidden
    // from sessions by RLS, and access is decided below.
    const { data: reviewRows, error: rErr } = await admin
      .from("kpi_reviews")
      .select("id, employee_id, status, period")
      .in("id", ids)
    if (rErr) throw rErr
    const reviews = reviewRows ?? []

    const canRead = new Set<string>()
    const canTemplate = new Set<string>()

    if (role === "hr") {
      for (const r of reviews) { canRead.add(r.id); canTemplate.add(r.id) }
    } else if (myEmployeeId) {
      const [{ data: myInvites }, scope] = await Promise.all([
        supabase.from("kpi_review_invitees").select("review_id").eq("invitee_id", myEmployeeId).in("review_id", ids),
        getTeamScope(supabase, role, myEmployeeId),
      ])
      const invited = new Set((myInvites ?? []).map((i) => i.review_id as string))

      let team = new Set<string>()
      if (scope.kind !== "none") {
        const { data } = await applyTeamScope(supabase.from("employees").select("id"), scope)
        team = new Set((data ?? []).map((e) => e.id as string))
      }
      const inMyTeam = (employeeId: string) =>
        role === "manager" && employeeId !== myEmployeeId && team.has(employeeId)

      for (const r of reviews) {
        const published = isPublished(r.status)
        const view =
          (r.employee_id === myEmployeeId && published) ||
          invited.has(r.id) ||
          (published && inMyTeam(r.employee_id))
        if (view) { canRead.add(r.id); canTemplate.add(r.id) }
        else if (r.status === "draft" && (r.employee_id === myEmployeeId || inMyTeam(r.employee_id))) {
          canTemplate.add(r.id)
        }
      }
    }

    const readIds = ids.filter((id) => canRead.has(id))
    const templateReviews = reviews.filter((r) => canTemplate.has(r.id))
    const periods = Array.from(new Set(templateReviews.map((r) => r.period as string)))

    const [scoreRows, commentRows, sections, overrides] = await Promise.all([
      readIds.length
        // User client: RLS stays as a second line of defence for scores/comments.
        ? fetchAll<{ review_id: string }>((from, to) =>
            supabase.from("kpi_scores").select("*").in("review_id", readIds).order("id").range(from, to))
        : Promise.resolve([]),
      readIds.length
        ? fetchAll<{ review_id: string }>((from, to) =>
            supabase
              .from("kpi_final_comments")
              .select("id, review_id, author_id, comment, updated_at")
              .in("review_id", readIds)
              .order("id")
              .range(from, to))
        : Promise.resolve([]),
      periods.length
        ? fetchAll<RawSection & { period: string }>((from, to) =>
            admin
              .from("kpi_template_sections")
              .select("id, title, type, position, is_active, period, kpi_template_items(id, section_id, title, description, min_score, max_score, position, is_active, review_id)")
              .eq("is_active", true)
              .in("period", periods)
              .order("position")
              .order("id")
              .range(from, to))
        : Promise.resolve([]),
      templateReviews.length
        ? fetchAll<ReviewItemOverride & { review_id: string }>((from, to) =>
            admin
              .from("kpi_review_item_overrides")
              .select("review_id, item_id, hidden, title, description, min_score, max_score")
              .in("review_id", templateReviews.map((r) => r.id))
              .order("review_id")
              .order("item_id")
              .range(from, to))
        : Promise.resolve([]),
    ])

    for (const s of scoreRows) scores[s.review_id]?.push(s)
    for (const c of commentRows) finalComments[c.review_id]?.push(c)

    const sectionsByPeriod = new Map<string, RawSection[]>()
    for (const s of sections) {
      const list = sectionsByPeriod.get(s.period) ?? []
      list.push(s)
      sectionsByPeriod.set(s.period, list)
    }
    const overridesByReview = new Map<string, ReviewItemOverride[]>()
    for (const o of overrides) {
      const list = overridesByReview.get(o.review_id) ?? []
      list.push(o)
      overridesByReview.set(o.review_id, list)
    }
    for (const r of templateReviews) {
      templates[r.id] = buildReviewTemplate(
        sectionsByPeriod.get(r.period as string) ?? [],
        overridesByReview.get(r.id) ?? [],
        r.id
      )
    }
  } catch (err) {
    console.error("[GET /api/kpi/review-details]", err)
    return NextResponse.json({ error: "Failed to load review details" }, { status: 500 })
  }

  return NextResponse.json({ scores, templates, finalComments })
}
