import { createHmac, randomUUID } from "node:crypto"

// Pure building blocks for telling Vault (the credentials system) about staff changes.
// No imports from the app, so it can be tested in isolation. See vault-sync.ts for the wiring.

export type VaultEventType =
  | "employee.created"
  | "employee.updated"
  | "employee.offboarded"
  | "employee.suspended"
  | "employee.restored"

export interface VaultEmployee {
  id: string
  firstName: string
  lastName: string
  email: string
  jobTitle: string | null
  department: string | null
  status: string | null
  isArchived: boolean
  startDate: string | null
}

export interface VaultEvent {
  id: string
  type: VaultEventType
  occurredAt: string
  employee: VaultEmployee
}

/** Only the fields below are ever sent: no ID numbers, banking, salary or personal details. */
export function buildEvent(type: VaultEventType, employee: VaultEmployee, now = new Date()): VaultEvent {
  return { id: randomUUID(), type, occurredAt: now.toISOString(), employee }
}

/** HMAC-SHA256 over `${timestamp}.${body}` (hex): the same scheme Vault verifies. */
export function signBody(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")
}

export interface DeliveryConfig {
  url: string
  secret: string
  timeoutMs?: number
}
export interface DeliveryResult {
  ok: boolean
  status?: number
  error?: string
}

/** One POST to Vault. 2xx = delivered. Never throws; the error text never includes the secret. */
export async function deliver(
  cfg: DeliveryConfig,
  event: VaultEvent,
  fetchImpl: typeof fetch = fetch,
  now = Date.now()
): Promise<DeliveryResult> {
  const body = JSON.stringify(event)
  const timestamp = String(now)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs ?? 8000)
  try {
    const res = await fetchImpl(cfg.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-wp-timestamp": timestamp,
        "x-wp-signature": signBody(cfg.secret, timestamp, body),
      },
      body,
      signal: controller.signal,
    })
    return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `Vault returned ${res.status}` }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.name : "network error" }
  } finally {
    clearTimeout(timer)
  }
}

interface Snapshot {
  status: string | null
  is_archived: boolean | null
}

const GONE_STATUSES = ["terminated"]
const isGone = (s: Snapshot) => s.is_archived === true || GONE_STATUSES.includes(s.status ?? "")
const isSuspended = (s: Snapshot) => !isGone(s) && s.status === "suspended"

/** Fields whose change Vault cares about (name, title, department, login email). */
export const VAULT_RELEVANT_FIELDS = ["first_name", "last_name", "job_title", "department_id", "email", "status", "is_archived"]

/**
 * Decide which event (if any) an HR edit should send, from the record before and after.
 * Removing or terminating wins over everything else; coming back is a separate event so Vault never re-opens access on its own.
 */
export function classifyChange(prev: Snapshot, next: Snapshot, changedFields: string[]): VaultEventType | null {
  if (!isGone(prev) && isGone(next)) return "employee.offboarded"
  if (!isGone(next) && !isSuspended(prev) && isSuspended(next)) return "employee.suspended"
  if ((isGone(prev) || isSuspended(prev)) && !isGone(next) && !isSuspended(next)) return "employee.restored"
  if (isGone(next)) return null // already removed: nothing more to say
  return changedFields.some((f) => VAULT_RELEVANT_FIELDS.includes(f)) ? "employee.updated" : null
}

/** How long to wait before retrying a failed delivery, by attempt number (minutes): 1, 5, 15, 60, then hourly. */
export function retryDelayMinutes(attempts: number): number {
  return [1, 5, 15, 60][attempts] ?? 60
}
