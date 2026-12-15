import { describe, it, expect, beforeEach } from "vitest"
import { createAirtableClient } from "@/lib/airtable"
import { APPLICATIONS_TABLE, recordApplication, type Step1Data } from "@/lib/applications"
import { RUTAS, toRuta } from "@/lib/avales/types"
import { createFakeAirtable } from "./avales-fake-airtable"

// Fictitious data only.
const NOW = new Date("2026-12-14T15:00:00.000Z")
const AUTH = "b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4"

const step1: Step1Data = {
  identification: "3000000000303",
  fullName: "Cliente Ficticio Ruta",
  phone: "55550303",
  email: "ruta@example.com",
  nit: "1234567",
  startDate: "15-03-2024",
  salary: "5000",
  paymentFrequency: "mensual",
}

let fake: ReturnType<typeof createFakeAirtable>
const airtable = () => createAirtableClient({ token: "t", baseId: "appTEST0000000000", fetch: fake.fetch })
const rows = () => fake.rows(APPLICATIONS_TABLE)
const writes = () => fake.calls.filter((c) => c.method === "PATCH").map((c) => JSON.parse(c.body!))

beforeEach(() => {
  fake = createFakeAirtable({ now: () => NOW })
})

describe("applications.route: the product the request came through", () => {
  it("the options are exactly the select's: adelanto and telopresto", () => {
    expect(RUTAS).toEqual(["adelanto", "telopresto"])
    expect(toRuta("telopresto")).toBe("telopresto")
    for (const v of ["adelanto", undefined, null, "", "aval", "normal", "TELOPRESTO", 1]) expect(toRuta(v)).toBe("adelanto")
  })

  it("every event that carries the route writes it, without typecast", async () => {
    await recordApplication(AUTH, { step: "paso1", data: step1, client: null }, { airtable: airtable(), route: "telopresto" })
    await recordApplication(AUTH, { step: "otp-enviado" }, { airtable: airtable(), route: "telopresto" })
    await recordApplication(AUTH, { step: "cupo-validado", approvedAmount: 3500, cupoId: "SOL-1" }, { airtable: airtable(), route: "telopresto" })
    await recordApplication(AUTH, { step: "desembolsado", requestedAmount: 1000, commission: 75, code: "0" }, { airtable: airtable(), route: "telopresto" })
    expect(rows()).toHaveLength(1)
    expect(rows()[0].fields).toMatchObject({ route: "telopresto", step: "desembolsado" })
    for (const w of writes()) {
      expect(w.typecast).toBeUndefined()
      expect(w.records[0].fields.route).toBe("telopresto")
    }
  })

  it("adelanto is written as adelanto; an error event carries it too", async () => {
    await recordApplication(AUTH, { step: "error", errorStep: "otp", error: { message: "x" } }, { airtable: airtable(), route: "adelanto" })
    expect(rows()[0].fields).toMatchObject({ route: "adelanto", step: "error" })
  })

  it("without a route the field is not touched (it keeps what an earlier event wrote)", async () => {
    await recordApplication(AUTH, { step: "otp-enviado" }, { airtable: airtable(), route: "telopresto" })
    await recordApplication(AUTH, { step: "cupo-validado" }, { airtable: airtable() })
    expect(writes()[1].records[0].fields).not.toHaveProperty("route")
    expect(rows()[0].fields.route).toBe("telopresto")
  })

  it("a value that is not one of the options is left out instead of failing the write", async () => {
    expect(await recordApplication(AUTH, { step: "otp-enviado" }, { airtable: airtable(), route: "aval" as never })).toBe(true)
    expect(writes()[0].records[0].fields).not.toHaveProperty("route")
    expect(rows()[0].fields.step).toBe("otp-enviado")
  })

  it("old duplicates sharing the authorization: the newest one gets the route by id", async () => {
    fake.seed(APPLICATIONS_TABLE, { authorization: AUTH }, "2026-12-01T00:00:00.000Z")
    const newest = fake.seed(APPLICATIONS_TABLE, { authorization: AUTH }, "2026-12-02T00:00:00.000Z")
    await recordApplication(AUTH, { step: "paso1", data: step1, client: null }, { airtable: airtable(), route: "telopresto" })
    expect(rows().find((r) => r.id === newest.id)?.fields.route).toBe("telopresto")
  })
})
