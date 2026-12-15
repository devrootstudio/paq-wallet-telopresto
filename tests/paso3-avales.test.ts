import { describe, it, expect, vi, beforeEach } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"

// Components read the store through this mock: server rendering would otherwise always use the
// store's initial state (useSyncExternalStore server snapshot).
const view = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))
vi.mock("@/lib/store", () => ({ useWizardStore: () => view.state }))

vi.mock("@/app/actions", () => ({ submitStep3Form: vi.fn() }))
vi.mock("@/app/avales-actions", () => ({ submitGuarantorRequest: vi.fn() }))

import { submitStep3Form } from "@/app/actions"
import { submitGuarantorRequest } from "@/app/avales-actions"
import Step3Approval, {
  isRetryableDisbursementError,
  openGuarantorsForm,
  requestDisbursement,
} from "@/components/steps/step-3-approval"
import Wizard from "@/components/wizard"
import Step3bAvales, {
  buildGuarantorRequest,
  emptyGuarantors,
  formatDPI,
  formatPhone,
  phoneDigits,
  requestGuarantors,
  splitFieldErrors,
  submitErrorMessage,
  validateGuarantors,
  type GuarantorDraft,
} from "@/components/steps/step-3b-avales"
import Step3cEnRevision, { formatTimeLeft } from "@/components/steps/step-3c-en-revision"
import { RELATIONSHIPS, STEP3_LOCK_MESSAGES, SUBMIT_LOCK_MESSAGES } from "@/lib/avales/types"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const formData = {
  identification: "9000000000101",
  fullName: "Solicitante Prueba",
  phone: "90000001",
  email: "solicitante@example.com",
  nit: "",
  startDate: "",
  salary: "",
  paymentFrequency: "",
  verificationPhone: "",
  requestedAmount: 2500,
  approvedAmount: 3500,
  disbursementAmount: 2290,
  idSolicitud: "SOL-1",
  hasCommissionIssue: false,
  autorizacion: "a1b2c3d4e5f6a1b2c3d4e5f6",
  clientId: "",
  nextAction: "continue" as const,
  empresa: "Empresa Demo",
  empresaOtra: false,
  empresaTelefono: "",
  empresaDireccion: "",
  edad: "34",
  estadoCivil: "Casado/a",
  domicilio: "Zona 10",
  fingerprint: "fp-1",
  screenResolution: "390x844 @3x",
  idiomaBrowser: "es-GT",
  ipInfo: null,
  otpHash: "hash-1",
  comisionPorcentaje: 7.5,
  pagareUrl: "",
}

const validGuarantors = (): GuarantorDraft[] => [
  { fullName: "Aval Uno Prueba", identification: "1000 00000 0101", phone: "1000 0001", relationship: "hermano/a" },
  { fullName: "Aval Dos Prueba", identification: "1000000000202", phone: "10000002", relationship: "amigo/a" },
  { fullName: "Aval Tres Prueba", identification: "1000000000303", phone: "10000003", relationship: "otro" },
]

const fakeStore = () => ({ setGuarantorRequest: vi.fn(), setAvalStage: vi.fn() })

beforeEach(() => {
  vi.clearAllMocks()
  view.state = {
    formData,
    isLoading: false,
    ruta: "telopresto",
    stepNotice: null,
    avalStage: null,
    guarantorRequest: null,
    nextStepAsync: vi.fn(),
    updateFormData: vi.fn(),
    setLoading: vi.fn(),
    setErrorStep: vi.fn(),
    setRuta: vi.fn(),
    setStepNotice: vi.fn(),
    setAvalStage: vi.fn(),
    setGuarantorRequest: vi.fn(),
  }
})

