import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { cookieJar } from "./setup"

// SOAP and PDFMonkey are external; the applications record runs for real against a fake Airtable.
vi.mock("@/lib/soap-client", () => ({
  queryClient: vi.fn(),
  sendTokenTyc: vi.fn(),
  validateTokenTyc: vi.fn(),
  validateCupo: vi.fn(),
  executeDisbursement: vi.fn(),
  registerClient: vi.fn(),
  editClient: vi.fn(),
}))
vi.mock("@/lib/pagare", () => ({ generarPagare: vi.fn(async () => "https://pdf.example/pagare.pdf") }))
// Make used axios: any call would show up here.
vi.mock("axios", () => ({ default: { post: vi.fn(async () => ({})), isAxiosError: () => false } }))

import axios from "axios"
import * as soap from "@/lib/soap-client"
import { clearMemoryReleaseStore } from "@/lib/release"
import { APPLICATIONS_TABLE } from "@/lib/applications"
import { createFakeAirtable } from "./avales-fake-airtable"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>

// Fictitious data only.
const AUTH = "f0e1d2c3b4a5f0e1d2c3b4a5f0e1d2c3b4a5f0e1d2c3b4a5"
const step1 = {
  identification: "3000000000202",
  fullName: "Cliente Ficticio Dos",
  phone: "55550202",
  email: "dos@example.com",
  nit: "7654321",
  startDate: "01-01-2024",
  salary: "4,000",
  paymentFrequency: "quincenal",
  empresa: "Empresa de la Lista",
  autorizacion: AUTH,
  nextAction: "continue" as const,
}

let fake: ReturnType<typeof createFakeAirtable>

beforeEach(() => {
  cookieJar.clear()
  clearMemoryReleaseStore()
  fake = createFakeAirtable()
  vi.stubGlobal("fetch", fake.fetch)
  vi.stubEnv("AIRTABLE_TOKEN", "test-airtable-token")
  vi.stubEnv("AIRTABLE_BASE_ID", "appTEST0000000000")
  vi.spyOn(console, "log").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const record = () => fake.rows(APPLICATIONS_TABLE)

describe("server actions write one applications record per authorization", () => {
  it("retrying Step 1 with the same authorization updates the same record (attempts 2), never calls Make", async () => {
    const { submitStep1Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    expect(await submitStep1Form(step1)).toEqual({ success: true })
    expect(await submitStep1Form(step1)).toEqual({ success: true })
    expect(record()).toHaveLength(1)
    expect(record()[0].fields).toMatchObject({ authorization: AUTH, attempts: 2, step: "otp-enviado", frequency: "Q", "start-date": "2024-01-01" })
    expect(axios.post).not.toHaveBeenCalled()
    expect(fake.calls.every((c) => c.url.startsWith("https://api.airtable.com/"))).toBe(true)
  })

  it("the record advances through the steps: Step 1 → OTP → cupo → disbursed", async () => {
    const { submitStep1Form, submitStep2Form, submitStep3Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 0, cupoAutorizado: 3500, idSolicitud: "SOL-9", porcComision: 7.5 })
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0, message: "ok" })

    await submitStep1Form(step1)
    expect(record()[0].fields.step).toBe("otp-enviado")
    await submitStep2Form({ phone: step1.phone, token: "ABC123", autorizacion: AUTH })
    expect(record()[0].fields).toMatchObject({ step: "cupo-validado", "approved-amount": 3500, "cupo-id": "SOL-9" })
    expect(record()[0].fields["otp-validated-at"]).toBeTruthy()
    const r = await submitStep3Form({ phone: step1.phone, idSolicitud: "SOL-9", monto: 1000, comision: 84, autorizacion: AUTH })
    expect(r.success).toBe(true)
    expect(record()).toHaveLength(1)
    expect(record()[0].fields).toMatchObject({ step: "desembolsado", "requested-amount": 1000, commission: 84, "disbursement-code": "0" })
  })

  it("a failure records step error with the step and the code", async () => {
    const { submitStep1Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 5, message: "Número sin servicio" })
    const r = await submitStep1Form(step1)
    expect(r).toMatchObject({ success: false, errorType: "token" })
    expect(record()[0].fields).toMatchObject({ step: "error", "last-error-step": "otp", "last-error": "Número sin servicio (código 5)" })
  })

  it("code 24 (terms already accepted): cupo-validado from Step 1, without otp-validated-at", async () => {
    const { submitStep1Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 24 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 0, cupoAutorizado: 2800, idSolicitud: "SOL-24" })
    expect((await submitStep1Form(step1)).skipStep2).toBe(true)
    expect(record()[0].fields).toMatchObject({ step: "cupo-validado", "approved-amount": 2800, "cupo-id": "SOL-24" })
    expect(record()[0].fields["otp-validated-at"]).toBeUndefined()
  })

  it("Step 2 errors: a wrong OTP is error/otp; a cupo rejection is error/cupo with otp-validated-at", async () => {
    const { submitStep1Form, submitStep2Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    await submitStep1Form(step1)
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 26, message: "Token incorrecto" })
    expect((await submitStep2Form({ phone: step1.phone, token: "ZZZ999", autorizacion: AUTH })).success).toBe(false)
    expect(record()[0].fields).toMatchObject({ step: "error", "last-error-step": "otp", "last-error": "Token incorrecto (código 26)" })

    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 7, message: "Sin cupo disponible" })
    expect((await submitStep2Form({ phone: step1.phone, token: "ABC123", autorizacion: AUTH })).success).toBe(false)
    expect(record()[0].fields).toMatchObject({ step: "error", "last-error-step": "cupo", "last-error": "Sin cupo disponible (código 7)" })
    expect(record()[0].fields["otp-validated-at"]).toBeTruthy()
    expect(record()).toHaveLength(1)
  })

  it("Step 3 failure: error/desembolso with the code, without touching the disbursement fields", async () => {
    const { submitStep3Form } = await import("@/app/actions")
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 12, message: "Rechazado por el banco" })
    const r = await submitStep3Form({ phone: step1.phone, idSolicitud: "SOL-9", monto: 1000, comision: 84, autorizacion: AUTH })
    expect(r).toMatchObject({ success: false, errorType: "disbursement" })
    expect(record()[0].fields).toMatchObject({ step: "error", "last-error-step": "desembolso", "last-error": "Rechazado por el banco (código 12)" })
    expect(record()[0].fields["disbursement-code"]).toBeUndefined()
  })

  it("if the Step 1 write fails (even after its retry), the next event of the request carries the Step 1 data", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { submitStep1Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    // Airtable rejects every Step 1 call (attempts read and both write attempts), then recovers.
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      const body = String(init?.body ?? "")
      if ((init?.method ?? "GET") === "GET" || body.includes('"step":"paso1"')) {
        return new Response(JSON.stringify({ error: { type: "SERVER_ERROR" } }), { status: 503 })
      }
      return fake.fetch(url, init)
    }) as typeof fetch)
    expect(await submitStep1Form(step1)).toEqual({ success: true })
    expect(record()).toHaveLength(1)
    expect(record()[0].fields).toMatchObject({
      step: "otp-enviado",
      name: "Cliente Ficticio Dos",
      identification: "3000000000202",
      "start-date": "2024-01-01",
      salary: 4000,
      company: "Empresa de la Lista",
    })
  })

  it("when the Step 1 write succeeds, the next event does not resend its data", async () => {
    const { submitStep1Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    await submitStep1Form(step1)
    const otpWrite = fake.calls.filter((c) => c.method === "PATCH").map((c) => JSON.parse(c.body!).records[0].fields).find((f) => f.step === "otp-enviado")
    expect(otpWrite.name).toBeUndefined()
  })

  it("an Airtable outage does not change the action's response", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { submitStep1Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    vi.stubGlobal("fetch", (async () => new Response(JSON.stringify({ error: { type: "SERVER_ERROR" } }), { status: 503 })) as typeof fetch)
    expect(await submitStep1Form(step1)).toEqual({ success: true })
    expect(soap.sendTokenTyc).toHaveBeenCalled()
  })
})

