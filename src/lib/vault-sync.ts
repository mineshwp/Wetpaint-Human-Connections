import { after } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import {
  buildEvent,
  classifyChange,
  deliver,
  retryDelayMinutes,
  type DeliveryConfig,
  type VaultEvent,
  type VaultEventType,
} from "@/lib/vault-sync-core"

// Tells Vault when HR adds, changes or removes a staff member, so Vault can create or
// remove their access and warn people to change shared passwords.
//
// Safe by design:
//  - does nothing unless VAULT_WEBHOOK_URL and VAULT_WEBHOOK_SECRET are set
//  - never throws and never delays the HR action (delivery runs after the response)
//  - every event is queued in vault_sync_outbox first and retried until Vault accepts it,
//    so a removal cannot be lost because Vault was briefly down

const MAX_ATTEMPTS = 25

function config(): DeliveryConfig | null {
  const url = process.env.VAULT_WEBHOOK_URL
  const secret = process.env.VAULT_WEBHOOK_SECRET
  return url && secret ? { url, secret } : null
}

type Admin = ReturnType<typeof createAdminClient>

async function loadEmployee(admin: Admin, employeeId: string) {
  const { data: e } = await admin
    .from("employees")
    .select("id, first_name, last_name, email, job_title, status, is_archived, start_date, department_id")
    .eq("id", employeeId)
    .maybeSingle()
  if (!e) return null
  let department: string | null = null
  if (e.department_id) {
    const { data: d } = await admin.from("departments").select("name").eq("id", e.department_id).maybeSingle()
    department = d?.name ?? null
  }
  return {
    id: e.id as string,
    firstName: (e.first_name as string) ?? "",
    lastName: (e.last_name as string) ?? "",
    email: ((e.email as string) ?? "").toLowerCase(),
    jobTitle: (e.job_title as string | null) ?? null,
    department,
    status: (e.status as string | null) ?? null,
    isArchived: Boolean(e.is_archived),
    startDate: (e.start_date as string | null) ?? null,
  }
}

async function attempt(admin: Admin, cfg: DeliveryConfig, row: { id: string; payload: VaultEvent; attempts: number }) {
  const result = await deliver(cfg, row.payload)
  if (result.ok) {
    await admin.from("vault_sync_outbox").update({ delivered_at: new Date().toISOString(), last_error: null }).eq("id", row.id)
    return true
  }
  const attempts = row.attempts + 1
  const next = new Date(Date.now() + retryDelayMinutes(attempts) * 60_000).toISOString()
  await admin.from("vault_sync_outbox").update({ attempts, last_error: result.error ?? "failed", next_attempt_at: next }).eq("id", row.id)
  if (attempts >= MAX_ATTEMPTS) console.error("[vault-sync] giving up on event", row.payload.id, row.payload.type)
  return false
}

/** Deliver anything still waiting (and due), oldest first. Called after each new event and by the daily keep-alive cron. */
export async function flushVaultOutbox(limit = 20): Promise<{ delivered: number; pending: number }> {
  const cfg = config()
  if (!cfg) return { delivered: 0, pending: 0 }
  const admin = createAdminClient()
  const { data, error } = await admin
    .from("vault_sync_outbox")
    .select("id, payload, attempts")
    .is("delivered_at", null)
    .lt("attempts", MAX_ATTEMPTS)
    .lte("next_attempt_at", new Date().toISOString())
    .order("created_at")
    .limit(limit)
  if (error || !data) return { delivered: 0, pending: 0 }
  let delivered = 0
  for (const row of data) {
    if (await attempt(admin, cfg, row as { id: string; payload: VaultEvent; attempts: number })) delivered++
  }
  return { delivered, pending: data.length - delivered }
}

/** Queue an event for an employee and send it once the HR response has gone out. */
export async function emitVaultEvent(type: VaultEventType, employeeId: string): Promise<void> {
  try {
    const cfg = config()
    if (!cfg) return
    const admin = createAdminClient()
    const employee = await loadEmployee(admin, employeeId)
    if (!employee || !employee.email) return
    const event = buildEvent(type, employee)
    const { error } = await admin.from("vault_sync_outbox").insert({ event_id: event.id, payload: event })
    if (error) {
      // Queue table missing (migration not applied yet): still try to send once, directly.
      console.error("[vault-sync] outbox unavailable, sending directly:", error.code)
      const send = async () => { await deliver(cfg, event) }
      try { after(send) } catch { await send() }
      return
    }
    const run = async () => { await flushVaultOutbox() }
    try { after(run) } catch { await run() }
  } catch (e) {
    console.error("[vault-sync] could not emit", type, e instanceof Error ? e.message : e)
  }
}

export interface EmployeeSnapshot {
  status: string | null
  is_archived: boolean | null
}

/** Read the current status before an HR edit, so the edit can be classified afterwards. */
export async function snapshotEmployee(employeeId: string): Promise<EmployeeSnapshot | null> {
  if (!config()) return null
  try {
    const { data } = await createAdminClient().from("employees").select("status, is_archived").eq("id", employeeId).maybeSingle()
    return (data as EmployeeSnapshot | null) ?? null
  } catch {
    return null
  }
}

/** After an HR edit: work out what changed for Vault and queue the right event. */
export async function emitForEdit(employeeId: string, before: EmployeeSnapshot | null, updates: Record<string, unknown>): Promise<void> {
  if (!before) return
  const after_: EmployeeSnapshot = {
    status: "status" in updates ? (updates.status as string | null) : before.status,
    is_archived: "is_archived" in updates ? Boolean(updates.is_archived) : before.is_archived,
  }
  const type = classifyChange(before, after_, Object.keys(updates))
  if (type) await emitVaultEvent(type, employeeId)
}
