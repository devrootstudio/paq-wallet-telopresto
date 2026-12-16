import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { cookieJar } from "./setup"
import { createFakeAirtable } from "./avales-fake-airtable"
import { withFakeRenapApi, type RenapCall } from "./avales-fake-renap"
import { generateToken, hashToken } from "@/lib/avales/tokens"
import { DECLARATION_TEXT } from "@/lib/avales/declaration"
import type { GuarantorRequestInput } from "@/lib/avales/types"
import { checkStep3Disbursement } from "@/lib/avales/disbursement-lock"
import * as avalesActions from "@/app/avales-actions"
import { answerGuarantor, getGuarantorView, submitGuarantorRequest } from "@/app/avales-actions"

const PII = [
  "55559999",
  "1000000000001",
  "55550001",
  "55550002",
  "55550003",
  "0000000000001",
  "0000000000002",
  "0000000000003",
  "Solicitante De Prueba",
  "Aval Uno",
  "test-airtable-token",
]

function input(authorization = "TEST-AVALES-actions-0001"): GuarantorRequestInput {
  return {
    authorization,
    applicant: {
      phone: "55559999",
      identification: "1000000000001",
      fullName: "Solicitante De Prueba",
      email: "solicitante@example.com",
      company: "Empresa Ficticia",
      age: "30",
      maritalStatus: "Soltero",
      address: "Ciudad",
    },
    cupoId: "CUPO-1",
    approvedAmount: 3500,
    requestedAmount: 1000,
    commission: 75,
    commissionPct: 7.5,
    audit: { fingerprint: "fp", screenResolution: "390x844", idiomaBrowser: "es-GT", ipInfo: null, otpHash: "abc" },
    guarantors: [
      { fullName: "Aval Uno", phone: "55550001", identification: "0000000000001", relationship: "hermano/a" },
      { fullName: "Aval Dos", phone: "55550002", identification: "0000000000002", relationship: "amigo/a" },
      { fullName: "Aval Tres", phone: "55550003", identification: "0000000000003", relationship: "otro" },
    ],
  }
}

let fake: ReturnType<typeof createFakeAirtable>
let logs: string[]

beforeEach(() => {
  cookieJar.clear()
  fake = createFakeAirtable()
  vi.stubGlobal("fetch", fake.fetch)
  vi.stubEnv("AIRTABLE_TOKEN", "test-airtable-token")
  vi.stubEnv("AIRTABLE_BASE_ID", "appTEST0000000000")
  logs = []
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "))
    })
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function expectNoPiiInLogs(extra: string[] = []) {
  const all = logs.join("\n")
  for (const value of [...PII, ...extra]) expect(all).not.toContain(value)
}

describe("the route lives in the URL, not on the server", () => {
  it("there is no server action that answers the route", () => {
    expect(Object.keys(avalesActions).sort()).toEqual(["answerGuarantor", "getGuarantorView", "submitGuarantorRequest"])
  })
})

