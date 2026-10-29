-- Index the foreign keys the app filters and joins on (Supabase performance
-- advisor: unindexed_foreign_keys). Idempotent and additive; no data changes.
-- RLS policy rewrites (auth_rls_initplan / multiple_permissive_policies) are
-- deliberately not here: they need the live policy definitions reviewed first.

create index if not exists kpi_reviews_employee_id_idx            on public.kpi_reviews (employee_id);
create index if not exists kpi_scores_item_id_idx                 on public.kpi_scores (item_id);
create index if not exists kpi_scores_scorer_id_idx               on public.kpi_scores (scorer_id);
create index if not exists kpi_review_invitees_invitee_id_idx     on public.kpi_review_invitees (invitee_id);
create index if not exists kpi_review_invitee_sections_section_idx on public.kpi_review_invitee_sections (section_id);
create index if not exists kpi_review_item_overrides_item_id_idx  on public.kpi_review_item_overrides (item_id);
create index if not exists kpi_template_items_section_id_idx      on public.kpi_template_items (section_id);
create index if not exists kpi_final_comments_author_id_idx       on public.kpi_final_comments (author_id);
create index if not exists employees_department_id_idx            on public.employees (department_id);
create index if not exists employees_manager_id_idx               on public.employees (manager_id);
create index if not exists app_users_employee_id_idx              on public.app_users (employee_id);
create index if not exists documents_employee_id_idx              on public.documents (employee_id);
create index if not exists employee_training_employee_id_idx      on public.employee_training (employee_id);
create index if not exists hr_notes_employee_id_idx               on public.hr_notes (employee_id);
create index if not exists activity_log_target_employee_id_idx    on public.activity_log (target_employee_id);