describe("Paso 3 by route", () => {
  it("/telopresto: the button says Solicitar aval and there is no disbursement copy", () => {
    const html = renderToStaticMarkup(createElement(Step3Approval))
    expect(html).toContain("Solicitar aval")
    expect(html).not.toContain("Solicítalo ahora")
    expect(html).not.toContain("se depositará automáticamente")
  })

  it("/adelanto: the screen is today's (Solicítalo ahora, automatic deposit)", () => {
    view.state.ruta = "adelanto"
    const html = renderToStaticMarkup(createElement(Step3Approval))
    expect(html).toContain("Solicítalo ahora")
    expect(html).toContain("se depositará automáticamente")
    expect(html).not.toContain("Solicitar aval")
  })

  it("before the Wizard sets the route the screen is neutral: no disbursement copy, button disabled", () => {
    view.state.ruta = null
    const html = renderToStaticMarkup(createElement(Step3Approval))
    expect(html).toContain("Cargando...")
    expect(html).not.toContain("Solicítalo ahora")
    expect(html).not.toContain("se depositará automáticamente")
    expect(html).not.toContain("Solicitar aval")
  })

  it("Solicitar aval opens Step 3b and never disburses", () => {
    const setAvalStage = vi.fn()
    expect(openGuarantorsForm(formData, setAvalStage)).toBeNull()
    expect(setAvalStage).toHaveBeenCalledWith("avales")
    expect(submitStep3Form).not.toHaveBeenCalled()
  })

  it("Solicitar aval without the request data shows an error and stays", () => {
    const setAvalStage = vi.fn()
    expect(openGuarantorsForm({ ...formData, idSolicitud: "" }, setAvalStage)).toMatch(/Faltan datos/)
    expect(openGuarantorsForm({ ...formData, autorizacion: "" }, setAvalStage)).toMatch(/autorización/)
    expect(setAvalStage).not.toHaveBeenCalled()
  })

  it("a retryable Step 3 notice is shown on /adelanto with the button still there", () => {
    view.state.ruta = "adelanto"
    view.state.stepNotice = UNVERIFIED
    const html = renderToStaticMarkup(createElement(Step3Approval))
    expect(html).toContain('role="alert"')
    expect(html).toContain(UNVERIFIED)
    expect(html).toContain("Solicítalo ahora")
  })
})

const UNVERIFIED = "No pudimos verificar tu solicitud en este momento. Intenta de nuevo en unos minutos."
const GUARANTOR_LOCK = "Esta solicitud se tramita con avales: el desembolso no se realiza en este paso."

const disbursementStore = () => ({
  nextStepAsync: vi.fn(async () => undefined),
  updateFormData: vi.fn(),
  setLoading: vi.fn(),
  setErrorStep: vi.fn(),
  setStepNotice: vi.fn(),
})

