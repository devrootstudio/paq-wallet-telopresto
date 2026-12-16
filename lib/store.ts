import { create } from "zustand"
import type { Ruta } from "@/lib/avales/types"

type Step = 0 | 1 | 2 | 3 | 4 | 5

interface FormData {
  identification: string
  fullName: string
  phone: string
  email: string
  nit: string
  startDate: string
  salary: string
  paymentFrequency: string
  verificationPhone: string
  requestedAmount: number
  approvedAmount: number
  disbursementAmount: number // Amount to be disbursed (requestedAmount - commission with IVA)
  idSolicitud: string // Request ID from cupo validation
  hasCommissionIssue: boolean // Indicates code 34: disbursement successful but commission collection had issues
  autorizacion: string // Authorization number generated at step 0 for end-to-end tracking
  clientId: string // Client ID from system - used to determine if we should edit or create profile
  nextAction: "create" | "edit" | "continue" // Indicates the next action for step 1
  empresa: string // Company name: picked from the list, or typed when empresaOtra is true
  empresaOtra: boolean // "Otra": the company is not in the list
  empresaTelefono: string // Only with empresaOtra: company phone (8 digits)
  empresaDireccion: string // Only with empresaOtra: company address
  edad: string
  estadoCivil: string
  domicilio: string
  // Pagaré — device data collected client-side at Step 0
  fingerprint: string
  screenResolution: string
  idiomaBrowser: string
  ipInfo: {
    ip: string
    isp: string
    ciudad: string
    pais: string
    geolocalizacion: string
    countryCode: string
  } | null
  // Pagaré — transaction data captured at Step 2
  otpHash: string
  comisionPorcentaje: number
  // Pagaré — PDF URL returned after disbursement
  pagareUrl: string
}

type ErrorType = "token" | "cupo" | "general" | "phone_number" | "disbursement" | null


/**
 * Screens of the guarantor route that live inside Step 3:
 * - `avales`: Step 3b, the form with the 3 guarantors.
 * - `en-revision`: the request was saved and waits for 2 of 3 guarantors.
 */
export type AvalStage = "avales" | "en-revision" | null

/** What the "en revisión" screen needs once the request is saved. */
export interface GuarantorRequestSummary {
  /** Requested amount as stored by the server (the original one when `reused`). */
  amount: number
  expiresAt: string
  /** true when a request with the same authorization already existed (safe retry). */
  reused: boolean
  /** false only on a retry over a request that already expired or was resolved. */
  open: boolean
}

export interface WizardState {
  step: Step
  isLoading: boolean
  formData: FormData
  errorMessage: string | null
  errorFromStep: Step | null
  /**
   * Product of the page the applicant entered through: `/adelanto` (Step 3 disburses) or
   * `/telopresto` (Step 3 opens Paso 3b). Set by the Wizard from its `ruta` prop on mount; `null`
   * only until then. `reset` keeps it: the product belongs to the page, not to the attempt.
   */
  ruta: Ruta | null
  avalStage: AvalStage
  guarantorRequest: GuarantorRequestSummary | null
  /**
   * Message shown on the current step after a failure the applicant can retry there (e.g. Step 3
   * when the server could not check the request yet). Kept in the store because the step unmounts
   * while the global loader is on.
   */
  stepNotice: string | null
  setRuta: (ruta: Ruta) => void
  setAvalStage: (stage: AvalStage) => void
  setGuarantorRequest: (summary: GuarantorRequestSummary | null) => void
  setStepNotice: (message: string | null) => void
  setStep: (step: Step) => void
  setLoading: (loading: boolean) => void
  setErrorStep: (errorType?: ErrorType, errorMessage?: string) => void
  nextStep: () => void
  nextStepAsync: () => Promise<void>
  goToStepAsync: (step: Step) => Promise<void> // added goToStepAsync
  prevStep: () => void
  updateFormData: (data: Partial<FormData>) => void
  reset: () => void
}

