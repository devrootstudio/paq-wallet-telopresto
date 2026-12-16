import { describe, it, expect, vi, beforeEach } from "vitest"
import { cookieJar } from "./setup"

// Paq SOAP services, the applications record (Airtable) and PDFMonkey are external: mock them at
// the module boundary so the tests pin the flow logic of app/actions.ts.
vi.mock("@/lib/soap-client", () => ({
  queryClient: vi.fn(),
  sendTokenTyc: vi.fn(),
  validateTokenTyc: vi.fn(),
  validateCupo: vi.fn(),
  executeDisbursement: vi.fn(),
  registerClient: vi.fn(),
  editClient: vi.fn(),
}))
vi.mock("@/lib/applications", () => ({ recordApplication: vi.fn(async () => undefined) }))
vi.mock("@/lib/pagare", () => ({ generarPagare: vi.fn(async () => "https://pdf.example/pagare.pdf") }))
// The Step 3 guarantor lock reads Airtable: pinned here at its boundary (tested in avales-disbursement-lock).
vi.mock("@/lib/avales/disbursement-lock", () => ({ checkStep3Disbursement: vi.fn(async () => ({ allowed: true })) }))

import * as soap from "@/lib/soap-client"
import { recordApplication } from "@/lib/applications"
import { checkStep3Disbursement } from "@/lib/avales/disbursement-lock"
import { STEP3_LOCK_MESSAGES, SUBMIT_LOCK_MESSAGES } from "@/lib/avales/types"
import { generarPagare } from "@/lib/pagare"
import { clearMemoryReleaseStore } from "@/lib/release"
import {
  submitStep0Form,
  submitStep1Form,
  submitStep2Form,
  submitStep3Form,
  resendToken,
} from "@/app/actions"

const m = <T extends (...args: never[]) => unknown>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>

const PHONE = "55123478"

const step1Data = {
  identification: "2456789010101",
  fullName: "Cliente de Prueba",
  phone: PHONE,
  email: "cliente@example.com",
  nit: "1234567",
  startDate: "01-01-2024",
  salary: "5,000",
  paymentFrequency: "mensual",
  empresa: "machete-circo",
  edad: "30",
  estadoCivil: "soltero",
  domicilio: "Ciudad de Guatemala",
  autorizacion: "auth-123",
}

const step3Data = {
  phone: PHONE,
  idSolicitud: "SOL-1",
  monto: 1000,
  comision: 84,
  autorizacion: "auth-123",
  identification: "2456789010101",
  fullName: "Cliente de Prueba",
  comisionPorcentaje: 7.5,
}

beforeEach(() => {
  cookieJar.clear()
  clearMemoryReleaseStore()
  vi.clearAllMocks()
})

describe("security token", () => {
  it("rejects a request whose security cookie has a bad signature", async () => {
    cookieJar.set("app-security-token", "forged.signature")
    const r = await submitStep0Form({ phone: PHONE })
    expect(r).toMatchObject({ success: false, error: "Unauthorized request" })
    expect(soap.queryClient).not.toHaveBeenCalled()
  })
})

