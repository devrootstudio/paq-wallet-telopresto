/**
 * WhatsApp messages of the guarantor route (contract §8). Server-side only.
 *
 * Sent straight to the WhatsApp Cloud API (Meta Graph API) with Meta-approved templates. The
 * pagaré is not sent here: it keeps going through the pagaré webhook (lib/pagare.ts), which
 * attaches the PDF the same way for both products.
 *
 * Which sender the job gets (`whatsappSender`):
 * - Simulation (test bypass, development/test): simulated, every send succeeds without contacting
 *   anyone, unless WHATSAPP_LIVE_IN_SIMULATION=1 and the Meta variables are set (local tests to your
 *   own numbers only: test requests carry whatever phones were typed in). The invitation's button
 *   then still opens the domain approved in the template, not localhost. Never set it for E2E.
 * - Otherwise, with WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID: the Cloud API.
 * - Otherwise: not configured; nothing is sent, guarantors stay `pending` (no link is issued) and
 *   notices are reported as not sent.
 *
 * Privacy: never log the phone in full, the variables (they hold names and the link token) or
 * the provider response.
 */

export type WhatsAppTemplate =
  /** To the guarantor: guarantor name, applicant name, amount, link token. */
  | "guarantor_invitation"
  /** To the applicant: name. */
  | "request_expired"
  /** To the applicant: name. */
  | "request_rejected"
  /** To the applicant: name (cupo below the amount when releasing). */
  | "request_not_approved"
  /** To the guarantor: name. */
  | "guarantor_thanks"

export interface WhatsAppMessage {
  template: WhatsAppTemplate
  /** 8-digit Guatemalan phone. */
  to: string
  variables: Record<string, string>
}

export type WhatsAppResult = { ok: true; simulated: boolean } | { ok: false; reason: string }

export type WhatsAppSender = ((message: WhatsAppMessage) => Promise<WhatsAppResult>) & {
  /** false when no message can be sent at all: the job then issues no invitation links. */
  ready?: boolean
}

export function maskPhone(phone: string): string {
  return phone.length >= 4 ? `****${phone.slice(-4)}` : "****"
}

/** Simulation only: always succeeds without contacting anyone. */
export const simulatedSender: WhatsAppSender = Object.assign(
  async (message: WhatsAppMessage): Promise<WhatsAppResult> => {
    console.info(`[avales] whatsapp simulated: ${message.template} to ${maskPhone(message.to)}`)
    return { ok: true, simulated: true }
  },
  { ready: true },
)

/** Outside simulation without the Meta variables: never sends, always reports why. */
export const notConfiguredSender: WhatsAppSender = Object.assign(
  async (message: WhatsAppMessage): Promise<WhatsAppResult> => {
    console.warn(`[avales] whatsapp NOT SENT (${message.template}): WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing`)
    return { ok: false, reason: "whatsapp_not_configured" }
  },
  { ready: false },
)

/**
 * The approved Meta template behind each message, and its parameters in template order.
 * The invitation's button holds the fixed link prefix (domain + /telopresto/aval/); only the
 * token travels, so APP_BASE_URL must match the domain approved in that template (deploy check:
 * nothing verifies it at run time). A 2xx means Meta accepted the message, not that it was
 * delivered: a number without WhatsApp is only reported later, through a status webhook.
 */
type Component =
  | { type: "body"; parameters: { type: "text"; text: string }[] }
  | { type: "button"; sub_type: "url"; index: "0"; parameters: { type: "text"; text: string }[] }

interface MetaTemplate {
  name: string
  components: (variables: Record<string, string>) => Component[]
}

const body = (...texts: string[]): Component => ({ type: "body", parameters: texts.map((text) => ({ type: "text", text: param(text) })) })
const nameOnly = (name: string): MetaTemplate => ({ name, components: (v) => [body(v.name ?? "")] })