describe("Paso 3 disbursement (/adelanto)", () => {
  it("sends ruta adelanto with the request and moves to Step 4 on success", async () => {
    m(submitStep3Form).mockResolvedValue({ success: true, pagareUrl: "/p.pdf" })
    const store = disbursementStore()
    expect(await requestDisbursement(formData, "adelanto", store)).toBeNull()
    expect(m(submitStep3Form).mock.calls[0][0]).toMatchObject({
      ruta: "adelanto",
      autorizacion: formData.autorizacion,
      monto: 2500,
      comision: 210,
    })
    expect(store.updateFormData).toHaveBeenCalledWith({ hasCommissionIssue: false, pagareUrl: "/p.pdf" })
    expect(store.nextStepAsync).toHaveBeenCalled()
    expect(store.setErrorStep).not.toHaveBeenCalled()
  })

  it("never disburses from /telopresto or before the route is set", async () => {
    for (const ruta of ["telopresto", null] as const) {
      const store = disbursementStore()
      expect(await requestDisbursement(formData, ruta, store)).toBeNull()
      expect(store.setLoading).not.toHaveBeenCalled()
    }
    expect(submitStep3Form).not.toHaveBeenCalled()
  })

  it("'no pudimos verificar' keeps Step 3 open with the message so the applicant can retry", async () => {
    m(submitStep3Form).mockResolvedValueOnce({ success: false, errorType: "disbursement", error: UNVERIFIED })
    const store = disbursementStore()
    await requestDisbursement(formData, "adelanto", store)
    expect(store.setErrorStep).not.toHaveBeenCalled()
    expect(store.nextStepAsync).not.toHaveBeenCalled()
    expect(store.setLoading).toHaveBeenLastCalledWith(false)
    expect(store.setStepNotice).toHaveBeenLastCalledWith(UNVERIFIED)

    // The retry clears the notice and goes through when the server answers.
    m(submitStep3Form).mockResolvedValueOnce({ success: true })
    await requestDisbursement(formData, "adelanto", store)
    expect(store.setStepNotice).toHaveBeenLastCalledWith(null)
    expect(store.nextStepAsync).toHaveBeenCalledTimes(1)
    expect(submitStep3Form).toHaveBeenCalledTimes(2)
  })

  it("other disbursement failures (and the guarantor lock) still go to the error screen", async () => {
    for (const error of [GUARANTOR_LOCK, "Fondos insuficientes"]) {
      m(submitStep3Form).mockResolvedValueOnce({ success: false, errorType: "disbursement", error })
      const store = disbursementStore()
      await requestDisbursement(formData, "adelanto", store)
      expect(store.setErrorStep).toHaveBeenCalledWith("general", error)
      expect(store.setStepNotice).not.toHaveBeenCalledWith(error)
    }
    m(submitStep3Form).mockRejectedValueOnce(new Error("network"))
    const store = disbursementStore()
    await requestDisbursement(formData, "adelanto", store)
    expect(store.setErrorStep).toHaveBeenCalledWith("general", "network")
  })

  it("only the unverified disbursement error is retryable", () => {
    expect(isRetryableDisbursementError({ success: false, errorType: "disbursement", error: UNVERIFIED })).toBe(true)
    expect(isRetryableDisbursementError({ success: false, errorType: "disbursement", error: GUARANTOR_LOCK })).toBe(false)
    expect(isRetryableDisbursementError({ success: false, errorType: "general", error: UNVERIFIED })).toBe(false)
    expect(isRetryableDisbursementError({ success: true, errorType: "disbursement", error: UNVERIFIED })).toBe(false)
  })

  it("the retry detection is the server's exact constant, not a similar text", () => {
    expect(STEP3_LOCK_MESSAGES.verify_unavailable).toBe(UNVERIFIED)
    expect(STEP3_LOCK_MESSAGES.verify_unavailable).toBe(SUBMIT_LOCK_MESSAGES.verify_unavailable)
    expect(STEP3_LOCK_MESSAGES.guarantor_request).toBe(GUARANTOR_LOCK)
    const retryable = (error: string) => isRetryableDisbursementError({ success: false, errorType: "disbursement", error })
    expect(retryable(STEP3_LOCK_MESSAGES.verify_unavailable)).toBe(true)
    expect(retryable("No pudimos verificar tu solicitud")).toBe(false)
    expect(retryable(`${UNVERIFIED} `)).toBe(false)
    expect(retryable(STEP3_LOCK_MESSAGES.guarantor_request)).toBe(false)
  })

  it("missing request data is reported on Step 3 and nothing is sent", async () => {
    const store = disbursementStore()
    expect(await requestDisbursement({ ...formData, idSolicitud: "" }, "adelanto", store)).toMatch(/Faltan datos/)
    expect(await requestDisbursement({ ...formData, autorizacion: "" }, "adelanto", store)).toMatch(/autorización/)
    expect(submitStep3Form).not.toHaveBeenCalled()
  })
})

// The store is mocked here: what counts is `view.state.ruta` (prop → store is covered in paso3-rutas).
describe("page routing inside Step 3", () => {
  it("avalStage picks Step 3b, en revisión or today's Step 3", () => {
    view.state.step = 3
    view.state.avalStage = "avales"
    expect(renderToStaticMarkup(createElement(Wizard, { ruta: "telopresto" }))).toContain("Último paso: solicita tus avales")
    view.state.avalStage = "en-revision"
    view.state.guarantorRequest = { amount: 2500, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), reused: false, open: true }
    expect(renderToStaticMarkup(createElement(Wizard, { ruta: "telopresto" }))).toContain("En revisión")
    view.state.avalStage = null
    expect(renderToStaticMarkup(createElement(Wizard, { ruta: "telopresto" }))).toContain("Solicitar aval")
  })

  it("/adelanto's Step 3 offers the disbursement, even with a leftover aval stage", () => {
    view.state.step = 3
    view.state.ruta = "adelanto"
    for (const stage of [null, "avales", "en-revision"]) {
      view.state.avalStage = stage
      const html = renderToStaticMarkup(createElement(Wizard, { ruta: "adelanto" }))
      expect(html).toContain("Solicítalo ahora")
      expect(html).not.toContain("Solicitar aval")
      expect(html).not.toContain("Último paso: solicita tus avales")
    }
  })
})

