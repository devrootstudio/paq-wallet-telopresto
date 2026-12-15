"use server"

import {
  queryClient,
  sendTokenTyc,
  validateTokenTyc,
  validateCupo,
  registerClient,
  editClient,
  type QueryClientResponse,
} from "@/lib/soap-client"
import { recordApplication, type Step1Snapshot } from "@/lib/applications"
import { validateSecurityToken } from "@/lib/security-token"
import { createHash } from "crypto"
import { generarPagare } from "@/lib/pagare"
import { releaseRequest } from "@/lib/release"
import { checkStep3Disbursement } from "@/lib/avales/disbursement-lock"
import { STEP3_LOCK_MESSAGES, toRuta, type Ruta } from "@/lib/avales/types"

const ENABLE_TEST_BYPASS = process.env.ENABLE_TEST_BYPASS === "true" || process.env.ENABLE_TEST_BYPASS === "1"

const TEST_APPROVED_AMOUNT = Number.parseInt(process.env.TEST_APPROVED_AMOUNT || "3500", 10)
const TEST_ID_SOLICITUD = process.env.TEST_ID_SOLICITUD || "TEST-001"
const TEST_TOKEN = process.env.TEST_TOKEN || "222222"

/**
 * Validates security token for Server Actions
 * This prevents external requests from calling Server Actions directly
 * Only requests with a valid security token (obtained from the client-side) are allowed
 * @param providedToken - Optional token provided in the request (for additional validation)
 * @returns true if request is allowed, false otherwise
 */
async function validateRequestSecurity(providedToken?: string): Promise<boolean> {
  try {
    // Validate the security token (from httpOnly cookie or provided token)
    const isValid = await validateSecurityToken(providedToken)
    
    if (!isValid) {
      console.error("🚫 Security: Invalid or missing security token")
      console.error("   Request blocked - Only client-side requests are allowed")
      return false
    }
    
    return true
  } catch (error) {
    console.error("❌ Security: Error validating request security:", error)
    return false
  }
}

interface Step0FormData {
  phone: string
  autorizacion?: string // Authorization number for end-to-end tracking
}

interface Step1FormData {
  identification: string
  fullName: string
  phone: string
  email: string
  nit: string
  startDate: string
  salary: string
  paymentFrequency: string
  empresa?: string
  empresaOtra?: boolean // "Otra": company typed by hand (empresa holds its name)
  empresaTelefono?: string // Only with empresaOtra
  empresaDireccion?: string // Only with empresaOtra
  edad?: string
  estadoCivil?: string
  domicilio?: string
  autorizacion?: string // Authorization number for end-to-end tracking
  nextAction?: "create" | "edit" | "continue" // Indicates if we should create, edit or just continue
  clientId?: string // Client ID if editing
  ruta?: Ruta // Product the applicant entered through (/adelanto or /telopresto); only recorded in applications. Default adelanto
}

interface ServerActionResponse {
  success: boolean
  error?: string
  errorType?: "token" | "cupo" | "general" | "phone_number" | "disbursement" // Distinguish error types for step2
  approvedAmount?: number
  idSolicitud?: string
  skipStep2?: boolean // Indicates that step 2 (OTP) should be skipped
  hasCommissionIssue?: boolean // Indicates code 34: disbursement successful but commission collection had issues
  clientId?: string // Client ID from system - used to determine if we should edit or create profile
  clientData?: {
    identification?: string
    fullName?: string
    phone?: string
    email?: string
    nit?: string
    startDate?: string
    salary?: string
    paymentFrequency?: string
  }
  otpHash?: string
  comisionPorcentaje?: number
  pagareUrl?: string
}

/**
 * Server action for step 0: Validate phone number
 * @param data - Phone number to validate
 * @returns Response indicating if phone is registered
 */
