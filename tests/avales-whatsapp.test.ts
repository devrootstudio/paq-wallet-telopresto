import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  formatAmount,
  META_TEMPLATES,
  metaConfigFromEnv,
  metaRequestBody,
  metaSender,
  notConfiguredSender,
  simulatedSender,
  whatsappSender,
  type WhatsAppMessage,
} from "@/lib/avales/whatsapp"

// Never contacts Meta: every test passes its own fetch.
const TOKEN = "test-token-not-real"
const PHONE_ID = "100000000000000"

const invitation: WhatsAppMessage = {
  template: "guarantor_invitation",
  to: "55550001",
  variables: { guarantorName: "Aval  Uno\n", applicantName: "Solicitante Ficticio", amount: "2500", token: "tok_ABC-123" },
}

function fakeFetch(status: number, body: unknown) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }))
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(console, "info").mockImplementation(() => {})
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
})

describe("Meta templates", () => {
  it("the invitation sends guarantor, applicant and amount in the body and only the token in the button", () => {
    expect(metaRequestBody(invitation)).toEqual({
      messaging_product: "whatsapp",
      to: "50255550001",
      type: "template",
      template: {
        name: "paq_wallet_util_telopresto_invitacion_aval",
        language: { code: "es" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "Aval Uno" },
              { type: "text", text: "Solicitante Ficticio" },
              { type: "text", text: "2,500.00" },
            ],
          },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "tok_ABC-123" }] },
        ],
      },
    })
  })

  it("applicant notices and the thanks send only the name", () => {
    const names = {
      request_rejected: "paq_wallet_util_telopresto_solicitud_rechazada",
      request_expired: "paq_wallet_util_telopresto_solicitud_vencida",
      request_not_approved: "paq_wallet_util_telopresto_solicitud_no_aprobada",
      guarantor_thanks: "paq_wallet_util_telopresto_agradecimiento_aval",
    } as const
    for (const [template, name] of Object.entries(names) as [keyof typeof names, string][]) {
      const body = metaRequestBody({ template, to: "55559999", variables: { name: "Solicitante Ficticio" } })
      expect(body.template).toEqual({ name, language: { code: "es" }, components: [{ type: "body", parameters: [{ type: "text", text: "Solicitante Ficticio" }] }] })
    }
    expect(Object.keys(META_TEMPLATES).sort()).toEqual(["guarantor_invitation", ...Object.keys(names)].sort())
  })

  it("formats the amount like the template expects (the Q is in the template)", () => {
    expect(formatAmount("2500")).toBe("2,500.00")
    expect(formatAmount("1234.5")).toBe("1,234.50")
    expect(formatAmount("")).toBe("")
    expect(formatAmount("n/a")).toBe("n/a")
  })
})