describe("step 0 · phone (Consulta_Cliente)", () => {
  it("requires 8 digits", async () => {
    const r = await submitStep0Form({ phone: "1234" })
    expect(r).toMatchObject({ success: false, errorType: "phone_number" })
    expect(soap.queryClient).not.toHaveBeenCalled()
  })

  it("code 0: maps the client profile (date dd-mm-yyyy, frequency, salary)", async () => {
    m(soap.queryClient).mockResolvedValue({
      returnCode: 0,
      client: {
        id: "C-9",
        identificationNumber: "2456789010101",
        fullName: "Cliente de Prueba",
        phone: PHONE,
        email: "cliente@example.com",
        nit: "1234567",
        startDate: "2024-03-15T12:00:00",
        monthlySalary: "5000",
        paymentFrequency: "Q",
      },
    })
    const r = await submitStep0Form({ phone: "5512 3478" })
    expect(soap.queryClient).toHaveBeenCalledWith(PHONE)
    expect(r.success).toBe(true)
    expect(r.clientId).toBe("C-9")
    expect(r.clientData).toMatchObject({
      identification: "2456789010101",
      startDate: "15-03-2024",
      salary: "5000",
      paymentFrequency: "quincenal",
    })
  })

  it("code 5: phone known but profile incomplete → empty form with the client id", async () => {
    m(soap.queryClient).mockResolvedValue({ returnCode: "5", client: { id: "C-5" } })
    const r = await submitStep0Form({ phone: PHONE })
    expect(r).toMatchObject({ success: true, clientId: "C-5" })
    expect(r.clientData).toMatchObject({ phone: PHONE, fullName: "", identification: "" })
  })

  it("any other code is a phone_number error with the service message", async () => {
    m(soap.queryClient).mockResolvedValue({ returnCode: 3, message: "No registrado" })
    const r = await submitStep0Form({ phone: PHONE })
    expect(r).toEqual({ success: false, error: "No registrado", errorType: "phone_number" })
  })

  it("a service exception is a phone_number error", async () => {
    m(soap.queryClient).mockRejectedValue(new Error("timeout"))
    const r = await submitStep0Form({ phone: PHONE })
    expect(r).toMatchObject({ success: false, error: "timeout", errorType: "phone_number" })
  })
})

describe("step 1 · form (Registra/Edita_Cliente + Envia_Token_TyC)", () => {
  it("rejects missing required fields without calling any service", async () => {
    const r = await submitStep1Form({ ...step1Data, nit: "" })
    expect(r).toMatchObject({ success: false, errorType: "general" })
    expect(soap.sendTokenTyc).not.toHaveBeenCalled()
  })

  it("create: registers the client (salary without commas), records Step 1 and sends the SMS", async () => {
    m(soap.registerClient).mockResolvedValue({ returnCode: 0, message: "ok", idCliente: 77 })
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    const r = await submitStep1Form({ ...step1Data, nextAction: "create" })
    expect(soap.registerClient).toHaveBeenCalledWith(
      "2456789010101", "Cliente de Prueba", PHONE, "cliente@example.com", "1234567", 5000, "mensual",
    )
    expect(soap.editClient).not.toHaveBeenCalled()
    expect(recordApplication).toHaveBeenCalledWith("auth-123", { step: "paso1", data: expect.anything(), client: expect.objectContaining({ returnCode: 0 }) }, { test: false, route: "adelanto" })
    expect(m(recordApplication).mock.calls.map((c) => c[1].step)).toEqual(["paso1", "otp-enviado"])
    expect(soap.sendTokenTyc).toHaveBeenCalledWith(PHONE)
    expect(r).toEqual({ success: true })
  })

  it("edit: edits the client with status A", async () => {
    m(soap.editClient).mockResolvedValue({ returnCode: "0", message: "ok" })
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    const r = await submitStep1Form({ ...step1Data, nextAction: "edit", clientId: "C-9" })
    expect(soap.editClient).toHaveBeenCalledWith(
      "2456789010101", "Cliente de Prueba", PHONE, "cliente@example.com", "1234567", 5000, "mensual", "A",
    )
    expect(r.success).toBe(true)
  })

  it("continue: skips create/edit but still records Step 1 and sends the SMS", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    const r = await submitStep1Form({ ...step1Data, nextAction: "continue" })
    expect(soap.registerClient).not.toHaveBeenCalled()
    expect(soap.editClient).not.toHaveBeenCalled()
    expect(m(recordApplication).mock.calls.map((c) => c[1].step)).toEqual(["paso1", "otp-enviado"])
    expect(r).toEqual({ success: true })
  })

  it("create rejected by the service: general error and Step 1 recorded as failed", async () => {
    m(soap.registerClient).mockResolvedValue({ returnCode: 9, message: "DPI inválido" })
    const r = await submitStep1Form({ ...step1Data, nextAction: "create" })
    expect(r).toEqual({ success: false, error: "DPI inválido", errorType: "general" })
    expect(recordApplication).toHaveBeenCalledWith("auth-123", { step: "paso1", data: expect.anything(), client: null, error: { message: "DPI inválido", code: 9 } }, { test: false, route: "adelanto" })
    expect(soap.sendTokenTyc).not.toHaveBeenCalled()
  })

  it("code 24 (terms already accepted): validates cupo and skips step 2", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 24 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 0, cupoAutorizado: 3500, idSolicitud: "SOL-24", porcComision: 7.5 })
    const r = await submitStep1Form({ ...step1Data, nextAction: "continue" })
    expect(soap.validateCupo).toHaveBeenCalledWith(PHONE)
    expect(r).toEqual({
      success: true,
      approvedAmount: 3500,
      idSolicitud: "SOL-24",
      skipStep2: true,
      otpHash: "",
      comisionPorcentaje: 7.5,
    })
  })

  it("code 24 with cupo rejected: cupo error", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: "24" })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 2, message: "Sin cupo" })
    const r = await submitStep1Form({ ...step1Data, nextAction: "continue" })
    expect(r).toEqual({ success: false, error: "Sin cupo", errorType: "cupo" })
  })

  it("SMS rejected: token error with the code in the message", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 12, message: "Error al enviar" })
    const r = await submitStep1Form({ ...step1Data, nextAction: "continue" })
    expect(r).toEqual({ success: false, error: "Error al enviar (Código 12)", errorType: "token" })
  })
})