describe("submitGuarantorRequest", () => {
  it("stores the request and is safe to resubmit", async () => {
    const first = await submitGuarantorRequest(input())
    const requestId = fake.rows("requests")[0].id
    expect(fake.rows("requests")[0].fields.test).toBeUndefined() // not in simulation → real request
    expect(first).toEqual({ ok: true, requestId, expiresAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), requestedAmount: 1000, reused: false, open: true })
    const second = await submitGuarantorRequest(input())
    expect(second).toEqual({ ...first, reused: true })
    expect(fake.rows("requests")).toHaveLength(1)
    expect(fake.rows("guarantors")).toHaveLength(3)
    expectNoPiiInLogs()
  })

  it("rejects a request without a valid security token", async () => {
    cookieJar.set("app-security-token", "forged.signature")
    expect(await submitGuarantorRequest(input())).toEqual({ ok: false, code: "unauthorized" })
    expect(fake.calls).toHaveLength(0)
  })

  it("double click on the same instance shares one call", async () => {
    const [a, b] = await Promise.all([submitGuarantorRequest(input()), submitGuarantorRequest(input())])
    expect(a.ok && b.ok && a.requestId === b.requestId).toBe(true)
    expect(fake.rows("requests")).toHaveLength(1)
    expect(fake.rows("guarantors")).toHaveLength(3)
    expect(fake.calls.filter((c) => c.method !== "GET")).toHaveLength(3) // request upsert + guarantor upsert + guarantor init, once
  })

  it("returns field errors in Spanish and writes nothing", async () => {
    const bad = input()
    bad.guarantors[1].phone = bad.guarantors[0].phone
    const res = await submitGuarantorRequest(bad)
    expect(res).toEqual({
      ok: false,
      code: "validation",
      fieldErrors: {
        "guarantors.0.phone": "Este teléfono ya está en otro aval",
        "guarantors.1.phone": "Este teléfono ya está en otro aval",
      },
    })
    expect(fake.calls).toHaveLength(0)
  })

  it("an authorization Step 3 already disbursed is refused: already_disbursed, nothing created", async () => {
    for (const fields of [{ step: "desembolsado" }, { step: "error", "disbursed-at": "2026-12-14T10:00:00.000Z" }, { step: "error", "disbursement-code": "0" }]) {
      fake = createFakeAirtable()
      vi.stubGlobal("fetch", fake.fetch)
      fake.seed("applications", { authorization: input().authorization, ...fields })
      expect(await submitGuarantorRequest(input())).toEqual({ ok: false, code: "already_disbursed" })
      expect(fake.rows("requests")).toHaveLength(0)
      expect(fake.rows("guarantors")).toHaveLength(0)
    }
    expect(logs.join("\n")).toContain("already disbursed by Step 3")
    expectNoPiiInLogs([input().authorization])
  })

  it("not disbursed (no applications record, or one that never disbursed): created as before", async () => {
    fake.seed("applications", { authorization: input().authorization, step: "cupo-validado" })
    fake.seed("applications", { authorization: "otra-autorizacion", step: "desembolsado" })
    expect(await submitGuarantorRequest(input())).toMatchObject({ ok: true, reused: false })
    expect(await submitGuarantorRequest(input("TEST-AVALES-actions-0002"))).toMatchObject({ ok: true, reused: false })
    expect(fake.rows("requests")).toHaveLength(2)
  })

  it("a retry over an existing request keeps answering it, even after the job recorded the release", async () => {
    const first = await submitGuarantorRequest(input())
    fake.seed("applications", { authorization: input().authorization, step: "desembolsado", "disbursement-code": "0" })
    expect(await submitGuarantorRequest(input())).toEqual({ ...first, reused: true })
  })

  it("the disbursement cannot be checked (Airtable down): verify_unavailable, nothing created, no PII nor body logged", async () => {
    fake.failNext(503, JSON.stringify({ error: { type: "SERVER_ERROR", message: "echo 0000000000001 55550001 Aval Uno" } }))
    expect(await submitGuarantorRequest(input())).toEqual({ ok: false, code: "verify_unavailable" })
    fake.failOn("GET", "applications", 500)
    expect(await submitGuarantorRequest(input())).toEqual({ ok: false, code: "verify_unavailable" })
    expect(fake.rows("requests")).toHaveLength(0)
    expect(logs.join("\n")).toContain("submit lock")
    expect(logs.join("\n")).not.toContain("echo")
    expectNoPiiInLogs([input().authorization])
  })

  it("always accepts a valid request (no route switch) and, once stored, Step 3 never disburses it", async () => {
    expect(await checkStep3Disbursement(input().authorization)).toEqual({ allowed: true })
    expect(await submitGuarantorRequest(input())).toMatchObject({ ok: true, reused: false })
    expect(await checkStep3Disbursement(input().authorization)).toEqual({ allowed: false, reason: "guarantor_request" })
    expectNoPiiInLogs()
  })

  it("is unavailable without storage configuration", async () => {
    vi.stubEnv("AIRTABLE_TOKEN", "")
    expect(await submitGuarantorRequest(input())).toEqual({ ok: false, code: "unavailable" })
    expect(fake.calls).toHaveLength(0)
  })

  it("on a storage error answers unavailable and logs no PII nor response body", async () => {
    // The submit lock reads twice (requests, applications); the store's first call fails.
    const base = fake.fetch
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (fake.calls.length === 2) fake.failNext(500, JSON.stringify({ error: { type: "SERVER_ERROR", message: "echo 0000000000001 55550001 Aval Uno" } }))
      return base(url, init)
    }) as typeof fetch)
    expect(await submitGuarantorRequest(input())).toEqual({ ok: false, code: "unavailable" })
    expect(logs.join("\n")).toContain("[avales] submit failed: 500 SERVER_ERROR")
    expectNoPiiInLogs()
  })

  it("a partial failure answers unavailable and the retry completes it", async () => {
    fake.failOn("PATCH", "guarantors", 503)
    expect(await submitGuarantorRequest(input())).toEqual({ ok: false, code: "unavailable" })
    const retry = await submitGuarantorRequest(input())
    expect(retry).toMatchObject({ ok: true, reused: true, open: true })
    expect(fake.rows("guarantors").filter((g) => g.fields.status === "pending")).toHaveLength(3)
  })
})

