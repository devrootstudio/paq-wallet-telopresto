import { describe, it, expect } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import Step0Phone, { STEP0_TITLE } from "@/components/steps/step-0-phone"
import { metadata as teloprestoMetadata } from "@/app/telopresto/page"

const render = (ruta?: "adelanto" | "telopresto") => renderToStaticMarkup(createElement(Step0Phone, { ruta }))

describe("Paso 0: presentación de cada producto", () => {
  it("/adelanto keeps its original title and no Telopresto copy", () => {
    for (const html of [render("adelanto"), render()]) {
      expect(html).toContain("Aplica a tu adelanto de salario")
      expect(html).not.toContain("Telopresto")
    }
  })

  it("/telopresto shows its own title instead of the original one", () => {
    const html = render("telopresto")
    expect(html).toContain(STEP0_TITLE.telopresto)
    expect(html).not.toContain("Aplica a tu adelanto de salario")
    expect(html).toContain("registrado en PAQ Wallet")
  })

  it("/telopresto has its own tab title", () => {
    expect(teloprestoMetadata.title).toBe("Telopresto")
  })
})
