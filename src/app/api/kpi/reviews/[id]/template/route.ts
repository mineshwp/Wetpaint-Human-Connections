import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { canViewReview } from "@/lib/kpi/access"
import { getEmployeeIdForUser, getUserRole, canAccessEmployee } from "@/lib/auth"
import { createAdminClient } from "@/lib/supabase/admin"
import { buildReviewTemplate, type ReviewItemOverride } from "@/lib/kpi/review-template"

// Returns the KPI template as it applies to ONE review: the global template
// with this review's per-item overrides applied and hidden items removed,
// plus this review's own custom items. Any authenticated user who can see the
// review's scores can read it (scoring UI needs it).
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: reviewId } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  // Normally the same people who can see the review. Extra: the staff member
  // (and their manager) can read the KPI list (no scores) of a not-yet-published review so
  // the quarter shows as Pending with its KPIs. Reads then use the service
  // client, since RLS hides unpublished reviews' custom KPIs.
  let db = supabase
  if (!(await canViewReview(supabase, user.id, reviewId))) {
    const [role, myEmployeeId] = await Promise.all([
      getUserRole(supabase, user.id),
      getEmployeeIdForUser(supabase, user.id),
    ])
    const admin = createAdminClient()
    const { data: pending } = myEmployeeId
      ? await admin.from("kpi_reviews").select("employee_id").eq("id", reviewId).eq("status", "draft").maybeSingle()
      : { data: null }
    const ok = !!pending && (
      pending.employee_id === myEmployeeId ||
      (role === "manager" && await canAccessEmployee(supabase, user.id, role, pending.employee_id))
    )
    if (!ok) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    db = admin
  }

  // Templates are per-period: a review reads the template for its own period.
  const { data: review, error: revErr } = await db
    .from("kpi_reviews")
    .select("period")
    .eq("id", reviewId)
    .maybeSingle()
  if (revErr) {
    console.error("[GET /api/kpi/reviews/[id]/template] review lookup", revErr)
    return NextResponse.json({ error: "Failed to load template" }, { status: 500 })
  }
  if (!review) return NextResponse.json({ error: "Review not found" }, { status: 404 })

  const [{ data: sections, error: secErr }, { data: overrides }] = await Promise.all([
    db
      .from("kpi_template_sections")
      .select("id, title, type, position, is_active, kpi_template_items(id, section_id, title, description, min_score, max_score, position, is_active, review_id)")
      .eq("is_active", true)
      .eq("period", review.period)
      .order("position"),
    db
      .from("kpi_review_item_overrides")
      .select("item_id, hidden, title, description, min_score, max_score")
      .eq("review_id", reviewId),
  ])

  if (secErr) {
    console.error("[GET /api/kpi/reviews/[id]/template]", secErr)
    return NextResponse.json({ error: "Failed to load template" }, { status: 500 })
  }

  const result = buildReviewTemplate(sections ?? [], (overrides ?? []) as ReviewItemOverride[], reviewId)

  return NextResponse.json(result)
}