describe("resend token", () => {
  it("code 0 succeeds", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    expect(await resendToken("5512 3478")).toEqual({ success: true })
    expect(soap.sendTokenTyc).toHaveBeenCalledWith(PHONE)
  })

  it("code 24 is NOT a success on resend (only on step 1)", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 24, message: "TyC ya aceptados" })
    expect(await resendToken(PHONE)).toEqual({ success: false, error: "TyC ya aceptados", errorType: "token" })
  })

  it("rejects a phone without 8 digits", async () => {
    expect(await resendToken("123")).toMatchObject({ success: false, errorType: "general" })
  })
})

describe("step 2 · SMS token (Valida_Token_TyC + valida_cupo)", () => {
  it("requires 6 characters", async () => {
    const r = await submitStep2Form({ phone: PHONE, token: "123" })
    expect(r).toMatchObject({ success: false, errorType: "token" })
    expect(soap.validateTokenTyc).not.toHaveBeenCalled()
  })

  it("valid token: uppercases it, validates cupo and returns the amount and the otp hash", async () => {
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 0, cupoAutorizado: 2000, idSolicitud: "SOL-2", porcComision: 6.5 })
    const r = await submitStep2Form({ phone: PHONE, token: "ab 12cd" })
    expect(soap.validateTokenTyc).toHaveBeenCalledWith(PHONE, "AB12CD")
    expect(r).toMatchObject({ success: true, approvedAmount: 2000, idSolicitud: "SOL-2", comisionPorcentaje: 6.5 })
    expect(r.otpHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it("missing porcComision defaults to 0", async () => {
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 0, cupoAutorizado: 200, idSolicitud: "SOL-3" })
    const r = await submitStep2Form({ phone: PHONE, token: "123456" })
    expect(r.comisionPorcentaje).toBe(0)
  })

  it("invalid token: token error, cupo not queried", async () => {
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 1, message: "Token inválido" })
    const r = await submitStep2Form({ phone: PHONE, token: "123456" })
    expect(r).toEqual({ success: false, error: "Token inválido", errorType: "token" })
    expect(soap.validateCupo).not.toHaveBeenCalled()
  })

  it("cupo rejected after a valid token: cupo error", async () => {
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 4, message: "Cupo agotado" })
    const r = await submitStep2Form({ phone: PHONE, token: "123456" })
    expect(r).toEqual({ success: false, error: "Cupo agotado", errorType: "cupo" })
  })
})

