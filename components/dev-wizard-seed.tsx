"use client"

import { useEffect, useRef } from "react"
import { useSearchParams } from "next/navigation"
import { useWizardStore } from "@/lib/store"

/**
 * A new demo authorization on every load. A fixed one would trip the server locks: once Step 3
 * (/adelanto) or Paso 3b (/telopresto) used it, the other product refuses it.
 * Same shape the server accepts: letters, digits, `_` and `-`, up to 64.
 */
export function demoAutorizacion(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  return `DEV-DEMO-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

/**
 * Development-only: seed wizard step via ?devStep=0..5 for screenshots / QA.
 * The product comes from the page (the Wizard sets it before this runs): /adelanto?devStep=3 shows
 * the disbursement, /telopresto?devStep=3 the "Solicitar aval" button.
 * /telopresto only: ?devStep=3b (guarantors form) and ?devStep=3c ("en revisión"); on /adelanto
 * they fall back to Step 3.
 * Optional ?empresa=otra seeds the "Otra" company (typed name, phone and address) instead of a listed one.
 * Not used in production builds.
 */
export function DevWizardSeed() {
  const searchParams = useSearchParams()
  const done = useRef(false)

  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return
    const raw = searchParams.get("devStep")
    if (raw === null) return
    if (done.current) return

    const isAvalScreen = raw === "3b" || raw === "3c"
    const onTelopresto = useWizardStore.getState().ruta === "telopresto"
    const avalStage = !onTelopresto ? null : raw === "3b" ? "avales" : raw === "3c" ? "en-revision" : null
    const n = isAvalScreen ? 3 : Number.parseInt(raw, 10)
    if (Number.isNaN(n) || n < 0 || n > 5) return
    done.current = true

    const reset = useWizardStore.getState().reset
    reset()
    useWizardStore.setState({ isLoading: false })

    const demo = {
      phone: "52018854",
      identification: "2987654321010",
      fullName: "María Elena Vásquez Morales",
      email: "maria.vasquez@ejemplo.com",
      nit: "8456123-7",
      startDate: "12-03-2021",
      salary: "5,200.00",
      paymentFrequency: "quincenal" as const,
      autorizacion: demoAutorizacion(),
      idSolicitud: "SOL-PAQ-88421",
      approvedAmount: 3500,
      requestedAmount: 2500,
      empresa: "Empresa Demo, S.A.",
      edad: "34",
      estadoCivil: "Casado/a",
      domicilio: "5a. Av. 12-34, Zona 10, Ciudad de Guatemala",
      hasCommissionIssue: false,
      pagareUrl: "/contrato-adelanto-salario.pdf",
    }

    if (n === 5) {
      useWizardStore.setState({
        step: 5,
        errorMessage:
          "No fue posible procesar tu solicitud en este momento. Por favor intenta nuevamente o contacta a soporte.",
        errorFromStep: 2,
        isLoading: false,
      })
      return
    }

    if (n >= 1) {
      useWizardStore.getState().updateFormData({
        phone: demo.phone,
        identification: demo.identification,
        fullName: demo.fullName,
        email: demo.email,
        nit: demo.nit,
        startDate: demo.startDate,
        salary: demo.salary,
        paymentFrequency: demo.paymentFrequency,
        autorizacion: demo.autorizacion,
        empresa: demo.empresa,
        edad: demo.edad,
        estadoCivil: demo.estadoCivil,
        domicilio: demo.domicilio,
        // /telopresto always types the company (general public); /adelanto only uses listed companies.
        ...(searchParams.get("empresa") === "otra" || useWizardStore.getState().ruta === "telopresto"
          ? {
              empresa: "Comercial Ejemplo, S.A.",
              empresaOtra: true,
              // Prefix 1: not assigned to Guatemalan numbers
              empresaTelefono: "19000002",
              empresaDireccion: "4a. Calle 5-67, Zona 1, Ciudad de Guatemala",
            }
          : {}),
        clientId: "",
        nextAction: "continue",
      })
    }

    if (n >= 3) {
      useWizardStore.getState().updateFormData({
        idSolicitud: demo.idSolicitud,
        approvedAmount: demo.approvedAmount,
        requestedAmount: demo.requestedAmount,
      })
    }

    // Pagaré URL only exists after disbursement (Step 4) in the real flow
    if (n >= 4) {
      useWizardStore.getState().updateFormData({
        pagareUrl: demo.pagareUrl,
      })
    }

    if (avalStage) {
      useWizardStore.getState().setAvalStage(avalStage)
    }

    if (avalStage === "en-revision") {
      useWizardStore.getState().setGuarantorRequest({
        amount: useWizardStore.getState().formData.requestedAmount,
        // 47:52 h left, like the prototype
        expiresAt: new Date(Date.now() + (47 * 60 + 52) * 60_000 + 30_000).toISOString(),
        reused: false,
        open: true,
      })
    }

    useWizardStore.setState({ step: n as 0 | 1 | 2 | 3 | 4 | 5 })
  }, [searchParams])

  return null
}
