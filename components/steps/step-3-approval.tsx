"use client"

import { useWizardStore } from "@/lib/store"
import { Button } from "@/components/ui/button"
import { useState } from "react"
import { Input } from "@/components/ui/input"
import { ErrorTooltip } from "./step-1-form" // importing ErrorTooltip
import { submitStep3Form } from "@/app/actions"
import type { WizardState } from "@/lib/store"

/**
 * Start of the message submitStep3Form returns when the server could not check whether the
 * authorization has a guarantor request (storage did not answer). Nothing was disbursed and the
 * applicant may try again, so Step 3 stays open instead of going to the error screen.
 */
export const UNVERIFIED_MESSAGE_PREFIX = "No pudimos verificar tu solicitud"

/** true for a failed disbursement the applicant can retry from Step 3 (the server could not check yet). */
export function isRetryableDisbursementError(result: { success: boolean; errorType?: string; error?: string }): boolean {
  return (
    !result.success && result.errorType === "disbursement" && (result.error ?? "").startsWith(UNVERIFIED_MESSAGE_PREFIX)
  )
}

/**
 * /telopresto: "Solicitar aval" opens Step 3b. Never disburses. Returns the error to show, or null.
 */
export function openGuarantorsForm(
  formData: WizardState["formData"],
  setAvalStage: WizardState["setAvalStage"],
): string | null {
  if (!formData.phone || !formData.idSolicitud || !formData.requestedAmount || formData.requestedAmount <= 0) {
    return "Faltan datos necesarios para procesar la solicitud"
  }
  if (!formData.autorizacion) return "Error: número de autorización no encontrado"
  setAvalStage("avales")
  return null
}

/**
 * /adelanto: "Solicítalo ahora" disburses through submitStep3Form. Returns a validation error to show
 * on Step 3 (nothing was sent), or null. When the server could not check the request yet, Step 3
 * stays open with that message (`stepNotice`); any other failure goes to the error screen.
 */
export async function requestDisbursement(
  formData: WizardState["formData"],
  ruta: WizardState["ruta"],
  store: Pick<WizardState, "nextStepAsync" | "updateFormData" | "setLoading" | "setErrorStep" | "setStepNotice">,
  send: typeof submitStep3Form = submitStep3Form,
): Promise<string | null> {
  // Only /adelanto disburses from the browser (the server also refuses requests that have guarantors).
  if (ruta !== "adelanto") return null

  if (!formData.phone || !formData.idSolicitud || !formData.requestedAmount || formData.requestedAmount <= 0) {
    return "Faltan datos necesarios para procesar la solicitud"
  }
  if (!formData.autorizacion) return "Error: número de autorización no encontrado"

  // Commission = requested amount - amount to deposit
  const comision = formData.requestedAmount - formData.disbursementAmount

  store.setStepNotice(null)
  store.setLoading(true)

  try {
    const result = await send({
      phone: formData.phone,
      idSolicitud: formData.idSolicitud,
      monto: formData.requestedAmount,
      comision: comision,
      // Authorization number generated at step 0
      autorizacion: formData.autorizacion,
      identification: formData.identification,
      fullName: formData.fullName,
      email: formData.email,
      empresa: formData.empresa,
      edad: formData.edad,
      estadoCivil: formData.estadoCivil,
      domicilio: formData.domicilio,
      fingerprint: formData.fingerprint,
      screenResolution: formData.screenResolution,
      idiomaBrowser: formData.idiomaBrowser,
      ipInfo: formData.ipInfo,
      otpHash: formData.otpHash,
      comisionPorcentaje: formData.comisionPorcentaje,
      // Only recorded in applications: the server decides with its own lock, not with this value.
      ruta,
    })

    if (result.success) {
      store.updateFormData({
        hasCommissionIssue: result.hasCommissionIssue ?? false,
        pagareUrl: result.pagareUrl || "",
      })
      // Advance to step 4
      await store.nextStepAsync()
    } else if (isRetryableDisbursementError(result)) {
      // Nothing was disbursed: stay in Step 3 with the message and the button enabled.
      store.setLoading(false)
      store.setStepNotice(result.error ?? null)
    } else {
      // Disbursement failed
      store.setLoading(false)
      store.setErrorStep("general", result.error || "Error al ejecutar el desembolso")
    }
  } catch (error) {
    console.error("Error executing disbursement:", error)
    store.setLoading(false)
    store.setErrorStep("general", error instanceof Error ? error.message : "Error desconocido al ejecutar el desembolso")
  }
  return null
}