describe("step 3 · disbursement (Ejecuta_Desembolso + pagaré)", () => {
  // By default the authorization has no guarantor request (the lock allows it).
  beforeEach(() => m(checkStep3Disbursement).mockResolvedValue({ allowed: true }))

  it("rejects incomplete data without disbursing", async () => {
    const r = await submitStep3Form({ ...step3Data, idSolicitud: "" })
    expect(r).toMatchObject({ success: false, errorType: "disbursement" })
    expect(soap.executeDisbursement).not.toHaveBeenCalled()
  })

  it("code 0: disburses once and generates the pagaré", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    const r = await submitStep3Form(step3Data)
    expect(soap.executeDisbursement).toHaveBeenCalledTimes(1)
    expect(soap.executeDisbursement).toHaveBeenCalledWith(PHONE, "SOL-1", 1000, 84, "auth-123")
    expect(generarPagare).toHaveBeenCalledWith(expect.objectContaining({ requestedAmount: 1000, comisionPorcentaje: 7.5, autorizacion: "auth-123" }))
    expect(r).toEqual({ success: true, hasCommissionIssue: false, pagareUrl: "https://pdf.example/pagare.pdf" })
  })

  it("code 34: disbursed with a commission issue, still a success with pagaré", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: "34" })
    const r = await submitStep3Form(step3Data)
    expect(r).toEqual({ success: true, hasCommissionIssue: true, pagareUrl: "https://pdf.example/pagare.pdf" })
  })

  it("any other code: disbursement error and no pagaré", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 7, message: "Fondos insuficientes" })
    const r = await submitStep3Form(step3Data)
    expect(r).toEqual({ success: false, error: "Fondos insuficientes", errorType: "disbursement" })
    expect(generarPagare).not.toHaveBeenCalled()
  })

  it("a service exception: disbursement error and no pagaré", async () => {
    m(soap.executeDisbursement).mockRejectedValue(new Error("SOAP caído"))
    const r = await submitStep3Form(step3Data)
    expect(r).toMatchObject({ success: false, error: "SOAP caído", errorType: "disbursement" })
    expect(generarPagare).not.toHaveBeenCalled()
  })

  it("a second confirmation with the same authorization does not disburse again", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    const first = await submitStep3Form(step3Data)
    const second = await submitStep3Form(step3Data)
    expect(soap.executeDisbursement).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
  })

  it("a failed disbursement can be retried with the same authorization", async () => {
    m(soap.executeDisbursement).mockResolvedValueOnce({ returnCode: 7, message: "Fondos insuficientes" })
    m(soap.executeDisbursement).mockResolvedValueOnce({ returnCode: 0 })
    expect((await submitStep3Form(step3Data)).success).toBe(false)
    expect((await submitStep3Form(step3Data)).success).toBe(true)
    expect(soap.executeDisbursement).toHaveBeenCalledTimes(2)
  })

  it("the lock runs after the security token and the input validation", async () => {
    await submitStep3Form({ ...step3Data, idSolicitud: "" })
    cookieJar.set("app-security-token", "forged.signature")
    expect(await submitStep3Form(step3Data)).toMatchObject({ success: false, error: "Unauthorized request" })
    expect(checkStep3Disbursement).not.toHaveBeenCalled()
  })

  it("checks the guarantor lock for this authorization before disbursing", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    await submitStep3Form(step3Data)
    expect(checkStep3Disbursement).toHaveBeenCalledWith("auth-123")
    expect(m(checkStep3Disbursement).mock.invocationCallOrder[0]).toBeLessThan(m(soap.executeDisbursement).mock.invocationCallOrder[0])
  })

  it("an authorization with a guarantor request: disbursement error, no disbursement, no pagaré, nothing recorded", async () => {
    m(checkStep3Disbursement).mockResolvedValue({ allowed: false, reason: "guarantor_request" })
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    for (const ruta of ["adelanto", "telopresto", undefined] as const) {
      const r = await submitStep3Form({ ...step3Data, ruta })
      expect(r).toEqual({
        success: false,
        error: "Esta solicitud se tramita con avales: el desembolso no se realiza en este paso.",
        errorType: "disbursement",
      })
    }
    expect(soap.executeDisbursement).not.toHaveBeenCalled()
    expect(generarPagare).not.toHaveBeenCalled()
    expect(recordApplication).not.toHaveBeenCalled()
  })

  it("the lock could not be checked (Airtable down): fail-closed, no disbursement", async () => {
    m(checkStep3Disbursement).mockResolvedValue({ allowed: false, reason: "unverified" })
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    const r = await submitStep3Form(step3Data)
    expect(r).toEqual({
      success: false,
      error: "No pudimos verificar tu solicitud en este momento. Intenta de nuevo en unos minutos.",
      errorType: "disbursement",
    })
    expect(soap.executeDisbursement).not.toHaveBeenCalled()
    expect(generarPagare).not.toHaveBeenCalled()
  })

  it("the refusal texts come from the shared constants the client recognizes", async () => {
    expect(STEP3_LOCK_MESSAGES.verify_unavailable).toBe(SUBMIT_LOCK_MESSAGES.verify_unavailable)
    m(checkStep3Disbursement).mockResolvedValue({ allowed: false, reason: "unverified" })
    expect((await submitStep3Form(step3Data)).error).toBe(STEP3_LOCK_MESSAGES.verify_unavailable)
    m(checkStep3Disbursement).mockResolvedValue({ allowed: false, reason: "guarantor_request" })
    expect((await submitStep3Form(step3Data)).error).toBe(STEP3_LOCK_MESSAGES.guarantor_request)
  })

  it("/telopresto never disburses in Step 3, even without a guarantor request: refused before the lock, nothing recorded", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    const r = await submitStep3Form({ ...step3Data, ruta: "telopresto" })
    expect(r).toEqual({ success: false, error: STEP3_LOCK_MESSAGES.guarantor_request, errorType: "disbursement" })
    expect(checkStep3Disbursement).not.toHaveBeenCalled()
    expect(soap.executeDisbursement).not.toHaveBeenCalled()
    expect(generarPagare).not.toHaveBeenCalled()
    expect(recordApplication).not.toHaveBeenCalled()
  })

  it("/adelanto (explicit) without a guarantor request disburses and records route adelanto", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    const r = await submitStep3Form({ ...step3Data, ruta: "adelanto" })
    expect(r).toEqual({ success: true, hasCommissionIssue: false, pagareUrl: "https://pdf.example/pagare.pdf" })
    expect(recordApplication).toHaveBeenCalledWith("auth-123", expect.objectContaining({ step: "desembolsado" }), { test: false, route: "adelanto" })
  })

  it("a pagaré that could not be generated leaves pagareUrl empty but the disbursement stands", async () => {
    m(soap.executeDisbursement).mockResolvedValue({ returnCode: 0 })
    m(generarPagare).mockResolvedValueOnce(null)
    const r = await submitStep3Form(step3Data)
    expect(r).toEqual({ success: true, hasCommissionIssue: false, pagareUrl: "" })
  })
})

