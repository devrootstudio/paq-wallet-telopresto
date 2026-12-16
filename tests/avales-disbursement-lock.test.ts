import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { createAirtableClient } from "@/lib/airtable"
import { checkGuarantorSubmit, checkStep3Disbursement, LOCK_BUDGET_MS } from "@/lib/avales/disbursement-lock"
import { createFakeAirtable } from "./avales-fake-airtable"

// Fictitious data only.
const AUTH = "c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4"

let fake: ReturnType<typeof createFakeAirtable>
let logs: string[]
const airtable = () => createAirtableClient({ token: "t", baseId: "appTEST0000000000", fetch: fake.fetch, rateLimitRetries: 0 })

beforeEach(() => {
  fake = createFakeAirtable()
  logs = []
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "))
    })
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const expectOnlyPrefixInLogs = () => {
  const all = logs.join("\n")
  expect(all).not.toContain(AUTH)
  expect(all).not.toContain("Solicitante Ficticio")
}

describe("Step 3 guarantor lock", () => {
  it("no guarantor request for the authorization: allowed", async () => {
    fake.seed("requests", { authorization: "otra", status: "pending_guarantors" })
    expect(await checkStep3Disbursement(AUTH, { airtable: airtable() })).toEqual({ allowed: true })
  })

  it("a guarantor request in any status blocks it", async () => {
    for (const status of ["pending_guarantors", "quorum", "releasing", "disbursed", "release_failed", "expired", "rejected", "not_approved", undefined]) {
      fake = createFakeAirtable()
      fake.seed("requests", { authorization: AUTH, status, "full-name": "Solicitante Ficticio" })
      expect(await checkStep3Disbursement(AUTH, { airtable: airtable() })).toEqual({ allowed: false, reason: "guarantor_request" })
    }
    expectOnlyPrefixInLogs()
    expect(logs.join("\n")).toContain(`${AUTH.slice(0, 6)}…`)
  })

  it("reads at most one record and only the authorization field of the requests table", async () => {
    await checkStep3Disbursement(AUTH, { airtable: airtable() })
    expect(fake.calls).toHaveLength(1)
    const url = new URL(fake.calls[0].url)
    expect(fake.calls[0].method).toBe("GET")
    expect(url.pathname.endsWith("/requests")).toBe(true)
    expect(url.searchParams.get("maxRecords")).toBe("1")
    expect(url.searchParams.getAll("fields[]")).toEqual(["authorization"])
    expect(url.searchParams.get("filterByFormula")).toBe(`{authorization} = '${AUTH}'`)
  })

  it("a malformed authorization (formula characters, spaces, a variant of a stored one) is never allowed and never queried", async () => {
    fake.seed("requests", { authorization: AUTH })
    for (const bad of ["x' OR TRUE() OR '", ` ${AUTH}`, `${AUTH} `, "a".repeat(65), 123 as never, null as never]) {
      expect(await checkStep3Disbursement(bad, { airtable: airtable() })).toEqual({ allowed: false, reason: "unverified" })
    }
    expect(fake.calls).toHaveLength(0)
  })

  it("a single 429 from the default client is retried within the budget", async () => {
    vi.stubEnv("AIRTABLE_TOKEN", "test-airtable-token")
    vi.stubEnv("AIRTABLE_BASE_ID", "appTEST0000000000")
    fake.failOn("GET", "requests", 429)
    vi.stubGlobal("fetch", fake.fetch)
    expect(await checkStep3Disbursement(AUTH)).toEqual({ allowed: true })
    expect(fake.calls).toHaveLength(2)
  })

  it("fail-closed: an Airtable error, a 429, storage not configured or no authorization never allow it", async () => {
    fake.failOn("GET", "requests", 503)
    expect(await checkStep3Disbursement(AUTH, { airtable: airtable() })).toEqual({ allowed: false, reason: "unverified" })
    fake.failOn("GET", "requests", 429)
    expect(await checkStep3Disbursement(AUTH, { airtable: airtable() })).toEqual({ allowed: false, reason: "unverified" })
    expect(await checkStep3Disbursement(AUTH, { airtable: null })).toEqual({ allowed: false, reason: "unverified" })
    expect(await checkStep3Disbursement("", { airtable: airtable() })).toEqual({ allowed: false, reason: "unverified" })
    vi.stubEnv("AIRTABLE_TOKEN", "")
    vi.stubEnv("AIRTABLE_BASE_ID", "")
    expect(await checkStep3Disbursement(AUTH)).toEqual({ allowed: false, reason: "unverified" })
    expectOnlyPrefixInLogs()
  })

  it("the default client is time-boxed: a hanging Airtable ends in about the budget, not allowed", async () => {
    vi.stubEnv("AIRTABLE_TOKEN", "test-airtable-token")
    vi.stubEnv("AIRTABLE_BASE_ID", "appTEST0000000000")
    // Never answers; like the real fetch, rejects when the signal aborts.
    vi.stubGlobal("fetch", ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) return reject(init.signal.reason)
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))
      })) as typeof fetch)
    const started = Date.now()
    expect(await checkStep3Disbursement(AUTH)).toEqual({ allowed: false, reason: "unverified" })
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(LOCK_BUDGET_MS - 100)
    expect(elapsed).toBeLessThan(LOCK_BUDGET_MS + 1500)
    expect(logs.join("\n")).toContain("TIMEOUT")
  }, 10_000)
})

