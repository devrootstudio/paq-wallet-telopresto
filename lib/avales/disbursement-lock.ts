import { AirtableError, airtableFromEnv, formulaString, type AirtableClient } from "@/lib/airtable"
import { APPLICATIONS_TABLE } from "@/lib/applications"
import { createAvalesRepo } from "./repo"

/**
 * The two products never pay the same authorization twice (contract §1, §7). The route
 * (`/adelanto` or `/telopresto`) grants nothing; the locks look at what the authorization did:
 * - Step 3 lock: an authorization that has a guarantor request (any status) is only ever disbursed
 *   by the guarantors job, never by Step 3.
 * - Guarantor submit lock: an authorization already disbursed (by Step 3) never gets a guarantor
 *   request, so the job can never release it again.
 * Both are fail-closed: when the check cannot be made (storage not configured, timeout, any error),
 * nothing is disbursed or created. Server-side only.
 *
 * Logs carry only a short authorization prefix and the Airtable status/type, never personal data.
 *
 * Limits (Airtable has no conditional writes): a check and the write it guards are not atomic, so a
 * Step 3 and a guarantor submit of the same authorization at the very same moment could both pass;
 * the disbursed mark comes from the applications record, so a Step 3 disbursement whose
 * applications write failed is not seen; and the locks only know the authorization, so they do not
 * stop an applicant who starts over with a new one (the product is the applicant's choice; Paq's
 * valida_cupo decides the amount in both).
 */

/** Total time one check may take (its Airtable calls together, at most one 429 retry). */
export const LOCK_BUDGET_MS = 5000

/** Authorizations as Step 0 generates them and applications accepts them. */
const AUTHORIZATION_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export type DisbursementCheck =
  | { allowed: true }
  /** `guarantor_request`: the authorization has a guarantor request. `unverified`: the check failed. */
  | { allowed: false; reason: "guarantor_request" | "unverified" }

export type GuarantorSubmitCheck =
  | { allowed: true }
  /** `already_disbursed`: Step 3 already disbursed this authorization. `unverified`: the check failed. */
  | { allowed: false; reason: "already_disbursed" | "unverified" }

export interface DisbursementCheckOptions {
  /** Defaults to a time-boxed client from AIRTABLE_TOKEN / AIRTABLE_BASE_ID. */
  airtable?: AirtableClient | null
}

function describe(error: unknown): string {
  if (error instanceof AirtableError) return `${error.status} ${error.type}`
  return error instanceof Error ? error.name : "unknown"
}

const refOf = (authorization: unknown) => `${String(authorization ?? "").slice(0, 6)}…`

const wellFormed = (authorization: unknown): authorization is string =>
  typeof authorization === "string" && AUTHORIZATION_PATTERN.test(authorization)

/** One 429 retry (Airtable waits ~1 s) fits in the budget; the overall signal still caps the check. */
function clientFor(opts: DisbursementCheckOptions): AirtableClient | null {
  if (opts.airtable !== undefined) return opts.airtable
  return airtableFromEnv({ timeoutMs: LOCK_BUDGET_MS, rateLimitRetries: 1, signal: AbortSignal.timeout(LOCK_BUDGET_MS) })
}

/** Whether Step 3 may disburse this authorization. Never throws. */
export async function checkStep3Disbursement(authorization: string, opts: DisbursementCheckOptions = {}): Promise<DisbursementCheck> {
  const ref = refOf(authorization)
  // Same shape every stored authorization has: a variant (spaces, other characters) never slips past
  // the lookup of an existing guarantor request.
  if (!wellFormed(authorization)) {
    console.error(`[avales] step 3 lock: missing or malformed authorization; not disbursing`)
    return { allowed: false, reason: "unverified" }
  }
  const airtable = clientFor(opts)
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

interface DisbursedFields {
  [key: string]: unknown
  step?: string
  "disbursed-at"?: string
  "disbursement-code"?: string
}

/**
 * Whether a guarantor request may be created for this authorization. Never throws.
 * - It already has a guarantor request: allowed (the submit is idempotent and returns it as is,
 *   even after the job released it).
 * - Otherwise, any applications record of the authorization with a disbursement (step
 *   `desembolsado`, or `disbursed-at` / `disbursement-code`, which an error never overwrites)
 *   blocks it.
 */
export async function checkGuarantorSubmit(authorization: string, opts: DisbursementCheckOptions = {}): Promise<GuarantorSubmitCheck> {
  const ref = refOf(authorization)
  if (!wellFormed(authorization)) {
    console.error(`[avales] submit lock: missing or malformed authorization; not creating`)
    return { allowed: false, reason: "unverified" }
  }
  const airtable = clientFor(opts)
  if (!airtable) {
    console.error(`[avales] submit lock ${ref}: storage not configured; not creating`)
    return { allowed: false, reason: "unverified" }
  }
  try {
    if (await createAvalesRepo({ airtable }).hasRequest(authorization)) return { allowed: true }
    const records = await airtable.list<DisbursedFields>(APPLICATIONS_TABLE, {
      filterByFormula: `{authorization} = ${formulaString(authorization)}`,
      fields: ["step", "disbursed-at", "disbursement-code"],
    })
    const disbursed = records.some(
      (r) => r.fields.step === "desembolsado" || Boolean(r.fields["disbursed-at"]) || Boolean(r.fields["disbursement-code"]),
    )
    if (disbursed) {
      console.warn(`[avales] submit lock ${ref}: already disbursed by Step 3; not creating`)
      return { allowed: false, reason: "already_disbursed" }
    }
    return { allowed: true }
  } catch (error) {
    console.error(`[avales] submit lock ${ref}: check failed (${describe(error)}); not creating`)
    return { allowed: false, reason: "unverified" }
  }
}
