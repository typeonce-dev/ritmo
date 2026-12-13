import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import zlib from "node:zlib"

const SCRATCH = new URL(".", import.meta.url).pathname.replace(/\/$/, "")
const REPO = new URL("../..", import.meta.url).pathname.replace(/\/$/, "")
const esbuild = await import(`${REPO}/node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js`)

// 1. Measure core minified bundle size
const coreOut = await esbuild.build({
  entryPoints: [`${REPO}/packages/core/dist/index.js`],
  bundle: true,
  minify: true,
  format: "esm",
  write: false
})
const coreBytes = coreOut.outputFiles[0].contents
const coreGzip = zlib.gzipSync(coreBytes)
console.log(`@typeonce/ritmo-core minified ESM: ${(coreBytes.length / 1024).toFixed(1)} KiB raw | ${(coreGzip.length / 1024).toFixed(1)} KiB gzip`)

// 2. Bundle cross-engine check
const bundlePath = `${SCRATCH}/cross-engine-bundle.mjs`
await esbuild.build({
  entryPoints: [`${SCRATCH}/cross-engine-entry.ts`],
  bundle: true,
  minify: true,
  format: "esm",
  outfile: bundlePath
})
const bundleSrc = fs.readFileSync(bundlePath, "utf8")

const results = {}

// 3. Run in Node 22 and Node 20
for (const [label, bin] of [
  ["Node 22.23.5", "/opt/nvm/versions/node/v22.23.5/bin/node"],
  ["Node 20.20.2", "/opt/nvm/versions/node/v20.20.2/bin/node"]
]) {
  if (!fs.existsSync(bin)) continue
  const out = execFileSync(bin, [
    "--input-type=module",
    "-e",
    `import { runCrossEngineCheck } from "${bundlePath}"; console.log(JSON.stringify(runCrossEngineCheck()))`
  ], { encoding: "utf8" }).trim()
  results[label] = JSON.parse(out)
}

// 4. Run in Headless Google Chrome 158 via local HTTP server
const html = `<!doctype html><meta charset="utf-8"><div id="out">PENDING</div><script type="module">
import { runCrossEngineCheck } from "/bundle.mjs";
try {
  const res = runCrossEngineCheck();
  document.getElementById("out").textContent = JSON.stringify(res);
} catch (e) {
  document.getElementById("out").textContent = "ERROR:" + String(e);
}
</script>`

const server = http.createServer((req, res) => {
  if (req.url === "/bundle.mjs") {
    res.writeHead(200, { "content-type": "application/javascript" })
    res.end(bundleSrc)
  } else {
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
  }
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const port = server.address().port
try {
  const { chromium } = await import(`${REPO}/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core/index.mjs`)
  const browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
  })
  try {
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load", timeout: 20000 })
    await page.waitForFunction(() => document.getElementById("out")?.textContent !== "PENDING", undefined, { timeout: 20000 })
    const text = await page.locator("#out").textContent()
    if (!text || text.startsWith("ERROR:")) throw new Error(text ?? "empty #out")
    results["Chrome 158 (Chromium)"] = JSON.parse(text)
  } finally {
    await browser.close()
  }
} finally {
  server.close()
}

console.log("\n=== CROSS-ENGINE MINIFIED PRODUCTION BUNDLE VERIFICATION ===")
let ref = null
for (const [engine, r] of Object.entries(results)) {
  console.log(
    `${engine.padEnd(22)} | 600-tick hash=${r.det.hash} count=${r.det.countTotal} score=${r.det.score} rewinds=${r.rewindMatches} | 100k hash=${r.move100kHash} | med=${r.medMs.toFixed(3)}ms p95=${r.p95Ms.toFixed(3)}ms`
  )
  if (!ref) {
    ref = r
  } else {
    assert.deepEqual(r.det, ref.det, `${engine} 600-tick deterministic mismatch`)
    assert.equal(r.rewindMatches, ref.rewindMatches, `${engine} rewind count mismatch`)
    assert.equal(r.move100kHash, ref.move100kHash, `${engine} 100k hash mismatch`)
  }
}
console.log("ALL ENGINES BIT-EXACT MATCH!")