describe("Paso 3b form", () => {
  it("renders 3 references with name, DPI, phone and the contract relationships", () => {
    const html = renderToStaticMarkup(createElement(Step3bAvales))
    for (const n of [1, 2, 3]) expect(html).toContain(`Referencia ${n}`)
    expect(html.match(/Nombre completo/g)).toHaveLength(3)
    expect(html.match(/>DPI</g)).toHaveLength(3)
    expect(html.match(/>Teléfono</g)).toHaveLength(3)
    expect(html.match(/Relación contigo/g)).toHaveLength(3)
    for (const r of RELATIONSHIPS) expect(html).toContain(`value="${r}"`)
    expect(html).toContain("Q2500.00")
    expect(html).toContain("Solicitar avales")
  })

  it("formats DPI and phone like the prototype; a pasted +502 is dropped", () => {
    expect(formatDPI("1000000000101")).toBe("1000 00000 0101")
    expect(formatPhone("10000001")).toBe("1000 0001")
    expect(phoneDigits("+502 1000 0001")).toBe("10000001")
    expect(phoneDigits("1000 0001")).toBe("10000001")
    expect(phoneDigits("00502 1000 0001")).toBe("10000001")
    expect(phoneDigits("50210000001")).toBe("10000001")
    // A local number that starts with 502 is kept, even with an extra digit typed
    expect(phoneDigits("5021 2345")).toBe("50212345")
    expect(phoneDigits("5021 23456")).toBe("50212345")
  })

  it("cupoId is sent as text even if valida_cupo returned a number; commission is rounded", () => {
    const input = buildGuarantorRequest({ ...formData, idSolicitud: 88421 as unknown as string }, validGuarantors())
    expect(input.cupoId).toBe("88421")
    expect(validateGuarantors(input)).toEqual({})
    const odd = buildGuarantorRequest({ ...formData, requestedAmount: 2500, disbursementAmount: 2289.9999999 }, validGuarantors())
    expect(odd.commission).toBe(210)
  })

  it("builds the request from the wizard data", () => {
    const input = buildGuarantorRequest(formData, validGuarantors())
    expect(input).toMatchObject({
      authorization: formData.autorizacion,
      cupoId: "SOL-1",
      approvedAmount: 3500,
      requestedAmount: 2500,
      commission: 210,
      commissionPct: 7.5,
      applicant: {
        phone: "90000001",
        identification: "9000000000101",
        company: "Empresa Demo",
        age: "34",
        maritalStatus: "Casado/a",
        address: "Zona 10",
      },
      audit: { fingerprint: "fp-1", screenResolution: "390x844 @3x", idiomaBrowser: "es-GT", otpHash: "hash-1" },
    })
    expect(input.guarantors[0]).toEqual({
      fullName: "Aval Uno Prueba",
      identification: "1000000000101",
      phone: "10000001",
      relationship: "hermano/a",
    })
  })

  it("valid data has no errors", () => {
    expect(validateGuarantors(buildGuarantorRequest(formData, validGuarantors()))).toEqual({})
  })

  it("an empty form has one error per field of every guarantor", () => {
    const errors = validateGuarantors(buildGuarantorRequest(formData, emptyGuarantors()))
    for (const i of [0, 1, 2]) {
      expect(errors[`guarantors.${i}.fullName`]).toBe("El nombre es obligatorio")
      expect(errors[`guarantors.${i}.identification`]).toBe("El DPI debe tener 13 dígitos")
      expect(errors[`guarantors.${i}.phone`]).toBe("El teléfono debe tener 8 dígitos")
      expect(errors[`guarantors.${i}.relationship`]).toBe("Selecciona la relación")
    }
    expect(errors.form).toBeUndefined()
  })

  it("repeated phones/DPIs and the applicant's own are marked on the field", () => {
    const g = validGuarantors()
    g[1].phone = g[0].phone
    g[2].identification = formData.identification
    const errors = validateGuarantors(buildGuarantorRequest(formData, g))
    expect(errors["guarantors.1.phone"]).toBe("Este teléfono ya está en otro aval")
    expect(errors["guarantors.2.identification"]).toBe("El DPI del aval no puede ser el tuyo")
  })

  it("a repeated phone is marked on the first attempt, even with other fields still empty", () => {
    const g = emptyGuarantors()
    g[0].phone = "10000001"
    g[1].phone = "10000001"
    const errors = validateGuarantors(buildGuarantorRequest(formData, g))
    expect(errors["guarantors.1.phone"]).toBe("Este teléfono ya está en otro aval")
    expect(errors["guarantors.2.fullName"]).toBe("El nombre es obligatorio")
  })

  it("over-long applicant and device fields from earlier steps are clipped, never a dead end", () => {
    const long = (n: number) => "x".repeat(n)
    const input = buildGuarantorRequest(
      {
        ...formData,
        fullName: `Solicitante   ${long(200)}`,
        email: `${long(250)}@example.com`,
        empresa: long(400),
        edad: "123456789012345",
        estadoCivil: long(80),
        domicilio: long(1000),
        fingerprint: long(500),
        screenResolution: long(100),
        idiomaBrowser: long(100),
        otpHash: long(300),
        ipInfo: { ip: long(100), isp: long(300), ciudad: long(300), pais: long(300), geolocalizacion: long(300), countryCode: long(20) },
      },
      validGuarantors(),
    )
    expect(input.applicant.fullName.startsWith("Solicitante x")).toBe(true)
    expect(input.applicant.fullName.length).toBeLessThanOrEqual(120)
    expect(input.applicant.address).toHaveLength(300)
    expect(input.audit.ipInfo?.isp).toHaveLength(200)
    expect(validateGuarantors(input)).toEqual({})
  })

  it("errors outside the guarantors become one form error", () => {
    expect(splitFieldErrors({ "applicant.identification": "x", authorization: "y", "guarantors.0.phone": "z" })).toEqual({
      form: "Algunos datos de tu solicitud no son válidos. Recarga la página e inicia la solicitud de nuevo.",
      "guarantors.0.phone": "z",
    })
  })

  it("every server error code has a message", () => {
    for (const code of ["validation", "unauthorized", "already_disbursed", "verify_unavailable", "unavailable"] as const) {
      expect(submitErrorMessage({ ok: false, code })).toMatch(/\S/)
    }
  })
})

