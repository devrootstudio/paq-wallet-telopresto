"use client"

import { Suspense, useLayoutEffect } from "react"
import { useWizardStore, type WizardState } from "@/lib/store"
import type { Ruta } from "@/lib/avales/types"
import { Spinner } from "@/components/ui/spinner"
import Step0Phone from "@/components/steps/step-0-phone"
import Step1Form from "@/components/steps/step-1-form"
import Step2Phone from "@/components/steps/step-2-phone"
import Step3Approval from "@/components/steps/step-3-approval"
import Step3bAvales from "@/components/steps/step-3b-avales"
import Step3cEnRevision from "@/components/steps/step-3c-en-revision"
import Step4Success from "@/components/steps/step-4-success"
import Step5Error from "@/components/steps/step-5-error"
import { DevWizardSeed } from "@/components/dev-wizard-seed"
import { ClientInfoCollector } from "@/components/client-info-collector"

/**
 * Puts the page's product in the store. If the store still holds an attempt of the other product
 * (client-side navigation between /adelanto and /telopresto), the wizard starts over first.
 */
export function syncRuta(ruta: Ruta, store: Pick<WizardState, "ruta" | "reset" | "setRuta">): void {
  if (store.ruta === ruta) return
  if (store.ruta !== null) store.reset()
  store.setRuta(ruta)
}

function WizardSteps({ pageRuta }: { pageRuta: Ruta }) {
  const { step, isLoading, avalStage, ruta } = useWizardStore()
  // 3b and "en revisión" only exist in /telopresto (a late answer of the other product never shows them).
  const onTelopresto = ruta === "telopresto"

  const renderStep = () => {
    switch (step) {
      case 0:
        // The page's product (not the store), so the server HTML already shows the right intro.
        return <Step0Phone ruta={pageRuta} />
      case 1:
        return <Step1Form />
      case 2:
        return <Step2Phone />
      case 3:
        // /telopresto: Step 3b (guarantors) and the "en revisión" screen live inside Step 3.
        if (onTelopresto && avalStage === "avales") return <Step3bAvales />
        if (onTelopresto && avalStage === "en-revision") return <Step3cEnRevision />
        return <Step3Approval />
      case 4:
        return <Step4Success />
      case 5:
        return <Step5Error />
      default:
        return <Step0Phone ruta={pageRuta} />
    }
  }

  return (
    <>
      {process.env.NEXT_PUBLIC_TEST_MODE === "true" && (
        <div className="fixed top-0 left-0 right-0 z-50 bg-amber-400 text-amber-950 text-xs font-bold text-center py-1 tracking-widest uppercase select-none">
          ⚠ Modo Test · Bypass Activo · No usar en producción
        </div>
      )}
      <main className="min-h-screen w-full flex flex-col items-center justify-center bg-paq-green relative overflow-hidden">
        <div className="w-full max-w-lg relative z-10 flex justify-center">{isLoading ? <Spinner /> : renderStep()}</div>
      </main>
    </>
  )
}

/**
 * The application wizard of one product: `/adelanto` (Steps 0–3, disbursement in Step 3) or
 * `/telopresto` (Steps 0–2, then Paso 3b and "en revisión"). The product comes only from the page.
 */
export default function Wizard({ ruta }: { ruta: Ruta }) {
  // Layout effect: runs before any passive effect (DevWizardSeed), so they already see the route.
  useLayoutEffect(() => {
    syncRuta(ruta, useWizardStore.getState())
  }, [ruta])

  return (
    <>
      <Suspense fallback={null}>
        <ClientInfoCollector />
      </Suspense>
      {process.env.NODE_ENV === "development" && (
        <Suspense fallback={null}>
          <DevWizardSeed />
        </Suspense>
      )}
      <WizardSteps pageRuta={ruta} />
    </>
  )
}
