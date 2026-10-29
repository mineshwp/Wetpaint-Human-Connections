interface RawItem {
  id: string
  section_id: string
  title: string
  description: string | null
  min_score: number
  max_score: number
  position: number
  is_active: boolean
  review_id: string | null
}

export interface ReviewItemOverride {
  item_id: string
  hidden: boolean
  title: string | null
  description: string | null
  min_score: number | null
  max_score: number | null
}

export interface RawSection {
  id: string
  title: string
  type: string
  position: number
  is_active: boolean
  kpi_template_items?: unknown
}

/**
 * One review's view of a period's template: the global items with this
 * review's overrides applied and hidden items removed, plus its own custom
 * items. Shared by the single-review and bulk template routes.
 */
export function buildReviewTemplate(
  sections: RawSection[],
  overrides: ReviewItemOverride[],
  reviewId: string
) {
  const overrideByItem = new Map<string, ReviewItemOverride>()
  for (const o of overrides) overrideByItem.set(o.item_id, o)

  return sections.map((section) => {
    const raw = (section.kpi_template_items ?? []) as RawItem[]
    const items = raw
      .filter((i) => i.is_active)
      // Global items (review_id null) OR this review's own custom items.
      .filter((i) => i.review_id === null || i.review_id === reviewId)
      .map((i) => {
        const ov = i.review_id === null ? overrideByItem.get(i.id) : undefined
        if (ov?.hidden) return null // globally-present but hidden for this review
        return {
          id: i.id,
          section_id: i.section_id,
          title: ov?.title ?? i.title,
          description: ov?.description ?? i.description,
          min_score: ov?.min_score ?? i.min_score,
          max_score: ov?.max_score ?? i.max_score,
          position: i.position,
          is_active: true,
          _custom: i.review_id === reviewId,
          _overridden: !!ov && (ov.title !== null || ov.description !== null || ov.min_score !== null || ov.max_score !== null),
        }
      })
      .filter((i): i is NonNullable<typeof i> => i !== null)
      .sort((a, b) => a.position - b.position)

    return { id: section.id, title: section.title, type: section.type, position: section.position, is_active: section.is_active, kpi_template_items: items }
  })
}
