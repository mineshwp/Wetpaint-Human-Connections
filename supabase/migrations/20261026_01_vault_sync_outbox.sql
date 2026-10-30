-- Queue of staff events waiting to be delivered to Vault (the credentials system).
-- Written and read only with the service role. Holds names/titles/department and status, nothing sensitive.
create table if not exists public.vault_sync_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique,
  payload jsonb not null,
  attempts integer not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  delivered_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists vault_sync_outbox_pending on public.vault_sync_outbox (created_at) where delivered_at is null;

alter table public.vault_sync_outbox enable row level security;
revoke all on public.vault_sync_outbox from anon, authenticated;
-- No policies: nothing but the service role can touch it.