export async function submitStep0Form(data: Step0FormData): Promise<ServerActionResponse> {
  // Validate security token (only client-side requests allowed)
  const isValid = await validateRequestSecurity()
  if (!isValid) {
    return {
      success: false,
      error: "Unauthorized request",
      errorType: "general",
    }
  }

  console.log("=== STEP 0 PHONE VALIDATION ===")
  console.log("Timestamp:", new Date().toISOString())
  console.log("Phone:", data.phone)
  console.log("===============================")

  try {
    // Validate input
    if (!data.phone) {
      return {
        success: false,
        error: "Phone number is required",
        errorType: "phone_number",
      }
    }

    const cleanPhone = data.phone.replace(/\s/g, "")
    if (cleanPhone.length !== 8) {
      return {
        success: false,
        error: "Phone number must have 8 digits",
        errorType: "phone_number",
      }
    }

    // TEST MODE: Bypass for test phone number
    if (ENABLE_TEST_BYPASS) {
      console.log("🧪 TEST MODE: Bypass activated for test phone number")
      console.log(`   Phone: ${cleanPhone}`)
      console.log("   Returning mock client data to allow progression to step 1")

      // Return mock client data that will allow progression to step 1
      // Client data is incomplete so user must fill form manually
      const mockClientData = {
        identification: "",
        fullName: "",
        phone: cleanPhone,
        email: "",
        nit: "",
        startDate: "",
        salary: "",
        paymentFrequency: "",
      }

      return {
        success: true,
        clientData: mockClientData,
      }
    }

    // Query if client is registered by phone number
    console.log("🔍 Querying client in system...")
    console.log(`   Phone: ${cleanPhone}`)

    let clientResponse: QueryClientResponse | null = null

    try {
      clientResponse = await queryClient(cleanPhone)
    } catch (error) {
      console.error("❌ Error querying client:", error)
      return {
        success: false,
        error: error instanceof Error ? error.message : "Error querying service. Please try again later.",
        errorType: "phone_number",
      }
    }

    // Check if query was successful
    // Code 0 = success, Code 5 = client exists but profile incomplete (also treat as success)
    const returnCode = clientResponse.returnCode
    const isSuccessful = returnCode === 0 || returnCode === "0" || returnCode === 5 || returnCode === "5"

    if (!isSuccessful) {
      // Client not registered or error in query
      const errorMessage = clientResponse.message || "Phone number is not registered in the system"
      console.error("❌ Client not found or query error:")
      console.error(`   Code: ${returnCode}`)
      console.error(`   Message: ${errorMessage}`)

      return {
        success: false,
        error: errorMessage,
        errorType: "phone_number",
      }
    }

    // Client found - phone is valid
    const isCode5 = returnCode === 5 || returnCode === "5"
    
    if (isCode5) {
      console.log("⚠️ Code 5: Client found but profile is incomplete")
      console.log(`   Code: ${returnCode}`)
      console.log(`   Message: ${clientResponse.message}`)
      console.log("   Creating clean structure to redirect to step 1")
      
      // Code 5: clientData will be undefined, but try to extract clientId if available
      const clientData = clientResponse.client
      let clientId = ""
      if (clientData && typeof clientData === "object" && clientData.id) {
        clientId = clientData.id
        console.log(`   Client ID found: ${clientId}`)
      }
      
      // Code 5: create clean structure for step 1
      const mappedClientData: ServerActionResponse["clientData"] = {
        phone: cleanPhone,
        identification: "",
        fullName: "",
        email: "",
        nit: "",
        startDate: "",
        salary: "",
        paymentFrequency: "",
      }
      
      return {
        success: true,
        clientId: clientId,
        clientData: mappedClientData,
      }
    }
    
    console.log("✅ Client found in system")
    console.log(`   Code: ${returnCode}`)
    console.log(`   Message: ${clientResponse.message}`)

    // Extract client data to pre-fill form (only for code 0)
    const clientData = clientResponse.client
    let mappedClientData: ServerActionResponse["clientData"] | undefined = undefined

    if (clientData && typeof clientData === "object") {
      console.log("📋 Client Data:")
      console.log(`   ID: ${clientData.id || "N/A"}`)
      console.log(`   Status: ${clientData.status || "N/A"}`)
      console.log(`   Name: ${clientData.fullName || "N/A"}`)
      console.log(`   Phone: ${clientData.phone || "N/A"}`)
      console.log(`   Email: ${clientData.email || "N/A"}`)
      console.log(`   NIT: ${clientData.nit || "N/A"}`)
      console.log(`   Start Date: ${clientData.startDate || "N/A"}`)
      console.log(`   Salary: ${clientData.monthlySalary || "N/A"}`)
      console.log(`   Payment Frequency: ${clientData.paymentFrequency || "N/A"}`)

      // Helper function to convert date from ISO format to dd-mm-yyyy
      const formatDateToDDMMYYYY = (dateString: string | undefined): string => {
        if (!dateString) return ""
        try {
          // Handle ISO format: "2025-11-05T13:25:41.307" or "2025-11-05"
          const date = new Date(dateString)
          if (isNaN(date.getTime())) return ""

          const day = String(date.getDate()).padStart(2, "0")
          const month = String(date.getMonth() + 1).padStart(2, "0")
          const year = date.getFullYear()

          return `${day}-${month}-${year}`
        } catch (error) {
          console.error("Error formatting date:", error)
          return ""
        }
      }

      // Helper function to convert payment frequency code to form value
      const normalizePaymentFrequency = (frequency: string | undefined): string => {
        if (!frequency) return ""
        const normalized = frequency.toUpperCase()
        if (normalized === "M") return "mensual"
        if (normalized === "Q") return "quincenal"
        if (normalized === "S") return "semanal"
        return frequency.toLowerCase() // Return as-is if not recognized
      }

      // Map client data to form format
      mappedClientData = {
        identification: clientData.identificationNumber || "",
        fullName: clientData.fullName || "",
        phone: clientData.phone || cleanPhone,
        email: clientData.email || "",
        nit: clientData.nit || "",
        startDate: formatDateToDDMMYYYY(clientData.startDate),
        salary: clientData.monthlySalary || "",
        paymentFrequency: normalizePaymentFrequency(clientData.paymentFrequency),
      }
    }

    // Extract clientId if available
    const clientId = clientData && typeof clientData === "object" && clientData.id ? clientData.id : ""

    return {
      success: true,
      clientId: clientId,
      clientData: mappedClientData,
    }
  } catch (error) {
    console.error("❌ Error in submitStep0Form:", error)
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error processing phone validation",
      errorType: "general",
    }
  }
}