describe("route: the product of the request in applications", () => {
  it("each step writes the route it receives (exact select options, no typecast); adelanto by default", async () => {
    const { submitStep1Form, submitStep2Form, submitStep3Form } = await import("@/app/actions")
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 0, cupoAutorizado: 3500, idSolicitud: "SOL-9", porcComision: 7.5 })
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0, message: "ok" })

    await submitStep1Form({ ...step1, ruta: "telopresto" })
    expect(record()[0].fields.route).toBe("telopresto")
    await submitStep2Form({ phone: step1.phone, token: "ABC123", autorizacion: AUTH, ruta: "telopresto" })
    expect(record()[0].fields).toMatchObject({ step: "cupo-validado", route: "telopresto" })

    const writes = fake.calls.filter((c) => c.method === "PATCH").map((c) => JSON.parse(c.body!))
    for (const w of writes) {
      expect(w.records[0].fields.route).toBe("telopresto")
      expect(w.typecast).toBeUndefined()
    }

    // Another request, through /adelanto by an existing caller (no ruta): adelanto.
    const other = "a0b1c2d3e4f5a0b1c2d3e4f5a0b1c2d3e4f5a0b1c2d3e4f5"
    expect((await submitStep3Form({ phone: step1.phone, idSolicitud: "SOL-9", monto: 1000, comision: 84, autorizacion: other })).success).toBe(true)
    expect(record().find((r) => r.fields.authorization === other)?.fields).toMatchObject({ step: "desembolsado", route: "adelanto" })
  })
})