describe("metaSender", () => {
  it("posts to the Cloud API of the configured number with the bearer token", async () => {
    const fetch = fakeFetch(200, { messages: [{ id: "wamid.X" }] })
    const send = metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, fetch })
    expect(send.ready).toBe(true)
    expect(await send(invitation)).toEqual({ ok: true, simulated: false })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe(`https://graph.facebook.com/v22.0/${PHONE_ID}/messages`)
    expect(init?.method).toBe("POST")
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(String(init?.body))).toEqual(metaRequestBody(invitation))
  })

  it("uses the configured API version", async () => {
    const fetch = fakeFetch(200, { messages: [{ id: "wamid.X" }] })
    await metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, apiVersion: "v23.0", fetch })(invitation)
    expect(fetch.mock.calls[0][0]).toBe(`https://graph.facebook.com/v23.0/${PHONE_ID}/messages`)
  })

  it("reports Meta errors by status and code, and never logs the phone, the variables or the response", async () => {
    const fetch = fakeFetch(400, { error: { code: 132000, message: "Number of parameters does not match Aval Uno tok_ABC-123" } })
    const result = await metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, fetch })(invitation)
    expect(result).toEqual({ ok: false, reason: "meta_http_400_132000" })
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ")
    expect(logged).toContain("****0001")
    for (const secret of ["55550001", "Aval", "Solicitante", "tok_ABC-123", TOKEN, "Number of parameters"]) expect(logged).not.toContain(secret)
  })

  it("a 2xx without a message id is not a send", async () => {
    const result = await metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, fetch: fakeFetch(200, {}) })(invitation)
    expect(result).toEqual({ ok: false, reason: "meta_http_200" })
  })

  it("network errors and timeouts fail the send without throwing", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed")
    })
    expect(await metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, fetch: down })(invitation)).toEqual({ ok: false, reason: "meta_network" })

    const hang = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))),
    )
    expect(await metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, fetch: hang, timeoutMs: 5 })(invitation)).toEqual({ ok: false, reason: "meta_timeout" })
  })

  it("refuses an empty parameter before calling Meta", async () => {
    const fetch = fakeFetch(200, { messages: [{ id: "wamid.X" }] })
    const send = metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, fetch })
    expect(await send({ template: "request_rejected", to: "55559999", variables: { name: "  " } })).toEqual({ ok: false, reason: "missing_variable" })
    expect(await send({ ...invitation, variables: { ...invitation.variables, applicantName: "" } })).toEqual({ ok: false, reason: "missing_variable" })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("ignores a malformed API version", async () => {
    const fetch = fakeFetch(200, { messages: [{ id: "wamid.X" }] })
    await metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, apiVersion: "22/../x", fetch })(invitation)
    expect(fetch.mock.calls[0][0]).toBe(`https://graph.facebook.com/v22.0/${PHONE_ID}/messages`)
  })

  it("refuses a bad phone or an invitation without token before calling Meta", async () => {
    const fetch = fakeFetch(200, { messages: [{ id: "wamid.X" }] })
    const send = metaSender({ token: TOKEN, phoneNumberId: PHONE_ID, fetch })
    expect(await send({ ...invitation, to: "+502 5555" })).toEqual({ ok: false, reason: "invalid_phone" })
    expect(await send({ ...invitation, variables: { ...invitation.variables, token: "" } })).toEqual({ ok: false, reason: "missing_token" })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe("whatsappSender: which sender the job gets", () => {
  const meta = { WHATSAPP_TOKEN: TOKEN, WHATSAPP_PHONE_NUMBER_ID: PHONE_ID } as unknown as NodeJS.ProcessEnv

  it("real runs use Meta when both variables are set, and are not ready otherwise", () => {
    expect(whatsappSender(false, meta)).not.toBe(notConfiguredSender)
    expect(whatsappSender(false, meta).ready).toBe(true)
    expect(whatsappSender(false, {} as NodeJS.ProcessEnv)).toBe(notConfiguredSender)
    expect(whatsappSender(false, { WHATSAPP_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv)).toBe(notConfiguredSender)
    expect(notConfiguredSender.ready).toBe(false)
  })

  it("simulation stays simulated unless WHATSAPP_LIVE_IN_SIMULATION=1 with the Meta variables", () => {
    expect(whatsappSender(true, meta)).toBe(simulatedSender)
    expect(whatsappSender(true, { WHATSAPP_LIVE_IN_SIMULATION: "1" } as unknown as NodeJS.ProcessEnv)).toBe(simulatedSender)
    const live = whatsappSender(true, { ...meta, WHATSAPP_LIVE_IN_SIMULATION: "1" } as NodeJS.ProcessEnv)
    expect(live).not.toBe(simulatedSender)
    expect(live.ready).toBe(true)
  })

  it("reads trimmed variables and the optional API version", () => {
    expect(metaConfigFromEnv({ WHATSAPP_TOKEN: ` ${TOKEN} `, WHATSAPP_PHONE_NUMBER_ID: PHONE_ID, WHATSAPP_API_VERSION: "v23.0" } as unknown as NodeJS.ProcessEnv)).toEqual({
      token: TOKEN,
      phoneNumberId: PHONE_ID,
      apiVersion: "v23.0",
    })
    expect(metaConfigFromEnv({ WHATSAPP_TOKEN: " ", WHATSAPP_PHONE_NUMBER_ID: PHONE_ID } as unknown as NodeJS.ProcessEnv)).toBeNull()
  })

  it("the not-configured sender reports why without sending", async () => {
    expect(await notConfiguredSender(invitation)).toEqual({ ok: false, reason: "whatsapp_not_configured" })
  })
})