// Helper function to calculate commission
const calculateCommission = (requestedAmount: number): number => {
  if (requestedAmount <= 0) {
    return 0 // Invalid amount (zero or negative)
  }

  let commission = 0
  const IVA_RATE = 0.12 // 12% IVA

  if (requestedAmount < 100) {
    // For amounts less than Q100, still calculate commission using Q100-Q250 rate
    // Q15.00 + IVA (12%)
    commission = 15 * (1 + IVA_RATE) // 15 * 1.12 = 16.80
  } else if (requestedAmount >= 100 && requestedAmount <= 250) {
    // Q100 - Q250: Q15.00 + IVA (12%)
    commission = 15 * (1 + IVA_RATE) // 15 * 1.12 = 16.80
  } else if (requestedAmount >= 251 && requestedAmount <= 700) {
    // Q251 - Q700: 6.5% + IVA (12%)
    commission = requestedAmount * 0.065 * (1 + IVA_RATE) // requestedAmount * 0.0728
  } else if (requestedAmount >= 701) {
    // Q701 en adelante: 7.5% + IVA (12%)
    commission = requestedAmount * 0.075 * (1 + IVA_RATE) // requestedAmount * 0.084
  }

  return commission
}

// Helper function to calculate disbursement amount
const calculateDisbursementAmount = (requestedAmount: number): number => {
  if (requestedAmount <= 0) {
    return 0 // Invalid amount (zero or negative)
  }

  const commission = calculateCommission(requestedAmount)
  // Disbursement amount = requested amount - commission
  // If amount is less than commission, return 0 (can't disburse negative)
  return Math.max(0, requestedAmount - commission)
}

