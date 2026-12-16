import { describe, it, expect } from "vitest"
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

/**
 * The product is chosen by the URL (/adelanto or /telopresto), never by an environment variable or
 * a flag. The old route switch variable must not be read anywhere in the code.
 */

const ROOT = path.resolve(__dirname, "..")
const OLD_VARIABLE = ["TELOPRESTO", "RUTA"].join("_")
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/

function files(dir: string): string[] {
  const abs = path.join(ROOT, dir)
  if (!statSync(abs, { throwIfNoEntry: false })?.isDirectory()) return statSync(abs, { throwIfNoEntry: false }) ? [dir] : []
  return readdirSync(abs).flatMap((name) => (name === "node_modules" || name.startsWith(".") ? [] : files(path.join(dir, name))))
}

const codeFiles = (dirs: string[]) => dirs.flatMap(files).filter((f) => CODE.test(f))

describe("no route switch variable", () => {
  it("nothing in the app reads it (process.env or any env object)", () => {
    const readers = codeFiles(["app", "lib", "components", "hooks", "scripts", "next.config.mjs"]).filter((f) =>
      new RegExp(`env(\\.|\\[\\s*["'\`])${OLD_VARIABLE}`).test(readFileSync(path.join(ROOT, f), "utf8")),
    )
    expect(readers).toEqual([])
  })

  it("the server side (actions, guarantor and applications code) does not even mention it", () => {
    const mentions = codeFiles(["app/actions.ts", "app/avales-actions.ts", "lib/avales", "lib/applications.ts"]).filter((f) =>
      readFileSync(path.join(ROOT, f), "utf8").includes(OLD_VARIABLE),
    )
    expect(mentions).toEqual([])
  })
})