export async function submitStep1Form(data: Step1FormData): Promise<ServerActionResponse> {
  const route = toRuta(data.ruta)
  // Validate security token (only client-side requests allowed)
  const isValid = await validateRequestSecurity()
  if (!isValid) {
    return {
      success: false,
      error: "Unauthorized request",
      errorType: "general",
    }
  }

  // Server log with all received fields
  console.log("=== STEP 1 FORM SUBMISSION ===")
  console.log("Timestamp:", new Date().toISOString())
  console.log("Form Data:", JSON.stringify(data, null, 2))
  console.log("===============================")

  try {
    // Additional server-side validation
    if (!data.identification || !data.fullName || !data.phone || !data.email || !data.nit || !data.startDate || !data.salary || !data.paymentFrequency) {
      return {
        success: false,
        error: "All fields are required",
        errorType: "general", // Step1 errors stay in step1
      }
    }

    const cleanPhone = data.phone.replace(/\s/g, "")

    // TEST MODE: Bypass for test phone number
    if (ENABLE_TEST_BYPASS) {
      console.log("🧪 TEST MODE: Bypass activated for test phone number")
      console.log(`   Phone: ${cleanPhone}`)
      console.log("   Skipping client validation and OTP sending")
      console.log("   Recording mock client data in applications")

      // Mock client response, recorded in applications
      const mockClientResponse: QueryClientResponse = {
        returnCode: 0,
        message: "TEST MODE: Mock client validation",
        client: {
          id: "TEST-001",
          status: "ACTIVE",
          identificationNumber: data.identification,
          fullName: data.fullName,
          phone: cleanPhone,
          email: data.email,
          nit: data.nit,
          startDate: data.startDate,
          monthlySalary: data.salary,
          paymentFrequency: data.paymentFrequency,
        },
      }

      await recordApplication(data.autorizacion, { step: "paso1", data, client: mockClientResponse }, { test: ENABLE_TEST_BYPASS, route })

      // Return success to proceed to step 2 (OTP)
      console.log("✅ TEST MODE: Step 1 completed, proceeding to step 2")
      return {
        success: true,
        skipStep2: false, // Go to step 2 for OTP
      }
    }

    // Step 1 data to resend with the next event of this request if the Step 1 record write fails.
    let step1Backup: Step1Snapshot | undefined

    // STEP 1: Create or Edit client based on nextAction (when specified)
    const nextAction = data.nextAction
    const salaryNumber =
      typeof data.salary === "string"
        ? Number.parseFloat(data.salary.replace(/,/g, "")) || 0
        : Number(data.salary) || 0

    // Only mutate client when nextAction is explicitly "create" or "edit"
    if (nextAction === "create" || nextAction === "edit") {
      console.log(`🔄 ${nextAction === "edit" ? "Editing" : "Creating"} client...`)
      console.log(`   Phone: ${cleanPhone}`)
      console.log(`   Action: ${nextAction}`)

      let createEditResponse

      try {
        if (nextAction === "edit") {
          // Edit existing client
          console.log("✏️ Editing existing client...")
          createEditResponse = await editClient(
            data.identification,
            data.fullName,
            cleanPhone,
            data.email,
            data.nit,
            salaryNumber,
            data.paymentFrequency,
            "A", // Status: A = Alta (active)
          )
        } else {
          // Create new client
          console.log("➕ Creating new client...")
          createEditResponse = await registerClient(
            data.identification,
            data.fullName,
            cleanPhone,
            data.email,
            data.nit,
            salaryNumber,
            data.paymentFrequency,
          )
        }
      } catch (error) {
        console.error(`❌ Error ${nextAction === "edit" ? "editing" : "creating"} client:`, error)
        await recordApplication(
          data.autorizacion,
          {
            step: "paso1",
            data,
            client: null,
            error: { message: error instanceof Error ? error.message : `Error ${nextAction === "edit" ? "editing" : "creating"} client` },
          },
          { test: ENABLE_TEST_BYPASS, route },
        )
        return {
          success: false,
          error: error instanceof Error ? error.message : `Error ${nextAction === "edit" ? "editing" : "creating"} client. Please try again later.`,
          errorType: "general",
        }
      }

      // Check if create/edit was successful
      const returnCode = createEditResponse.returnCode
      const isSuccessful = returnCode === 0 || returnCode === "0"

      if (!isSuccessful) {
        const errorMessage = createEditResponse.message || `Error ${nextAction === "edit" ? "editing" : "creating"} client`
        console.error(`❌ Client ${nextAction} failed:`)
        console.error(`   Code: ${returnCode}`)
        console.error(`   Message: ${errorMessage}`)

        await recordApplication(
          data.autorizacion,
          { step: "paso1", data, client: null, error: { message: errorMessage, code: returnCode } },
          { test: ENABLE_TEST_BYPASS, route },
        )

        return {
          success: false,
          error: errorMessage,
          errorType: "general",
        }
      }

      // Client created/edited successfully
      console.log(`✅ Client ${nextAction === "edit" ? "edited" : "created"} successfully`)
      console.log(`   Code: ${returnCode}`)
      console.log(`   Message: ${createEditResponse.message}`)
      if (nextAction === "create" && "idCliente" in createEditResponse) {
        console.log(`   Client ID: ${createEditResponse.idCliente || "N/A"}`)
      }

      // Mock QueryClientResponse for the applications record (ws-* columns)
      const mockClientResponse: QueryClientResponse = {
        returnCode: 0,
        message: createEditResponse.message,
        client: {
          id: nextAction === "create" && "idCliente" in createEditResponse ? String(createEditResponse.idCliente || "") : data.clientId || "",
          status: "ACTIVE",
          identificationNumber: data.identification,
          fullName: data.fullName,
          phone: cleanPhone,
          email: data.email,
          nit: data.nit,
          startDate: data.startDate,
          monthlySalary: data.salary,
          paymentFrequency: data.paymentFrequency,
        },
      }

      // Record Step 1 with the successful client create/edit
      // If this write fails, the next event of this request carries the Step 1 data again.
      step1Backup = (await recordApplication(data.autorizacion, { step: "paso1", data, client: mockClientResponse }, { test: ENABLE_TEST_BYPASS, route }))
        ? undefined
        : { data, client: mockClientResponse }
    } else {
      // Default / continue behaviour: do NOT call Registra_Cliente/Edita_Cliente, just pass the data through
      console.log("ℹ️ nextAction is not create/edit (undefined or \"continue\"), skipping client create/edit and passing data through")

      const mockClientResponse: QueryClientResponse = {
        returnCode: 0,
        message: "Client create/edit bypassed",
        client: {
          id: data.clientId || "",
          status: "A",
          identificationNumber: data.identification,
          fullName: data.fullName,
          phone: cleanPhone,
          email: data.email,
          nit: data.nit,
          startDate: data.startDate,
          monthlySalary: data.salary,
          paymentFrequency: data.paymentFrequency,
        },
      }

      step1Backup = (await recordApplication(data.autorizacion, { step: "paso1", data, client: mockClientResponse }, { test: ENABLE_TEST_BYPASS, route }))
        ? undefined
        : { data, client: mockClientResponse }
    }

    // Send OTP token to client's phone for step 2 validation (common flow)
    console.log("📱 Sending OTP token to client's phone...")
    try {
      // TEST MODE: Bypass token sending for test phone number
      if (ENABLE_TEST_BYPASS) {
        console.log("🧪 TEST MODE: Bypass token sending for test phone number")
        console.log(`   Phone: ${cleanPhone}`)
        console.log(`   Test Token: ${TEST_TOKEN}`)
        console.log("   ✅ TEST MODE: Token sending bypassed, proceed to step 2")
        // Continue to step 2 without sending actual token
        // Return success to proceed to step 2 (OTP input)
        return {
          success: true,
        }
      }

      // Normal flow: Send token via SOAP service
      const tokenResponse = await sendTokenTyc(data.phone)
      const tokenReturnCode = tokenResponse.returnCode
      const tokenSuccess = tokenReturnCode === 0 ||
        tokenReturnCode === "0" ||
        tokenReturnCode === 24 ||
        tokenReturnCode === "24"

      if (!tokenSuccess) {
        // OTP sending failed - go to fallback with error message (and code for clarity)
        const baseMessage = tokenResponse.message || "Error al enviar el SMS al cliente."
        const errorMessage =
          tokenReturnCode !== undefined && tokenReturnCode !== null && tokenReturnCode !== ""
            ? `${baseMessage} (Código ${tokenReturnCode})`
            : baseMessage
        console.error("❌ Error sending OTP token:")
        console.error(`   Code: ${tokenReturnCode}`)
        console.error(`   Message: ${errorMessage}`)
        await recordApplication(
          data.autorizacion,
          { step: "error", errorStep: "otp", error: { message: baseMessage, code: tokenReturnCode }, step1: step1Backup },
          { test: ENABLE_TEST_BYPASS, route },
        )
        return {
          success: false,
          error: errorMessage,
          errorType: "token",
        }
      }

      // Check if code is 24 (client already accepted terms and conditions)
      const isCode24 = tokenReturnCode === 24 || tokenReturnCode === "24"
      
      if (isCode24) {
        console.log("✅ Client already accepted terms and conditions (Code 24)")
        console.log(`   Message: ${tokenResponse.message}`)
        console.log("⏭️ Skipping OTP validation, proceeding directly to cupo validation...")

        // Validate cupo (credit limit) directly
        console.log("💰 Validating credit limit (cupo)...")
        console.log(`   Phone: ${data.phone}`)

        let cupoResponse
        try {
          cupoResponse = await validateCupo(data.phone)
        } catch (error) {
          console.error("❌ Error validating cupo:", error)
          await recordApplication(
            data.autorizacion,
            { step: "error", errorStep: "cupo", error: { message: error instanceof Error ? error.message : "Error validating credit limit" }, step1: step1Backup },
            { test: ENABLE_TEST_BYPASS, route },
          )
          return {
            success: false,
            error: error instanceof Error ? error.message : "Error validating credit limit. Please try again later.",
            errorType: "cupo",
          }
        }

        // Check if cupo validation was successful
        const cupoReturnCode = cupoResponse.returnCode
        const cupoIsSuccessful = cupoReturnCode === 0 || cupoReturnCode === "0"

        if (!cupoIsSuccessful) {
          // Cupo validation failed
          const errorMessage = cupoResponse.message || "Error validating credit limit"
          console.error("❌ Cupo validation failed:")
          console.error(`   Code: ${cupoReturnCode}`)
          console.error(`   Message: ${errorMessage}`)

          await recordApplication(
            data.autorizacion,
            { step: "error", errorStep: "cupo", error: { message: errorMessage, code: cupoReturnCode }, step1: step1Backup },
            { test: ENABLE_TEST_BYPASS, route },
          )

          return {
            success: false,
            error: errorMessage,
            errorType: "cupo",
          }
        }

        // Cupo validated successfully
        console.log("✅ Credit limit validated successfully")
        console.log(`   Code: ${cupoReturnCode}`)
        console.log(`   Message: ${cupoResponse.message}`)
        console.log(`   Approved Amount: Q${cupoResponse.cupoAutorizado || "N/A"}`)
        console.log(`   Request ID: ${cupoResponse.idSolicitud || "N/A"}`)

        await recordApplication(
          data.autorizacion,
          { step: "cupo-validado", approvedAmount: cupoResponse.cupoAutorizado, cupoId: cupoResponse.idSolicitud, step1: step1Backup },
          { test: ENABLE_TEST_BYPASS, route },
        )

        // Return success with approved amount and skipStep2 flag
        return {
          success: true,
          approvedAmount: cupoResponse.cupoAutorizado,
          idSolicitud: cupoResponse.idSolicitud,
          skipStep2: true, // Skip OTP step and go directly to step 3
          otpHash: "", // Code 24: T&C previously accepted, OTP not used in this flow
          comisionPorcentaje: cupoResponse.porcComision ?? 0,
        }
      }

      // Code 0: OTP token sent successfully, proceed to step 2
      console.log("✅ OTP token sent successfully")
      console.log(`   Message: ${tokenResponse.message}`)
      await recordApplication(data.autorizacion, { step: "otp-enviado", step1: step1Backup }, { test: ENABLE_TEST_BYPASS, route })
    } catch (error) {
      // OTP sending failed - go to fallback
      console.error("❌ Error sending OTP token:", error)
      const errorMessage = error instanceof Error ? error.message : "Error al enviar el SMS. Por favor intenta de nuevo."
      await recordApplication(data.autorizacion, { step: "error", errorStep: "otp", error: { message: errorMessage }, step1: step1Backup }, { test: ENABLE_TEST_BYPASS, route })
      return {
        success: false,
        error: errorMessage,
        errorType: "token",
      }
    }

    // If everything is ok, return success (normal flow: go to step 2)
    console.log("✅ Form processed successfully")
    return {
      success: true,
    }
  } catch (error) {
    console.error("❌ Error in submitStep1Form:", error)
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error processing form",
      errorType: "general", // Step1 errors stay in step1
    }
  }
}

