import type { Metadata } from "next"
import Wizard from "@/components/wizard"

export const metadata: Metadata = {
  title: "Telopresto",
  description: "Solicita tu adelanto de salario con Telopresto",
}

/** /telopresto: the guarantor product (Steps 0–2, then Paso 3b and "en revisión"). */
export default function TeloprestoPage() {
  return <Wizard ruta="telopresto" />
}
