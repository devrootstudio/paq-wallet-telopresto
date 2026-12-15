import { AirtableError, airtableFromEnv, type AirtableClient } from "@/lib/airtable"
import { createAvalesRepo } from "./repo"

/**
 * Step 3 lock (contract §1, §7). The route (`/adelanto` or `/telopresto`) grants nothing: an
 * authorization that has a guarantor request (any status) is only ever disbursed by the guarantors
 * job, never by Step 3. Fail-closed: when the check cannot be made (storage not configured, timeout,
 * any error), Step 3 does not disburse either. Server-side only.
 *
 * Logs carry only a short authorization prefix and the Airtable status/type, never personal data.
 *
 * Limits (Airtable has no conditional writes): the check and the disbursement are not atomic, so a
 * Step 3 and a guarantor submit of the same authorization at the very same moment could both pass;
 * and the lock only knows the authorization, so it stops Step 3 for a request that went through
 * guarantors, not an applicant who starts over with a new authorization (the product is the
 * applicant's choice; Paq's valida_cupo decides the amount in both).
 */

/** Total time the check may take (one Airtable list call, no 429 retry). */
export const LOCK_BUDGET_MS = 5000

/** Authorizations as Step 0 generates them and applications accepts them. */
const AUTHORIZATION_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export type DisbursementCheck =
  | { allowed: true }
  /** `guarantor_request`: the authorization has a guarantor request. `unverified`: the check failed. */
  | { allowed: false; reason: "guarantor_request" | "unverified" }

export interface DisbursementCheckOptions {
  /** Defaults to a time-boxed client from AIRTABLE_TOKEN / AIRTABLE_BASE_ID. */
  airtable?: AirtableClient | null
}

function describe(error: unknown): string {
  if (error instanceof AirtableError) return `${error.status} ${error.type}`
  return error instanceof Error ? error.name : "unknown"
}

/** Whether Step 3 may disburse this authorization. Never throws. */
export async function checkStep3Disbursement(authorization: string, opts: DisbursementCheckOptions = {}): Promise<DisbursementCheck> {
  const ref = `${String(authorization ?? "").slice(0, 6)}…`
  // Same shape every stored authorization has: a variant (spaces, other characters) never slips past
  // the lookup of an existing guarantor request.
  if (typeof authorization !== "string" || !AUTHORIZATION_PATTERN.test(authorization)) {
    console.error(`[avales] step 3 lock: missing or malformed authorization; not disbursing`)
    return { allowed: false, reason: "unverified" }
  }
  // One 429 retry (Airtable waits ~1 s) fits in the budget; the overall signal still caps the call.
  const airtable =
    opts.airtable !== undefined
      ? opts.airtable
      : airtableFromEnv({ timeoutMs: LOCK_BUDGET_MS, rateLimitRetries: 1, signal: AbortSignal.timeout(LOCK_BUDGET_MS) })
  if (!airtable) {
    console.error(`[avales] step 3 lock ${ref}: storage not configured; not disbursing`)
    return { allowed: false, reason: "unverified" }
  }
  try {
    if (await createAvalesRepo({ airtable }).hasRequest(authorization)) {
      console.warn(`[avales] step 3 lock ${ref}: has a guarantor request; not disbursing`)
      return { allowed: false, reason: "guarantor_request" }
    }
    return { allowed: true }
  } catch (error) {
    console.error(`[avales] step 3 lock ${ref}: check failed (${describe(error)}); not disbursing`)
    return { allowed: false, reason: "unverified" }
  }
}
