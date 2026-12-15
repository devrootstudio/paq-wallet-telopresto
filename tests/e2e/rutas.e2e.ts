import { expect, test } from "playwright/test"

/**
 * One product per URL: /adelanto (original flow, disbursement in Step 3) and /telopresto (guarantor
 * flow). `/` keeps the links already out there working by sending to /adelanto with the same query.
 * Runs against `next dev` (the ?devStep= seed only exists in development). No storage writes.
 */

test("/ redirige a /adelanto conservando la query", async ({ page, request }) => {
  const response = await request.get("/?utm_source=e2e&x=1&x=2", { maxRedirects: 0 })
  expect([307, 308]).toContain(response.status())
  expect(response.headers()["location"]).toMatch(/\/adelanto\?utm_source=e2e&x=1&x=2$/)

  await page.goto("/?utm_source=e2e")
  await expect(page).toHaveURL(/\/adelanto\?utm_source=e2e$/)
  await expect(page.getByPlaceholder("5201 8854")).toBeVisible()
})

test("/adelanto y /telopresto abren el Paso 0, cada uno con su presentación", async ({ page }) => {
  for (const path of ["/adelanto", "/telopresto"]) {
    const response = await page.goto(path)
    expect(response?.status()).toBe(200)
    await expect(page.getByPlaceholder("5201 8854")).toBeVisible()
  }

  await page.goto("/adelanto")
  await expect(page).toHaveTitle("Adelanto de Salario")
  await expect(page.getByRole("heading", { name: "Aplica a tu adelanto de salario" })).toBeVisible()
  await expect(page.getByText("Telopresto")).toHaveCount(0)

  await page.goto("/telopresto")
  await expect(page).toHaveTitle("Telopresto")
  await expect(page.getByRole("heading", { name: "Aplica a tu adelanto con Telopresto" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Aplica a tu adelanto de salario" })).toHaveCount(0)
})

test("Paso 3: /adelanto desembolsa, /telopresto lleva a los avales", async ({ page }) => {
  await page.goto("/adelanto?devStep=3")
  await expect(page.getByRole("button", { name: "Solicítalo ahora" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Solicitar aval" })).toHaveCount(0)

  await page.goto("/telopresto?devStep=3")
  await expect(page.getByRole("button", { name: "Solicitar aval" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Solicítalo ahora" })).toHaveCount(0)
  await page.getByRole("button", { name: "Solicitar aval" }).click()
  await expect(page.getByText("Último paso: solicita tus avales")).toBeVisible()
})

test("Paso 1: /adelanto solo ofrece las empresas de la lista, /telopresto pide los datos de la empresa", async ({ page }) => {
  await page.goto("/adelanto?devStep=1")
  const empresa = page.locator("select").first()
  await expect(empresa).toBeVisible()
  await expect(empresa.locator("option", { hasText: "Otra" })).toHaveCount(0)
  await expect(page.locator("#empresa-otra-nombre")).toHaveCount(0)

  await page.goto("/telopresto?devStep=1")
  await expect(page.getByText("Datos de la empresa donde trabajas")).toBeVisible()
  await expect(page.locator("#empresa-otra-nombre")).toBeVisible()
  await expect(page.locator("#empresa-otra-telefono")).toBeVisible()
  await expect(page.locator("#empresa-otra-direccion")).toBeVisible()
  await expect(page.getByText("Selecciona tu empresa")).toHaveCount(0)
})

test("/aval/<token> ya no existe: la página del aval vive en /telopresto/aval/<token>", async ({ request }) => {
  const old = await request.get("/aval/token-de-prueba", { maxRedirects: 0 })
  expect(old.status()).toBe(404)
})