describe("Paso 3b submit", () => {
  it("an invalid form never calls the server", async () => {
    const store = fakeStore()
    const outcome = await requestGuarantors(formData, emptyGuarantors(), store)
    expect(outcome.sent).toBe(false)
    expect(submitGuarantorRequest).not.toHaveBeenCalled()
    expect(store.setAvalStage).not.toHaveBeenCalled()
  })

  it("a saved request moves to en revisión with the amount and expiry", async () => {
    m(submitGuarantorRequest).mockResolvedValue({
      ok: true,
      requestId: "rec1",
      expiresAt: "2026-11-24T12:00:00.000Z",
      requestedAmount: 2500,
      reused: false,
      open: true,
    })
    const store = fakeStore()
    const outcome = await requestGuarantors(formData, validGuarantors(), store)
    expect(outcome).toEqual({ sent: true, errors: {}, message: null })
    expect(submitGuarantorRequest).toHaveBeenCalledTimes(1)
    expect(m(submitGuarantorRequest).mock.calls[0][0]).toMatchObject({ authorization: formData.autorizacion })
    expect(store.setGuarantorRequest).toHaveBeenCalledWith({
      amount: 2500,
      expiresAt: "2026-11-24T12:00:00.000Z",
      reused: false,
      open: true,
    })
    expect(store.setAvalStage).toHaveBeenCalledWith("en-revision")
  })

  it("a reused request (safe retry) shows the amount as stored, not the one on screen", async () => {
    m(submitGuarantorRequest).mockResolvedValue({
      ok: true,
      requestId: "rec1",
      expiresAt: "2026-11-24T12:00:00.000Z",
      requestedAmount: 1800,
      reused: true,
      open: true,
    })
    const store = fakeStore()
    await requestGuarantors(formData, validGuarantors(), store)
    expect(store.setGuarantorRequest).toHaveBeenCalledWith({ amount: 1800, expiresAt: "2026-11-24T12:00:00.000Z", reused: true, open: true })
    expect(store.setAvalStage).toHaveBeenCalledWith("en-revision")
  })

  it("already_disbursed (Step 3 paid this authorization) is final: message, no retry, stays on 3b", async () => {
    m(submitGuarantorRequest).mockResolvedValue({ ok: false, code: "already_disbursed" })
    const store = fakeStore()
    const outcome = await requestGuarantors(formData, validGuarantors(), store)
    expect(outcome).toEqual({
      sent: false,
      errors: {},
      message: "Esta solicitud ya fue desembolsada: no puede tramitarse también con avales.",
      final: true,
    })
    expect(store.setAvalStage).not.toHaveBeenCalled()
    expect(store.setGuarantorRequest).not.toHaveBeenCalled()
  })

  it("verify_unavailable keeps the form open so it can be sent again", async () => {
    m(submitGuarantorRequest).mockResolvedValueOnce({ ok: false, code: "verify_unavailable" })
    const store = fakeStore()
    const first = await requestGuarantors(formData, validGuarantors(), store)
    expect(first).toEqual({
      sent: false,
      errors: {},
      message: "No pudimos verificar tu solicitud en este momento. Intenta de nuevo en unos minutos.",
    })
    expect(first.final).toBeUndefined()

    m(submitGuarantorRequest).mockResolvedValueOnce({
      ok: true,
      requestId: "rec1",
      expiresAt: "2026-11-24T12:00:00.000Z",
      requestedAmount: 2500,
      reused: false,
      open: true,
    })
    expect((await requestGuarantors(formData, validGuarantors(), store)).sent).toBe(true)
    expect(store.setAvalStage).toHaveBeenCalledWith("en-revision")
  })

  it("server field errors are shown on their fields", async () => {
    m(submitGuarantorRequest).mockResolvedValue({
      ok: false,
      code: "validation",
      fieldErrors: { "guarantors.2.phone": "Este teléfono ya está en otro aval" },
    })
    const store = fakeStore()
    const outcome = await requestGuarantors(formData, validGuarantors(), store)
    expect(outcome.sent).toBe(false)
    expect(outcome.errors).toEqual({ "guarantors.2.phone": "Este teléfono ya está en otro aval" })
    expect(outcome.message).toBe("Revisa los datos marcados.")
    expect(store.setAvalStage).not.toHaveBeenCalled()
  })

  it("an unavailable server or a network error keeps the form with a retry message", async () => {
    m(submitGuarantorRequest).mockResolvedValueOnce({ ok: false, code: "unavailable" })
    const a = await requestGuarantors(formData, validGuarantors(), fakeStore())
    expect(a.message).toMatch(/Intenta de nuevo/)

    m(submitGuarantorRequest).mockRejectedValueOnce(new Error("network"))
    const b = await requestGuarantors(formData, validGuarantors(), fakeStore())
    expect(b).toMatchObject({ sent: false, message: expect.stringMatching(/conexión/) })
  })
})

