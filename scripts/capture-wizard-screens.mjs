/**
 * Captures screenshots of wizard steps 0–5 (/adelanto) and the guarantor screens (/telopresto) using
 * ?devStep= (development only).
 * Run: NEXT dev server on port 3000, then: node scripts/capture-wizard-screens.mjs
 *
 * Env:
 * - BASE_URL: dev server (default http://127.0.0.1:3000)
 * - OUT_DIR: where to write the PNGs and README (default docs/adelanto-flujo-screens)
 * - ONLY: "convenio" (steps 0–5 on /adelanto) or "avales" (guarantor screens on /telopresto); default both
 */
import { chromium } from "playwright"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, "..")
const outDir = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.join(root, "docs", "adelanto-flujo-screens")

const BASE = process.env.BASE_URL || "http://127.0.0.1:3000"

/** Step 3b with the validation errors: one repeated phone and the rest empty, then submit. */
async function showGuarantorErrors(page) {
  await page.locator("#aval-0-fullName").fill("Aval Uno Prueba")
  await page.locator("#aval-0-identification").fill("1000000000101")
  await page.locator("#aval-0-phone").fill("10000001")
  await page.locator("#aval-0-relationship").selectOption("hermano/a")
  await page.locator("#aval-1-fullName").fill("Aval Dos Prueba")
  await page.locator("#aval-1-identification").fill("10000002")
  await page.locator("#aval-1-phone").fill("10000001")
  await page.getByRole("button", { name: "Solicitar avales" }).click()
  await page.waitForTimeout(400)
}

const convenio = [
  { path: "/adelanto", query: "devStep=0", file: "paso-0-telefono.png", title: "Paso 0 — Teléfono" },
  { path: "/adelanto", query: "devStep=1", file: "paso-1-formulario.png", title: "Paso 1 — Formulario", before: (page) => page.locator("#terms").check().catch(() => {}) },
  { path: "/adelanto", query: "devStep=2", file: "paso-2-codigo-sms.png", title: "Paso 2 — Código SMS" },
  { path: "/adelanto", query: "devStep=3", file: "paso-3-aprobacion-monto.png", title: "Paso 3 — Aprobación / monto (/adelanto)" },
  { path: "/adelanto", query: "devStep=4", file: "paso-4-exito.png", title: "Paso 4 — Éxito" },
  { path: "/adelanto", query: "devStep=5", file: "paso-5-error.png", title: "Paso 5 — Error" },
]

const avales = [
  { path: "/telopresto", query: "devStep=3", file: "paso-3-ruta-aval.png", title: "Paso 3 — /telopresto (Solicitar aval)" },
  { path: "/telopresto", query: "devStep=3b", file: "paso-3b-avales.png", title: "Paso 3b — Avales" },
  { path: "/telopresto", query: "devStep=3b", file: "paso-3b-avales-errores.png", title: "Paso 3b — Errores de validación", before: showGuarantorErrors },
  { path: "/telopresto", query: "devStep=3c", file: "paso-3c-en-revision.png", title: "Paso 3c — En revisión" },
]

const only = process.env.ONLY
const steps = only === "convenio" ? convenio : only === "avales" ? avales : [...convenio, ...avales]

async function main() {
  fs.mkdirSync(outDir, { recursive: true })

  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({
    viewport: { width: 480, height: 900 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  })

  const page = await context.newPage()

  for (const { path: route, query, file, title, before } of steps) {
    const url = `${BASE}${route}?${query}`
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 })
    await page.waitForTimeout(1200)
    if (before) await before(page)
    // Hide the Next.js dev indicator so it does not cover the screen.
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" }).catch(() => {})
    const target = path.join(outDir, file)
    await page.screenshot({ path: target, fullPage: true })
    console.log("OK", title, "→", target)
  }

  const md = [
    "# Flujo Adelanto de Salario — capturas (dev)",
    "",
    "Un producto por URL: `/adelanto` (flujo de siempre, desembolso en el Paso 3) y `/telopresto` (flujo con avales: Paso 3b y \"en revisión\"). `/` redirige a `/adelanto` con la misma query.",
    "",
    "Generadas con `/adelanto?devStep=` (0..5) y `/telopresto?devStep=` (3, 3b, 3c) en modo desarrollo. Regenerar: `BASE_URL=http://localhost:3020 node scripts/capture-wizard-screens.mjs`.",
    "",
    ...steps.map((s) => `## ${s.title}\n\nURL: \`${s.path}?${s.query}\`\n\n![](${s.file})\n`),
  ].join("\n")

  fs.writeFileSync(path.join(outDir, "README.md"), md, "utf8")
  console.log("\nResumen Markdown:", path.join(outDir, "README.md"))

  await browser.close()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