describe("route: Steps 1–3 record the product the applicant entered through", () => {
  const routes = () => m(recordApplication).mock.calls.map((c) => (c[2] as { route?: string }).route)

  it("telopresto on every event of Steps 1 and 2 when the page passes it", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 0 })
    m(soap.validateCupo).mockResolvedValue({ returnCode: 0, cupoAutorizado: 2000, idSolicitud: "SOL-2", porcComision: 6.5 })
    await submitStep1Form({ ...step1Data, nextAction: "continue", ruta: "telopresto" })
    await submitStep2Form({ phone: PHONE, token: "123456", autorizacion: "auth-123", ruta: "telopresto" })
    expect(m(recordApplication).mock.calls.map((c) => c[1].step)).toEqual(["paso1", "otp-enviado", "cupo-validado"])
    expect(routes()).toEqual(["telopresto", "telopresto", "telopresto"])
  })

  it("adelanto when absent (existing callers) or not one of the two products", async () => {
    m(soap.sendTokenTyc).mockResolvedValue({ returnCode: 0 })
    await submitStep1Form({ ...step1Data, nextAction: "continue" })
    await submitStep1Form({ ...step1Data, nextAction: "continue", ruta: "aval" as never })
    m(soap.validateTokenTyc).mockResolvedValue({ returnCode: 1, message: "Token inválido" })
    await submitStep2Form({ phone: PHONE, token: "123456", autorizacion: "auth-123", ruta: "normal" as never })
    expect(routes().length).toBeGreaterThan(0)
    expect(new Set(routes())).toEqual(new Set(["adelanto"]))
  })
})