describe("Step 3 guarantor lock (against Airtable requests)", () => {
  const step3 = { phone: step1.phone, idSolicitud: "SOL-9", monto: 1000, comision: 84, autorizacion: AUTH }

  it("an authorization with a guarantor request (any status) is never disbursed by Step 3, whatever the route", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { submitStep3Form } = await import("@/app/actions")
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0, message: "ok" })
    fake.seed("requests", { authorization: AUTH, status: "rejected" })
    for (const ruta of ["adelanto", "telopresto", undefined] as const) {
      const r = await submitStep3Form({ ...step3, ruta })
      expect(r).toEqual({ success: false, error: "Esta solicitud se tramita con avales: el desembolso no se realiza en este paso.", errorType: "disbursement" })
    }
    expect(soap.executeDisbursement).not.toHaveBeenCalled()
    // The applications record is not touched (the guarantor request keeps its own state there).
    expect(record()).toHaveLength(0)
  })

  it("without a guarantor request it disburses as before", async () => {
    const { submitStep3Form } = await import("@/app/actions")
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0, message: "ok" })
    fake.seed("requests", { authorization: "otra-autorizacion", status: "pending_guarantors" })
    expect(await submitStep3Form(step3)).toMatchObject({ success: true })
    expect(soap.executeDisbursement).toHaveBeenCalledTimes(1)
  })

  it("Airtable down or not configured: fail-closed, no disbursement", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { submitStep3Form } = await import("@/app/actions")
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0, message: "ok" })
    const unverified = { success: false, error: "No pudimos verificar tu solicitud en este momento. Intenta de nuevo en unos minutos.", errorType: "disbursement" }

    fake.failOn("GET", "requests", 503)
    expect(await submitStep3Form(step3)).toEqual(unverified)

    vi.stubEnv("AIRTABLE_TOKEN", "")
    expect(await submitStep3Form(step3)).toEqual(unverified)
    expect(soap.executeDisbursement).not.toHaveBeenCalled()
  })
})

describe("with the test bypass", () => {
  it("every write is marked test = true", async () => {
    vi.resetModules()
    vi.stubEnv("ENABLE_TEST_BYPASS", "true")
    const { submitStep1Form, submitStep2Form, submitStep3Form } = await import("@/app/actions")
    expect((await submitStep1Form(step1)).success).toBe(true)
    expect((await submitStep2Form({ phone: step1.phone, token: "222222", autorizacion: AUTH })).success).toBe(true)
    expect(record()).toHaveLength(1)
    expect(record()[0].fields).toMatchObject({ test: true, step: "cupo-validado", "ws-status": "ACTIVE" })
    // Step 3 with the bypass: disbursement simulated, recorded as desembolsado (code 0).
    expect((await submitStep3Form({ phone: step1.phone, idSolicitud: "TEST-001", monto: 1000, comision: 84, autorizacion: AUTH })).success).toBe(true)
    expect(record()[0].fields).toMatchObject({ test: true, step: "desembolsado", "disbursement-code": "0", "requested-amount": 1000, commission: 84 })
    const upserts = fake.calls.filter((c) => c.method === "PATCH")
    expect(upserts.length).toBeGreaterThanOrEqual(2)
    for (const u of upserts) expect(JSON.parse(u.body!).records[0].fields.test).toBe(true)
    vi.resetModules()
  })

  it("/telopresto is refused too, even without a guarantor request: no simulated disbursement, no pagaré, nothing recorded", async () => {
    vi.resetModules()
    vi.stubEnv("ENABLE_TEST_BYPASS", "true")
    const { generarPagare } = await import("@/lib/pagare")
    const { STEP3_LOCK_MESSAGES } = await import("@/lib/avales/types")
    const { submitStep3Form } = await import("@/app/actions")
    m(generarPagare).mockClear()
    const r = await submitStep3Form({ phone: step1.phone, idSolicitud: "TEST-001", monto: 1000, comision: 84, autorizacion: AUTH, ruta: "telopresto" })
    expect(r).toEqual({ success: false, error: STEP3_LOCK_MESSAGES.guarantor_request, errorType: "disbursement" })
    expect(generarPagare).not.toHaveBeenCalled()
    expect(record()).toHaveLength(0)
    expect(fake.calls).toHaveLength(0)
    vi.resetModules()
  })

  it("the guarantor lock applies too: no simulated disbursement, no pagaré, nothing recorded", async () => {
    vi.resetModules()
    vi.stubEnv("ENABLE_TEST_BYPASS", "true")
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { generarPagare } = await import("@/lib/pagare")
    const { submitStep3Form } = await import("@/app/actions")
    m(generarPagare).mockClear()
    fake.seed("requests", { authorization: AUTH, status: "pending_guarantors", test: true })
    // Through /adelanto (so the route refusal does not apply): the lock alone stops it.
    const r = await submitStep3Form({ phone: step1.phone, idSolicitud: "TEST-001", monto: 1000, comision: 84, autorizacion: AUTH, ruta: "adelanto" })
    expect(r).toEqual({ success: false, error: "Esta solicitud se tramita con avales: el desembolso no se realiza en este paso.", errorType: "disbursement" })
    expect(generarPagare).not.toHaveBeenCalled()
    expect(record()).toHaveLength(0)
    vi.resetModules()
  })
})
