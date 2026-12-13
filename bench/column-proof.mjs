// node --import tsx bench/column-proof.mjs
import assert from "node:assert/strict"
import { build } from "vite"
import { chromium, firefox, webkit } from "../packages/devtools/node_modules/playwright/index.mjs"
import { verify } from "./column-proof.ts"

const expected = verify()
const result = await build({
  configFile: false, logLevel: "error",
  build: {
    write: false, target: "es2022", minify: true,
    lib: { entry: "bench/column-proof.ts", formats: ["iife"], name: "ColumnProof" }
  }
})
const { code } = (Array.isArray(result) ? result[0] : result).output[0]
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch()
  try {
    const page = await browser.newPage()
    await page.addScriptTag({ content: code })
    assert.deepEqual(await page.evaluate(() => globalThis.ColumnProof.verify()), expected)
    console.log(engine.name(), browser.version(), "matched all values, IDs and rewinds")
  } finally {
    await browser.close()
  }
}