export const META_TEMPLATES: Record<WhatsAppTemplate, MetaTemplate> = {
  guarantor_invitation: {
    name: "paq_wallet_util_telopresto_invitacion_aval",
    components: (v) => [
      body(v.guarantorName ?? "", v.applicantName ?? "", formatAmount(v.amount ?? "")),
      { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: v.token ?? "" }] },
    ],
  },
  request_rejected: nameOnly("paq_wallet_util_telopresto_solicitud_rechazada"),
  request_expired: nameOnly("paq_wallet_util_telopresto_solicitud_vencida"),
  request_not_approved: nameOnly("paq_wallet_util_telopresto_solicitud_no_aprobada"),
  guarantor_thanks: nameOnly("paq_wallet_util_telopresto_agradecimiento_aval"),
}

/** Meta refuses text parameters with new lines, tabs or more than 4 spaces in a row. */
function param(text: string): string {
  return text.replace(/\s+/g, " ").trim()
}

/** "2500" → "2,500.00" (the template already writes the "Q"). Anything else is sent as is. */
export function formatAmount(amount: string): string {
  const n = Number(amount)
  if (amount.trim() === "" || !Number.isFinite(n)) return amount
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)
}

export interface MetaConfig {
  token: string
  phoneNumberId: string
  /** Graph API version, e.g. "v22.0". */
  apiVersion?: string
  fetch?: typeof fetch
  timeoutMs?: number
}

export function metaRequestBody(message: WhatsAppMessage) {
  const template = META_TEMPLATES[message.template]
  return {
    messaging_product: "whatsapp",
    to: `502${message.to}`,
    type: "template",
    template: { name: template.name, language: { code: "es" }, components: template.components(message.variables) },
  }
}

/** The WhatsApp Cloud API. One POST per message; a 2xx with a message id is a send. */
export function metaSender(config: MetaConfig): WhatsAppSender {
  const doFetch = config.fetch ?? fetch
  const version = config.apiVersion && /^v\d+\.\d+$/.test(config.apiVersion) ? config.apiVersion : "v22.0"
  const url = `https://graph.facebook.com/${version}/${config.phoneNumberId}/messages`
  return Object.assign(
    async (message: WhatsAppMessage): Promise<WhatsAppResult> => {
      if (!/^\d{8}$/.test(message.to)) return { ok: false, reason: "invalid_phone" }
      if (message.template === "guarantor_invitation" && !message.variables.token) return { ok: false, reason: "missing_token" }
      const request = metaRequestBody(message)
      // Meta refuses an empty parameter: fail here, with a clear reason, instead.
      if (request.template.components.some((c) => c.parameters.some((p) => p.text === ""))) return { ok: false, reason: "missing_variable" }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 10_000)
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(request),
          signal: controller.signal,
        })
        const data = (await res.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { code?: number } } | null
        if (res.ok && data?.messages?.[0]?.id) {
          console.info(`[avales] whatsapp sent: ${message.template} to ${maskPhone(message.to)}`)
          return { ok: true, simulated: false }
        }
        // Only the HTTP status and Meta's numeric error code: the body may echo the variables.
        const code = typeof data?.error?.code === "number" ? `_${data.error.code}` : ""
        console.error(`[avales] whatsapp NOT SENT (${message.template}) to ${maskPhone(message.to)}: HTTP ${res.status}${code}`)
        return { ok: false, reason: `meta_http_${res.status}${code}` }
      } catch (error) {
        const reason = error instanceof Error && error.name === "AbortError" ? "meta_timeout" : "meta_network"
        console.error(`[avales] whatsapp NOT SENT (${message.template}) to ${maskPhone(message.to)}: ${reason}`)
        return { ok: false, reason }
      } finally {
        clearTimeout(timer)
      }
    },
    { ready: true },
  )
}

/** The Meta variables, or null when either is missing. */
export function metaConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MetaConfig | null {
  const token = env.WHATSAPP_TOKEN?.trim()
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim()
  if (!token || !phoneNumberId) return null
  return { token, phoneNumberId, apiVersion: env.WHATSAPP_API_VERSION?.trim() || undefined }
}

export function whatsappSender(simulation: boolean, env: NodeJS.ProcessEnv = process.env): WhatsAppSender {
  const config = metaConfigFromEnv(env)
  if (simulation) return config && env.WHATSAPP_LIVE_IN_SIMULATION === "1" ? metaSender(config) : simulatedSender
  return config ? metaSender(config) : notConfiguredSender
}