interface Step2FormData {
  phone: string
  token: string
  autorizacion?: string // Authorization number for end-to-end tracking
  ruta?: Ruta // Product the applicant entered through; only recorded in applications. Default adelanto
}

/**
 * Server action to resend OTP token via SMS
 * @param phone - Client phone number (8 digits)
 * @returns Response indicating success or failure
 */
export async function resendToken(phone: string): Promise<ServerActionResponse> {
  // Validate security token (only client-side requests allowed)
  const isValid = await validateRequestSecurity()
  if (!isValid) {
    return {
      success: false,
      error: "Unauthorized request",
      errorType: "general",
    }
  }

  console.log("=== RESEND TOKEN ===")
  console.log("Timestamp:", new Date().toISOString())
  console.log("Phone:", phone)
  console.log("===============================")

  try {
    // Validate phone
    const cleanPhone = phone.replace(/\s/g, "")
    if (!cleanPhone || cleanPhone.length !== 8) {
      return {
        success: false,
        error: "Phone number must have 8 digits",
        errorType: "general",
      }
    }

    // TEST MODE: Bypass for test phone number
    if (ENABLE_TEST_BYPASS) {
      console.log("🧪 TEST MODE: Bypass OTP resend for test phone number")
      console.log(`   Phone: ${cleanPhone}`)
      console.log("   ✅ TEST MODE: OTP resend bypassed successfully")
      return {
        success: true,
      }
    }

    // Send OTP token to client's phone
    console.log("📱 Resending OTP token to client's phone...")
    console.log(`   Phone: ${cleanPhone}`)

    try {
      const tokenResponse = await sendTokenTyc(cleanPhone)
      const tokenReturnCode = tokenResponse.returnCode
      const tokenSuccess = tokenReturnCode === 0 || tokenReturnCode === "0"

      if (tokenSuccess) {
        console.log("✅ OTP token resent successfully")
        console.log(`   Message: ${tokenResponse.message}`)
        return {
          success: true,
        }
      } else {
        console.error("❌ Error resending OTP token:")
        console.error(`   Code: ${tokenReturnCode}`)
        console.error(`   Message: ${tokenResponse.message}`)
        return {
          success: false,
          error: tokenResponse.message || "Failed to resend OTP token.",
          errorType: "token", // Resend errors go to fallback
        }
      }
    } catch (error) {
      console.error("❌ Error resending OTP token:", error)
      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error resending OTP token",
        errorType: "token", // Resend errors go to fallback
      }
    }
  } catch (error) {
    console.error("❌ Error in resendToken:", error)
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error processing token resend",
      errorType: "cupo", // Resend errors go to fallback
    }
  }
}

