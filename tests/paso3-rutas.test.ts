import { describe, it, expect, vi, beforeEach } from "vitest"
import { isValidElement } from "react"

vi.mock("@/app/actions", () => ({ submitStep3Form: vi.fn() }))
vi.mock("@/app/avales-actions", () => ({ submitGuarantorRequest: vi.fn() }))

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url })
  }),
)
vi.mock("next/navigation", () => ({ redirect, useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }))

import { useWizardStore } from "@/lib/store"
import Wizard, { syncRuta } from "@/components/wizard"
import AdelantoPage from "@/app/adelanto/page"
import TeloprestoPage from "@/app/telopresto/page"
import Root from "@/app/page"
import { adelantoUrl } from "@/app/adelanto/url"
import { demoAutorizacion } from "@/components/dev-wizard-seed"

const s = () => useWizardStore.getState()

beforeEach(() => {
  vi.clearAllMocks()
  s().reset()
  useWizardStore.setState({ ruta: null })
})

describe("one product per URL", () => {
  it("/adelanto and /telopresto render the Wizard with their own product", () => {
    const adelanto = AdelantoPage()
    const telopresto = TeloprestoPage()
    expect(isValidElement(adelanto) && adelanto.type).toBe(Wizard)
    expect((adelanto.props as { ruta: string }).ruta).toBe("adelanto")
    expect(isValidElement(telopresto) && telopresto.type).toBe(Wizard)
    expect((telopresto.props as { ruta: string }).ruta).toBe("telopresto")
  })

  it("the Wizard puts the page's product in the store", () => {
    syncRuta("telopresto", s())
    expect(s().ruta).toBe("telopresto")
    syncRuta("adelanto", s())
    expect(s().ruta).toBe("adelanto")
  })

  it("an attempt of the other product starts over; the same product keeps its progress", () => {
    syncRuta("adelanto", s())
    useWizardStore.setState({ step: 3 })
    s().updateFormData({ autorizacion: "auth-1", requestedAmount: 2500 })

    syncRuta("adelanto", s())
    expect(s()).toMatchObject({ step: 3, ruta: "adelanto" })
    expect(s().formData.autorizacion).toBe("auth-1")

    syncRuta("telopresto", s())
    expect(s()).toMatchObject({ step: 0, ruta: "telopresto", avalStage: null })
    expect(s().formData.autorizacion).toBe("")
  })

  it("starting over after an error keeps the product (reset does not clear it)", () => {
    syncRuta("telopresto", s())
    s().reset()
    expect(s().ruta).toBe("telopresto")
  })
})

describe("dev seed (?devStep=)", () => {
  it("uses a new well-formed authorization on every load, so the locks never block the demo", () => {
    const seen = new Set(Array.from({ length: 50 }, () => demoAutorizacion()))
    expect(seen.size).toBe(50)
    for (const a of seen) expect(a).toMatch(/^DEV-DEMO-[0-9a-f]{16}$/)
  })
})

describe("/ redirects to /adelanto with the same query", () => {
  it("builds the URL with every parameter, repeated ones included", () => {
    expect(adelantoUrl({})).toBe("/adelanto")
    expect(adelantoUrl({ utm_source: "sms", devStep: "3" })).toBe("/adelanto?utm_source=sms&devStep=3")
    expect(adelantoUrl({ tag: ["a", "b"], empty: "", skip: undefined })).toBe("/adelanto?tag=a&tag=b&empty=")
    expect(adelantoUrl({ q: "a b&c" })).toBe("/adelanto?q=a+b%26c")
  })

  it("the root page redirects on the server", async () => {
    await expect(Root({ searchParams: Promise.resolve({ x: "1" }) })).rejects.toThrow("NEXT_REDIRECT")
    expect(redirect).toHaveBeenCalledWith("/adelanto?x=1")
  })
})