export const useWizardStore = create<WizardState>((set) => ({
  step: 0,
  isLoading: false,
  errorMessage: null,
  errorFromStep: null,
  ruta: null,
  avalStage: null,
  guarantorRequest: null,
  stepNotice: null,
  formData: {
    identification: "",
    fullName: "",
    phone: "",
    email: "",
    nit: "",
    startDate: "",
    salary: "",
    paymentFrequency: "",
    verificationPhone: "",
    requestedAmount: 0,
    approvedAmount: 0, // Default approved amount, will be updated from WS
    disbursementAmount: 0, // Amount to be disbursed
    idSolicitud: "", // Request ID from cupo validation
    hasCommissionIssue: false, // Indicates code 34: disbursement successful but commission collection had issues
    autorizacion: "", // Authorization number generated at step 0 for end-to-end tracking
    clientId: "", // Client ID from system - used to determine if we should edit or create profile
    nextAction: "continue", // Default behavior: just continue normal flow
    empresa: "",
    empresaOtra: false,
    empresaTelefono: "",
    empresaDireccion: "",
    edad: "",
    estadoCivil: "",
    domicilio: "",
    fingerprint: "",
    screenResolution: "",
    idiomaBrowser: "",
    ipInfo: null,
    otpHash: "",
    comisionPorcentaje: 0,
    pagareUrl: "",
  },
  setRuta: (ruta) => set({ ruta }),
  setAvalStage: (avalStage) => set({ avalStage }),
  setGuarantorRequest: (guarantorRequest) => set({ guarantorRequest }),
  setStepNotice: (stepNotice) => set({ stepNotice }),
  setStep: (step) => set({ step }),
  setLoading: (loading) => set({ isLoading: loading }),
  setErrorStep: (errorType, errorMessage) =>
    set((state) => {
      // Analyze error type and current step to decide where to go
      const currentStep = state.step

      // If error is from cupo validation, reset everything and go to fallback
      if (errorType === "cupo") {
        return {
          step: 5, // Fallback step
          errorFromStep: 0, // force to step0
          errorMessage: errorMessage || "Error validating credit limit",
          formData: {
            identification: "",
            fullName: "",
            phone: "",
            email: "",
            nit: "",
            startDate: "",
            salary: "",
            paymentFrequency: "",
            verificationPhone: "",
            requestedAmount: 0,
            approvedAmount: 0,
            disbursementAmount: 0,
            idSolicitud: "",
            hasCommissionIssue: false,
            autorizacion: "",
            clientId: "",
            nextAction: "continue",
            empresa: "",
            empresaOtra: false,
            empresaTelefono: "",
            empresaDireccion: "",
            edad: "",
            estadoCivil: "",
            domicilio: "",
            // Device fields survive the reset — same browser/device between attempts
            fingerprint: state.formData.fingerprint,
            screenResolution: state.formData.screenResolution,
            idiomaBrowser: state.formData.idiomaBrowser,
            ipInfo: state.formData.ipInfo,
            // Transaction fields reset
            otpHash: "",
            comisionPorcentaje: 0,
            pagareUrl: "",
          },
        }
      }

      // If error is from token validation in step2, stay in step2
      if (errorType === "token") {
        return {
          step: 5, // Fallback step
          errorFromStep: currentStep,
          errorMessage: errorMessage || "Error validating token",
        }
      }

        // If error is from step1, go back to step1
        if (errorType === "phone_number") {
          return {
            step: 5, // Fallback step
            errorFromStep: 0, // force to step0
            errorMessage: errorMessage || "Error validating phone number",
          }
        }

        // If error is from step0, go back to step0
        if (currentStep === 0) {
          return {
            step: 0, // Stay in step0
            errorFromStep: 0, // force to step0
            errorMessage: errorMessage || "Error validating phone",
          }
        }

      // Default: go to fallback (step 5)
      return {
        step: 5,
        errorFromStep: currentStep,
        errorMessage: errorMessage || "An error occurred",
      }
    }),
  nextStep: () => set((state) => ({ step: Math.min(state.step + 1, 5) as Step })),
  nextStepAsync: async () => {
    set({ isLoading: true })
    await new Promise((resolve) => setTimeout(resolve, 3000))
    set((state) => ({
      step: Math.min(state.step + 1, 5) as Step,
      isLoading: false,
    }))
  },
  goToStepAsync: async (step: Step) => {
    set({ isLoading: true })
    await new Promise((resolve) => setTimeout(resolve, 3000))
    set({ step, isLoading: false })
  },
  prevStep: () => set((state) => ({ step: Math.max(state.step - 1, 0) as Step })),
  updateFormData: (data) =>
    set((state) => {
      const updatedData = { ...state.formData, ...data }
      // If approvedAmount is being updated and requestedAmount is 0, initialize requestedAmount with the same value
      if (data.approvedAmount !== undefined && state.formData.requestedAmount === 0) {
        updatedData.requestedAmount = data.approvedAmount
      }
      // Calculate disbursement amount when requestedAmount is updated
      const requestedAmountToCalculate = updatedData.requestedAmount
      if (data.requestedAmount !== undefined || (data.approvedAmount !== undefined && state.formData.requestedAmount === 0)) {
        const requestedAmount = requestedAmountToCalculate
        let commission = 0
        const IVA_RATE = 0.12 // 12% IVA

        if (requestedAmount >= 100 && requestedAmount <= 250) {
          // Q100 - Q250: Q15.00 + IVA (12%)
          commission = 15 * (1 + IVA_RATE) // 15 * 1.12 = 16.80
        } else if (requestedAmount >= 251 && requestedAmount <= 700) {
          // Q251 - Q700: 6.5% + IVA (12%)
          commission = requestedAmount * 0.065 * (1 + IVA_RATE) // requestedAmount * 0.0728
        } else if (requestedAmount >= 701) {
          // Q701 en adelante: 7.5% + IVA (12%)
          commission = requestedAmount * 0.075 * (1 + IVA_RATE) // requestedAmount * 0.084
        }

        // Disbursement amount = requested amount - commission
        updatedData.disbursementAmount = requestedAmount - commission
      }
      return { formData: updatedData }
    }),
  // Keeps `ruta`: the wizard starts over inside the same product (the page did not change).
  reset: () =>
    set({
      step: 0,
      isLoading: false,
      errorMessage: null,
      errorFromStep: null,
      avalStage: null,
      guarantorRequest: null,
      stepNotice: null,
      formData: {
        identification: "",
        fullName: "",
        phone: "",
        email: "",
        nit: "",
        startDate: "",
        salary: "",
        paymentFrequency: "",
        verificationPhone: "",
        requestedAmount: 0,
        approvedAmount: 0,
        disbursementAmount: 0,
        idSolicitud: "",
        hasCommissionIssue: false,
        autorizacion: "",
        clientId: "",
        nextAction: "continue",
        empresa: "",
        empresaOtra: false,
        empresaTelefono: "",
        empresaDireccion: "",
        edad: "",
        estadoCivil: "",
        domicilio: "",
        fingerprint: "",
        screenResolution: "",
        idiomaBrowser: "",
        ipInfo: null,
        otpHash: "",
        comisionPorcentaje: 0,
        pagareUrl: "",
      },
    }),
}))