export async function submitStep2Form(data: Step2FormData): Promise<ServerActionResponse> {
  const route = toRuta(data.ruta)
  // Validate security token (only client-side requests allowed)
  const isValid = await validateRequestSecurity()
  if (!isValid) {
    return {
      success: false,
      error: "Unauthorized request",
      errorType: "general",
    }
  }

  // Server log with received data
  console.log("=== STEP 2 FORM SUBMISSION ===")
  console.log("Timestamp:", new Date().toISOString())
  console.log("Phone:", data.phone)
  console.log("Token:", data.token)
  console.log("===============================")

  try {
    // Validate input
    if (!data.phone || !data.token) {
      return {
        success: false,
        error: "Phone and token are required",
        errorType: "token", // Token validation errors stay in step2
      }
    }

    // Validate token format
    const cleanToken = data.token.replace(/\s/g, "").toUpperCase()
    if (cleanToken.length !== 6) {
      return {
        success: false,
        error: "Token must have 6 characters",
        errorType: "token", // Token validation errors stay in step2
      }
    }

    const cleanPhone = data.phone.replace(/\s/g, "")

    // TEST MODE: Bypass for test phone number
    if (ENABLE_TEST_BYPASS) {
      console.log("🧪 TEST MODE: Bypass activated for test phone number")
      console.log(`   Phone: ${cleanPhone}`)
      console.log(`   Token: ${cleanToken} (bypass - test mode)`)
      console.log("   Skipping token validation and cupo validation")
      console.log("   Returning mock approved amount:", TEST_APPROVED_AMOUNT)

      await recordApplication(
        data.autorizacion,
        { step: "cupo-validado", otpValidated: true, approvedAmount: TEST_APPROVED_AMOUNT, cupoId: TEST_ID_SOLICITUD },
        { test: ENABLE_TEST_BYPASS, route },
      )

      // Return mock cupo data
      return {
        success: true,
        approvedAmount: TEST_APPROVED_AMOUNT,
        idSolicitud: TEST_ID_SOLICITUD,
        otpHash: createHash("sha256").update(cleanToken).digest("hex"),
        comisionPorcentaje: TEST_APPROVED_AMOUNT >= 701 ? 7.5 : TEST_APPROVED_AMOUNT >= 251 ? 6.5 : 0,
      }
    }

    // Bypass token: if token is TEST_TOKEN, skip SOAP validation and proceed to cupo validation
    // Only works if TEST_BYPASS is enabled
    const isBypassToken = ENABLE_TEST_BYPASS && cleanToken === TEST_TOKEN

    if (isBypassToken) {
      console.log("🔓 Bypass token detected - skipping token validation")
      console.log(`   Phone: ${data.phone}`)
      console.log(`   Token: ${cleanToken} (bypass)`)
    } else {
      // Validate token with SOAP service
      console.log("🔍 Validating OTP token...")
      console.log(`   Phone: ${data.phone}`)
      console.log(`   Token: ${cleanToken}`)

      let tokenResponse
      try {
        tokenResponse = await validateTokenTyc(data.phone, cleanToken)
      } catch (error) {
        console.error("❌ Error validating token:", error)
        await recordApplication(
          data.autorizacion,
          { step: "error", errorStep: "otp", error: { message: error instanceof Error ? error.message : "Error validating token" } },
          { test: ENABLE_TEST_BYPASS, route },
        )
        return {
          success: false,
          error: error instanceof Error ? error.message : "Error validating token. Please try again later.",
          errorType: "token", // Token validation errors stay in step2
        }
      }

      // Check if validation was successful
      // Code: 0 -> Token validated successfully
      // Code: 24 -> El cliente ya aceptó los términos y condiciones (also valid)
      // Code: 26 -> El token ingresado no es correcto.
      const returnCode = tokenResponse.returnCode
      const isSuccessful = returnCode === 0 || returnCode === "0"

      if (!isSuccessful) {
        // Token validation failed
        const errorMessage = tokenResponse.message || "Invalid token. Please try again."
        console.error("❌ Token validation failed:")
        console.error(`   Code: ${returnCode}`)
        console.error(`   Message: ${errorMessage}`)

        await recordApplication(
          data.autorizacion,
          { step: "error", errorStep: "otp", error: { message: errorMessage, code: returnCode } },
          { test: ENABLE_TEST_BYPASS, route },
        )

        return {
          success: false,
          error: errorMessage,
          errorType: "token", // Token validation errors stay in step2
        }
      }

      // Token validated successfully
      console.log("✅ Token validated successfully")
      console.log(`   Code: ${returnCode}`)
      console.log(`   Message: ${tokenResponse.message}`)
    }

    // Validate cupo (credit limit) to get approved amount
    console.log("💰 Validating credit limit (cupo)...")
    console.log(`   Phone: ${data.phone}`)

    // TEST MODE: Bypass cupo validation for test phone number
    if (ENABLE_TEST_BYPASS) {
      console.log("🧪 TEST MODE: Bypass cupo validation")
      console.log(`   Returning mock approved amount: Q${TEST_APPROVED_AMOUNT}`)
      console.log(`   Mock ID Solicitud: ${TEST_ID_SOLICITUD}`)

      await recordApplication(
        data.autorizacion,
        { step: "cupo-validado", otpValidated: true, approvedAmount: TEST_APPROVED_AMOUNT, cupoId: TEST_ID_SOLICITUD },
        { test: ENABLE_TEST_BYPASS, route },
      )

      return {
        success: true,
        approvedAmount: TEST_APPROVED_AMOUNT,
        idSolicitud: TEST_ID_SOLICITUD,
        otpHash: createHash("sha256").update(cleanToken).digest("hex"),
        comisionPorcentaje: TEST_APPROVED_AMOUNT >= 701 ? 7.5 : TEST_APPROVED_AMOUNT >= 251 ? 6.5 : 0,
      }
    }

    let cupoResponse
    try {
      cupoResponse = await validateCupo(data.phone)
    } catch (error) {
      console.error("❌ Error validating cupo:", error)
      await recordApplication(
        data.autorizacion,
        { step: "error", errorStep: "cupo", otpValidated: true, error: { message: error instanceof Error ? error.message : "Error validating credit limit" } },
        { test: ENABLE_TEST_BYPASS, route },
      )
      return {
        success: false,
        error: error instanceof Error ? error.message : "Error validating credit limit. Please try again later.",
        errorType: "cupo", // Cupo errors go to fallback and reset
      }
    }

    // Check if cupo validation was successful
    const cupoReturnCode = cupoResponse.returnCode
    const cupoIsSuccessful = cupoReturnCode === 0 || cupoReturnCode === "0"

    if (!cupoIsSuccessful) {
      // Cupo validation failed
      const errorMessage = cupoResponse.message || "Error validating credit limit"
      console.error("❌ Cupo validation failed:")
      console.error(`   Code: ${cupoReturnCode}`)
      console.error(`   Message: ${errorMessage}`)

      await recordApplication(
        data.autorizacion,
        { step: "error", errorStep: "cupo", otpValidated: true, error: { message: errorMessage, code: cupoReturnCode } },
        { test: ENABLE_TEST_BYPASS, route },
      )

      return {
        success: false,
        error: errorMessage,
        errorType: "cupo", // Cupo errors go to fallback and reset
      }
    }

    // Cupo validated successfully
    console.log("✅ Credit limit validated successfully")
    console.log(`   Code: ${cupoReturnCode}`)
    console.log(`   Message: ${cupoResponse.message}`)
    console.log(`   Approved Amount: Q${cupoResponse.cupoAutorizado || "N/A"}`)
    console.log(`   Request ID: ${cupoResponse.idSolicitud || "N/A"}`)

    await recordApplication(
      data.autorizacion,
      { step: "cupo-validado", otpValidated: true, approvedAmount: cupoResponse.cupoAutorizado, cupoId: cupoResponse.idSolicitud },
      { test: ENABLE_TEST_BYPASS, route },
    )

    // Return success with approved amount
    return {
      success: true,
      approvedAmount: cupoResponse.cupoAutorizado,
      idSolicitud: cupoResponse.idSolicitud,
      otpHash: createHash("sha256").update(cleanToken).digest("hex"),
      comisionPorcentaje: cupoResponse.porcComision ?? 0,
    }
  } catch (error) {
    console.error("❌ Error in submitStep2Form:", error)
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error processing token validation",
      errorType: "general", // Unknown errors default to general
    }
  }
}