describe("guarantor submit lock", () => {
  it("allowed without a disbursement; blocked by step desembolsado, disbursed-at or disbursement-code", async () => {
    expect(await checkGuarantorSubmit(AUTH, { airtable: airtable() })).toEqual({ allowed: true })
    fake.seed("applications", { authorization: AUTH, step: "otp-enviado" })
    expect(await checkGuarantorSubmit(AUTH, { airtable: airtable() })).toEqual({ allowed: true })
    for (const fields of [{ step: "desembolsado" }, { "disbursed-at": "2026-12-14T10:00:00.000Z" }, { "disbursement-code": "34" }]) {
      fake = createFakeAirtable()
      fake.seed("applications", { authorization: AUTH, ...fields })
      expect(await checkGuarantorSubmit(AUTH, { airtable: airtable() })).toEqual({ allowed: false, reason: "already_disbursed" })
    }
    expectOnlyPrefixInLogs()
  })

  it("an existing guarantor request is allowed (idempotent retry) without reading applications", async () => {
    fake.seed("requests", { authorization: AUTH })
    fake.seed("applications", { authorization: AUTH, step: "desembolsado" })
    expect(await checkGuarantorSubmit(AUTH, { airtable: airtable() })).toEqual({ allowed: true })
    expect(fake.calls.map((c) => new URL(c.url).pathname.split("/").pop())).toEqual(["requests"])
  })

  it("reads only the disbursement fields of applications", async () => {
    await checkGuarantorSubmit(AUTH, { airtable: airtable() })
    const url = new URL(fake.calls[1].url)
    expect(url.pathname.endsWith("/applications")).toBe(true)
    expect(url.searchParams.getAll("fields[]")).toEqual(["step", "disbursed-at", "disbursement-code"])
    expect(url.searchParams.get("filterByFormula")).toBe(`{authorization} = '${AUTH}'`)
  })

  it("fail-closed: Airtable error on either read, not configured or malformed authorization", async () => {
    fake.failOn("GET", "requests", 503)
    expect(await checkGuarantorSubmit(AUTH, { airtable: airtable() })).toEqual({ allowed: false, reason: "unverified" })
    fake.failOn("GET", "applications", 500)
    expect(await checkGuarantorSubmit(AUTH, { airtable: airtable() })).toEqual({ allowed: false, reason: "unverified" })
    expect(await checkGuarantorSubmit(AUTH, { airtable: null })).toEqual({ allowed: false, reason: "unverified" })
    expect(await checkGuarantorSubmit(` ${AUTH}`, { airtable: airtable() })).toEqual({ allowed: false, reason: "unverified" })
    vi.stubEnv("AIRTABLE_TOKEN", "")
    expect(await checkGuarantorSubmit(AUTH)).toEqual({ allowed: false, reason: "unverified" })
    expectOnlyPrefixInLogs()
  })
})
