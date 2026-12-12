// node bench/present.mjs [engine] [frames] [comma-separated ports] [seed]
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { build, preview } from "vite"
import { chromium, firefox, webkit } from "../packages/devtools/node_modules/playwright/index.mjs"

const [engine = "chromium", frames = "120", ports = "ritmo1,direct1,tuned", seed = "41717"] = process.argv.slice(2)
const config = {
  configFile: false, root: resolve("bench/games"), logLevel: "error",
  build: { outDir: resolve(".bench/present"), emptyOutDir: true, target: "es2022" },
  preview: { host: "127.0.0.1", port: 0 }
}
const started = performance.now()
const built = await build(config)
const buildMs = performance.now() - started
const bundles = Object.fromEntries(built.output.filter(item => item.type === "chunk").map(item => [item.fileName, Buffer.byteLength(item.code)]))
const server = await preview(config)
try {
  const browser = await ({ chromium, webkit, firefox })[engine].launch()
  try {
    for (const kind of ["catch", "crowd", "arena"]) {
      let control
      for (const tag of ports.split(",")) {
        const page = await browser.newPage({ viewport: { width: 1100, height: 720 } })
        const errors = []
        page.on("pageerror", e => errors.push(e.message))
        const params = new URLSearchParams({ kind, tag, seed, frames, warmup: String(Math.min(60, Number(frames))) })
        await page.goto(`${server.resolvedUrls.local[0]}?${params}`)
        const result = await page.evaluate(() => globalThis.result)
        assert.deepEqual(errors, [])
        assert.equal(result.samples.length, Number(frames))
        assert.equal(result.visibility, "visible")
        control ??= result.lit
        assert.equal(result.lit, control)
        console.log(JSON.stringify({ engine, version: browser.version(), buildMs, bundles, ...result }))
        await page.close()
      }
    }
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