interface Step3FormData {
  phone: string
  idSolicitud: string
  monto: number
  comision: number
  autorizacion: string
  // Pagaré audit fields — collected client-side
  identification?: string
  fullName?: string
  email?: string
  empresa?: string
  edad?: string
  estadoCivil?: string
  domicilio?: string
  fingerprint?: string
  screenResolution?: string
  idiomaBrowser?: string
  ipInfo?: {
    ip: string
    isp: string
    ciudad: string
    pais: string
    geolocalizacion: string
    countryCode: string
  } | null
  otpHash?: string
  comisionPorcentaje?: number
  ruta?: Ruta // Product the applicant entered through; recorded in applications. "telopresto" never disburses here (grants nothing). Default adelanto
}

/**
 * Server action for step 3: Execute disbursement
 * @param data - Disbursement data (phone, idSolicitud, monto, comision, autorizacion)
 * @returns Response indicating success or failure
 */
export async function submitStep3Form(data: Step3FormData): Promise<ServerActionResponse> {
  const route = toRuta(data.ruta)
  // Validate security token (only client-side requests allowed)
  const isValid = await validateRequestSecurity()
  if (!isValid) {
    return {
      success: false,
      error: "Unauthorized request",
      errorType: "disbursement",
    }
  }

  console.log("=== STEP 3 DISBURSEMENT EXECUTION ===")
  console.log("Timestamp:", new Date().toISOString())
  console.log("Phone:", data.phone)
  console.log("ID Solicitud:", data.idSolicitud)
  console.log("Monto:", data.monto)
  console.log("Comision:", data.comision)
  console.log("Autorizacion:", data.autorizacion)
  console.log("===============================")

  try {
    // Validate input
    if (!data.phone || !data.idSolicitud || !data.monto || data.comision < 0 || !data.autorizacion) {
      return {
        success: false,
        error: "All fields are required and valid",
        errorType: "disbursement",
      }
    }

    // /telopresto never disburses in Step 3 (only the guarantors job does): the route can only take
    // the disbursement away, never grant it. Before the test bypass, nothing recorded.
    if (data.ruta === "telopresto") {
      return { success: false, error: STEP3_LOCK_MESSAGES.guarantor_request, errorType: "disbursement" }
    }

    // Guarantor lock (contract §1, §7): an authorization with a guarantor request is only released by
    // the guarantors job, never here, whatever the route; if that cannot be checked, no disbursement
    // either (fail-closed). Applies to the test bypass too.
    const lock = await checkStep3Disbursement(data.autorizacion)
    if (!lock.allowed) {
      return {
        success: false,
        error: lock.reason === "guarantor_request" ? STEP3_LOCK_MESSAGES.guarantor_request : STEP3_LOCK_MESSAGES.verify_unavailable,
        errorType: "disbursement",
      }
    }

    const cleanPhone = data.phone.replace(/\s/g, "")

    // TEST MODE: Bypass disbursement for test phone number
    if (ENABLE_TEST_BYPASS) {
      console.log("🧪 TEST MODE: Bypass disbursement execution")
      console.log(`   Phone: ${cleanPhone}`)
      console.log(`   ID Solicitud: ${data.idSolicitud}`)
      console.log(`   Monto: Q${data.monto}`)
      console.log(`   Comision: Q${data.comision}`)
      console.log(`   Autorizacion: ${data.autorizacion}`)
      console.log("   ✅ TEST MODE: Disbursement bypassed successfully")

      const pagareUrl = await generarPagare({
        phone: cleanPhone,
        identification: data.identification || "",
        fullName: data.fullName || "",
        email: data.email || "",
        empresa: data.empresa || "",
        edad: data.edad || "",
        estadoCivil: data.estadoCivil || "",
        domicilio: data.domicilio || "",
        autorizacion: data.autorizacion,
        requestedAmount: data.monto,
        comisionPorcentaje: data.comisionPorcentaje ?? (data.monto >= 701 ? 7.5 : data.monto >= 251 ? 6.5 : 0),
        fingerprint: data.fingerprint || "",
        screenResolution: data.screenResolution || "",
        idiomaBrowser: data.idiomaBrowser || "",
        ipInfo: data.ipInfo ?? null,
        otpHash: data.otpHash || "",
      })

      await recordApplication(
        data.autorizacion,
        { step: "desembolsado", requestedAmount: data.monto, commission: data.comision, code: "0", message: "TEST MODE: disbursement bypassed" },
        { test: ENABLE_TEST_BYPASS, route },
      )

      return {
        success: true,
        hasCommissionIssue: false,
        pagareUrl: pagareUrl || "",
      }
    }

    // Execute disbursement + pagaré through the shared release service (lib/release.ts)
    const release = await releaseRequest({
      phone: cleanPhone,
      idSolicitud: data.idSolicitud,
      monto: data.monto,
      comision: data.comision,
      autorizacion: data.autorizacion,
      pagare: {
        identification: data.identification || "",
        fullName: data.fullName || "",
        email: data.email || "",
        empresa: data.empresa || "",
        edad: data.edad || "",
        estadoCivil: data.estadoCivil || "",
        domicilio: data.domicilio || "",
        comisionPorcentaje: data.comisionPorcentaje ?? 0,
        fingerprint: data.fingerprint || "",
        screenResolution: data.screenResolution || "",
        idiomaBrowser: data.idiomaBrowser || "",
        ipInfo: data.ipInfo ?? null,
        otpHash: data.otpHash || "",
      },
    })

    if (!release.success) {
      console.error(`❌ Disbursement failed (code ${release.returnCode ?? "n/a"}): ${release.error}`)
      await recordApplication(
        data.autorizacion,
        {
          step: "error",
          errorStep: "desembolso",
          disbursement: { requestedAmount: data.monto, commission: data.comision },
          error: { message: release.error, code: release.returnCode },
        },
        { test: ENABLE_TEST_BYPASS, route },
      )
      return {
        success: false,
        error: release.error,
        errorType: "disbursement",
      }
    }

    if (release.hasCommissionIssue) {
      console.warn("⚠️ Disbursement successful but commission collection had issues (Code 34)")
    }

    await recordApplication(
      data.autorizacion,
      {
        step: "desembolsado",
        requestedAmount: data.monto,
        commission: data.comision,
        code: release.returnCode,
        message: release.hasCommissionIssue ? "Disbursed, commission not collected" : "Disbursed",
      },
      { test: ENABLE_TEST_BYPASS, route },
    )

    return {
      success: true,
      hasCommissionIssue: release.hasCommissionIssue,
      pagareUrl: release.pagareUrl,
    }
  } catch (error) {
    console.error("❌ Error in submitStep3Form:", error)
    await recordApplication(
      data.autorizacion,
      {
        step: "error",
        errorStep: "desembolso",
        disbursement: { requestedAmount: data.monto, commission: data.comision },
        error: { message: error instanceof Error ? error.message : "Unknown error processing disbursement" },
      },
      { test: ENABLE_TEST_BYPASS, route },
    )
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error processing disbursement",
      errorType: "disbursement",
    }
  }
}