describe("en revisión", () => {
  it("shows the reserved amount, 2 of 3 in 48 h, WhatsApp and that it can be closed", () => {
    view.state.guarantorRequest = {
      amount: 2500,
      expiresAt: new Date(Date.now() + 48 * 3_600_000 - 60_000).toISOString(),
      reused: false,
      open: true,
    }
    const html = renderToStaticMarkup(createElement(Step3cEnRevision))
    expect(html).toContain("En revisión")
    expect(html).toContain("Q2500.00")
    expect(html).toContain("2 de tus 3 avales")
    expect(html).toContain("48 horas")
    expect(html).toContain("WhatsApp")
    expect(html).toContain("cerrar esta pantalla")
    expect(html).toMatch(/47:5\d h/)
  })

  it("a reused request shows the stored amount and says it was already received", () => {
    view.state.guarantorRequest = { amount: 1800, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), reused: true, open: true }
    const html = renderToStaticMarkup(createElement(Step3cEnRevision))
    expect(html).toContain("Ya habíamos recibido tu solicitud")
    expect(html).toContain("Q1800.00")
  })

  it("a retry over a request that is no longer active shows a neutral message, not en revisión", () => {
    view.state.guarantorRequest = { amount: 1800, expiresAt: new Date(Date.now() - 3_600_000).toISOString(), reused: true, open: false }
    const html = renderToStaticMarkup(createElement(Step3cEnRevision))
    expect(html).toContain("Ya habíamos recibido una solicitud con estos datos y ya no está activa")
    expect(html).not.toContain("En revisión")
    expect(html).not.toContain("sigue en revisión")
    expect(html).not.toContain("0:00 h")
    expect(html).not.toContain("está reservado")
  })

  it("the closed state is passed through from the server", async () => {
    m(submitGuarantorRequest).mockResolvedValue({
      ok: true,
      requestId: "rec1",
      expiresAt: "2026-11-20T12:00:00.000Z",
      requestedAmount: 1800,
      reused: true,
      open: false,
    })
    const store = fakeStore()
    await requestGuarantors(formData, validGuarantors(), store)
    expect(store.setGuarantorRequest).toHaveBeenCalledWith(expect.objectContaining({ reused: true, open: false }))
  })

  it("time left is h:mm and never negative", () => {
    const now = Date.parse("2026-11-22T12:00:00Z")
    expect(formatTimeLeft("2026-11-24T11:52:00Z", now)).toBe("47:52 h")
    expect(formatTimeLeft("2026-11-22T11:00:00Z", now)).toBe("0:00 h")
    expect(formatTimeLeft("not a date", now)).toBeNull()
  })
})
