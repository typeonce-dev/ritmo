import assert from "node:assert/strict"
import { resolve } from "node:path"
import { preview } from "vite"
import { chromium, firefox, webkit } from "../packages/devtools/node_modules/playwright/index.mjs"

// Serve the static website build. The intervals include the host and browser
// sharing a machine, so they are diagnostic samples only.
const engine = process.argv[2] ?? "chromium"
const server = await preview({
  configFile: false, root: resolve("website"), logLevel: "error", appType: "mpa",
  preview: { host: "127.0.0.1", port: 0 }
})
try {
  const browser = await ({ chromium, firefox, webkit })[engine].launch()
  try {
    for (const demo of ["top-down", "netcode", "rollback"]) {
      const page = await browser.newPage()
      const errors = []
      page.on("pageerror", error => errors.push(error.message))
      await page.goto(`${server.resolvedUrls.local[0]}play/${demo}/`)
      const start = page.locator("button.start")
      if (await start.isVisible()) await start.click()
      const canvas = page.locator("canvas").first()
      await canvas.waitFor({ state: "visible", timeout: 15000 })
      const first = await canvas.screenshot()
      await page.keyboard.down("ArrowRight")
      const frames = await page.evaluate(async () => {
        const times = []
        for (let i = 0; i < 90; i++) times.push(await new Promise(resolve => requestAnimationFrame(resolve)))
        return times.slice(1).map((value, i) => value - times[i])
      })
      await page.keyboard.up("ArrowRight")
      const second = await canvas.screenshot()
      const changed = !first.equals(second)
      console.log(JSON.stringify({ demo, engine, version: browser.version(), frames, errors, changed }))
      assert.deepEqual(errors, [])
      assert(changed, `${engine} ${demo} did not change canvas output`)
      await page.close()
    }
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
