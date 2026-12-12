// node [--import ./bench/system-chromium.mjs] bench/inline.mjs ../base chromium 6 1200
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { resolve } from "node:path"
import { build } from "vite"
import { chromium, firefox, webkit } from "../packages/devtools/node_modules/playwright/index.mjs"

const [base, engine = "chromium", repeats = "6", frames = "1200"] = process.argv.slice(2)
assert(base && resolve(base) !== process.cwd())
assert(Number.isSafeInteger(+repeats) && +repeats > 0 && +repeats % 2 === 0)
assert(Number.isSafeInteger(+frames) && +frames > 0)
const builds = {}
for (const [side, root] of Object.entries({ base, candidate: "." })) {
  const entry = resolve(root, "packages/core/src/index.ts")
  const started = performance.now()
  const result = await build({
    configFile: false, logLevel: "error",
    resolve: { alias: { "@typeonce/ritmo": entry } },
    build: {
      write: false, target: "es2022", minify: true,
      lib: { entry: "bench/inline.ts", formats: ["iife"], name: "Inline" }
    }
  })
  const { code, modules } = (Array.isArray(result) ? result[0] : result).output[0]
  const sources = Object.keys(modules).filter(path => path.includes("/packages/core/src/"))
  assert(sources.some(path => path.endsWith("/internal/queries.ts")))
  assert(sources.every(path => path.startsWith(resolve(root, "packages/core/src") + "/")))
  builds[side] = {
    code, buildMs: performance.now() - started, bytes: Buffer.byteLength(code),
    sha256: createHash("sha256").update(code).digest("hex")
  }
}
for (let trial = 0; trial < Number(repeats); trial++) {
  for (const side of trial % 2 ? ["candidate", "base"] : ["base", "candidate"]) {
    const { code, ...bundle } = builds[side]
    const start = performance.now()
    const browser = await ({ chromium, firefox, webkit })[engine].launch()
    try {
      const page = await browser.newPage()
      await page.addScriptTag({ content: code })
      const startupMs = performance.now() - start
      const row = await page.evaluate(count => globalThis.Inline.run(100000, count), Number(frames))
      assert.equal(row.samples.length, Number(frames))
      assert(row.samples.every(ms => Number.isFinite(ms) && ms >= 0))
      console.log(JSON.stringify({ engine, version: browser.version(), trial, side, ...bundle, startupMs, ...row }))
    } finally {
      await browser.close()
    }
  }
}