describe("getGuarantorView", () => {
  it("answers invalid for a malformed token without storage, even when it is not configured", async () => {
    vi.stubEnv("AIRTABLE_TOKEN", "")
    vi.stubEnv("AIRTABLE_BASE_ID", "")
    for (const token of ["not-a-token", "", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`]) {
      expect(await getGuarantorView(token)).toEqual({ screen: "invalid" })
    }
    expect(fake.calls).toHaveLength(0)
    expect(logs).toEqual([])
  })

  it("resolves a token and never logs it", async () => {
    await submitGuarantorRequest(input())
    const token = generateToken()
    const g = fake.rows("guarantors")[0]
    g.fields["token-hash"] = hashToken(token)
    expect(await getGuarantorView(token)).toMatchObject({ screen: "form", applicantName: "Solicitante De Prueba", applicantFirstName: "Solicitante", amount: 1000 })
    expect(await getGuarantorView(generateToken())).toEqual({ screen: "invalid" })
    expectNoPiiInLogs([token])
  })

  it("throws a generic error when storage fails, without the token", async () => {
    const token = generateToken()
    fake.failNext(503, "upstream said 55550001")
    await expect(getGuarantorView(token)).rejects.toThrow(/^Guarantor view unavailable$/)
    expectNoPiiInLogs([token])
  })
})

describe("answerGuarantor", () => {
  async function linkForFirstGuarantor() {
    await submitGuarantorRequest(input())
    const token = generateToken()
    fake.rows("guarantors")[0].fields["token-hash"] = hashToken(token)
    return token
  }
  const confirm = { fullName: "Aval Uno", identification: "0000000000001", phone: "55550001", acceptedText: DECLARATION_TEXT }

  it("with RENAP_TOKEN, accepts through the RENAP API (DPI + exact name) and logs no PII nor token", async () => {
    vi.stubEnv("ENABLE_TEST_BYPASS", "true")
    vi.stubEnv("RENAP_TOKEN", "renap-test-token")
    const calls: RenapCall[] = []
    vi.stubGlobal("fetch", withFakeRenapApi(fake.fetch, { "0000000000001": "Aval Uno" }, calls))
    const token = await linkForFirstGuarantor()
    expect(await answerGuarantor(token, "accept", confirm)).toEqual({ ok: true, status: "authorized" })
    expect(calls).toEqual([
      { url: "https://api-info.gts-guatemala.com/api/infos/search?q=0000000000001&limit=10&page=1", authorization: "Bearer renap-test-token" },
    ])
    expect(fake.rows("guarantors")[0].fields).toMatchObject({ status: "authorized", "renap-result": "MATCH_UNICO" })
    expect(fake.rows("requests")[0].fields.test).toBe(true) // created in simulation → test data
    expect(await answerGuarantor(token, "reject", { fullName: "", identification: "", phone: "" })).toEqual({ ok: false, code: "closed" })
    expectNoPiiInLogs([token, "renap-test-token"])
  })

  it("the same DPI with another name is an identity mismatch", async () => {
    vi.stubEnv("ENABLE_TEST_BYPASS", "true")
    vi.stubEnv("RENAP_TOKEN", "renap-test-token")
    vi.stubGlobal("fetch", withFakeRenapApi(fake.fetch, { "0000000000001": "Persona Distinta Ficticia" }))
    const token = await linkForFirstGuarantor()
    expect(await answerGuarantor(token, "accept", confirm)).toEqual({ ok: true, status: "identity_mismatch" })
    expect(fake.rows("guarantors")[0].fields["renap-result"]).toBe("NOMBRE_NO_COINCIDE")
  })

  it("no simulation: with the bypass but without RENAP_TOKEN, accept is unavailable", async () => {
    vi.stubEnv("ENABLE_TEST_BYPASS", "true")
    vi.stubEnv("RENAP_TOKEN", "")
    const token = await linkForFirstGuarantor()
    expect(await answerGuarantor(token, "accept", confirm)).toEqual({ ok: false, code: "unavailable" })
    expect(fake.rows("guarantors")[0].fields.status).toBe("pending")
  })

  it("answers invalid for a malformed token without storage", async () => {
    vi.stubEnv("AIRTABLE_TOKEN", "")
    expect(await answerGuarantor("nope", "reject", { fullName: "", identification: "", phone: "" })).toEqual({ ok: false, code: "invalid" })
    expect(fake.calls).toHaveLength(0)
  })
})