export default function Step3Approval() {
  const {
    nextStepAsync,
    formData,
    updateFormData,
    setLoading,
    setErrorStep,
    isLoading,
    ruta,
    setAvalStage,
    stepNotice,
    setStepNotice,
  } = useWizardStore()
  const [isEditing, setIsEditing] = useState(false)
  const [editAmount, setEditAmount] = useState("")
  const [error, setError] = useState<string | null>(null) // state for validation error

  const APPROVED_AMOUNT = formData.approvedAmount || 0 // Get approved amount from store

  // The page's product (set by the Wizard on mount). Until then (`null`) the screen stays neutral.
  const isAvalRoute = ruta === "telopresto"
  const isNormalRoute = ruta === "adelanto"

  const handleRequestGuarantors = () => setError(openGuarantorsForm(formData, setAvalStage))

  const handleRequestDisbursement = async () => {
    setError(null)
    const problem = await requestDisbursement(formData, ruta, {
      nextStepAsync,
      updateFormData,
      setLoading,
      setErrorStep,
      setStepNotice,
    })
    if (problem) setError(problem)
  }

  // Calculate amounts for display (use editAmount when editing, otherwise use formData)
  const currentAmount = isEditing
    ? Number.parseFloat(editAmount) || 0
    : formData.requestedAmount || 0
  const currentCommission = calculateCommission(currentAmount)
  const currentDisbursementAmount = calculateDisbursementAmount(currentAmount)

  const handleEditClick = () => {
    setEditAmount(formData.requestedAmount.toString())
    setIsEditing(true)
    setError(null) // reset error on edit start
    setStepNotice(null)
  }

  const handleFocus = () => {
    setEditAmount("")
  }

  const handleBlur = () => {
    if (editAmount.trim() === "") {
      setEditAmount(APPROVED_AMOUNT.toString())
    }
  }

  const handleSaveAmount = () => {
    const amount = Number.parseFloat(editAmount)

    if (isNaN(amount) || amount <= 0) {
      setError("Ingresa un monto válido")
      return
    }

    if (amount < 100) {
      setError("Por favor, ingresa un monto igual o mayor a Q100.")
      return
    }

    if (amount > APPROVED_AMOUNT) {
      setError(`El monto no puede ser mayor a Q${APPROVED_AMOUNT}`)
      return
    }

    updateFormData({ requestedAmount: amount })
    setIsEditing(false)
    setError(null)
  }

  return (
    <div className="w-full max-w-md mx-auto px-4 py-8 flex flex-col justify-center items-center min-h-[60vh] animate-in zoom-in-95 duration-500">
      <div className="bg-paq-yellow rounded-3xl p-8 w-full aspect-square flex flex-col justify-center items-center text-center shadow-xl">
        {!isEditing ? (
          <div className="mb-6">
            {formData.requestedAmount === APPROVED_AMOUNT ? (
              <h2 className="text-2xl md:text-3xl font-bold text-paq-green leading-tight">
                ¡Felicidades! Tienes un adelanto de salario aprobado por un monto de Q{formData.requestedAmount}.
              </h2>
            ) : (
              <h2 className="text-2xl md:text-3xl font-bold text-paq-green leading-tight">
                Tu monto aprobado es Q{APPROVED_AMOUNT} pero estás solicitando Q{formData.requestedAmount}.
              </h2>
            )}
          </div>
        ) : (
          <div className="w-full mb-6 space-y-4">
            <h2 className="text-xl font-bold text-paq-green">Edita tu monto:</h2>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-paq-green font-bold text-lg">Q</span>
              <Input
                type="number"
                min="0"
                step="1"
                value={editAmount}
                onChange={(e) => {
                  const value = e.target.value
                  // Prevent negative numbers and decimals - only allow integers
                  if (value === "" || (!isNaN(Number.parseInt(value)) && Number.parseInt(value) >= 0 && !value.includes("."))) {
                    setEditAmount(value)
                    setError(null) // clear error on type
                  }
                }}
                onFocus={handleFocus} // Added focus handler
                onBlur={handleBlur} // Added blur handler
                className={`text-center text-2xl font-bold text-paq-green border-paq-green bg-white/50 h-14 pl-8 ${error ? "border-red-500 focus-visible:ring-red-500" : ""}`}
              />
              {error && <ErrorTooltip message={error} />}
            </div>
          </div>
        )}

        <div className="w-full px-4 mb-4 mt-4 space-y-2">
              <div className="text-xs text-paq-green/80 text-left leading-relaxed space-y-1">
                <p>
                  • Monto a solicitar: <span className="font-semibold">Q{currentAmount.toFixed(2)}</span>
                </p>
                <p>
                  • Comisión a cobrar: <span className="font-semibold">Q{currentCommission.toFixed(2)}</span>
                </p>
                <p>
                  • Monto a depositar: <span className="font-semibold">Q{currentDisbursementAmount.toFixed(2)}</span>
                </p>
                <p className="mt-2">
                  • El adelanto se debitará en tu próxima nómina
                </p>
              </div>
              {!isEditing && isNormalRoute && (
                <p className="text-xs text-paq-green/70 text-left leading-relaxed italic mt-2">
                  • <span className="font-semibold">Importante:</span> Al presionar <span className="font-semibold">"Solicítalo ahora"</span> se depositará automáticamente el adelanto solicitado.
                </p>
              )}
              {!isEditing && isAvalRoute && (
                <p className="text-xs text-paq-green/70 text-left leading-relaxed italic mt-2">
                  • <span className="font-semibold">Importante:</span> Al presionar <span className="font-semibold">"Solicitar aval"</span> ingresarás 3 referencias personales. El depósito se realiza cuando al menos 2 de ellas avalen tu solicitud.
                </p>
              )}
        </div>

        {!isEditing && ruta !== null && (error ?? stepNotice) && (
          <p role="alert" className="w-full px-4 mb-2 text-xs font-semibold text-red-700 text-left">
            {error ?? stepNotice}
          </p>
        )}

        <div className="flex flex-col gap-3 w-full mt-2">
          {!isEditing ? (
            <>
              {ruta === null ? (
                <Button variant="paqDark" className="rounded-full w-full text-sm h-12" disabled>
                  Cargando...
                </Button>
              ) : isAvalRoute ? (
                <Button
                  onClick={handleRequestGuarantors}
                  variant="paqDark"
                  className="rounded-full w-full text-sm h-12"
                  disabled={isLoading}
                >
                  Solicitar aval
                </Button>
              ) : (
                <Button
                  onClick={handleRequestDisbursement}
                  variant="paqDark"
                  className="rounded-full w-full text-sm h-12"
                  disabled={isLoading}
                >
                  {isLoading ? "PROCESANDO..." : "Solicítalo ahora"}
                </Button>
              )}

              <Button
                onClick={handleEditClick}
                variant="paqDark"
                className="rounded-full w-full text-sm h-12 bg-paq-green/80 hover:bg-paq-green/90"
              >
                Editar monto
              </Button>
            </>
          ) : (
            <Button onClick={handleSaveAmount} variant="paqDark" className="rounded-full w-full text-sm h-12">
              Guardar nuevo monto
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
