import assert from "node:assert/strict"
import { chromium } from "../packages/devtools/node_modules/playwright/index.mjs"

// Smoke test the static build with real canvas output. Frame intervals are
// diagnostic samples only, since the server and headless browser share a VM.
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium" })
try {
  for (const demo of ["top-down", "netcode", "rollback"]) {
    const page = await browser.newPage()
    const errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.goto(`http://127.0.0.1:4319/play/${demo}/`)
    const start = page.locator("button.start")
    if (await start.isVisible()) await start.click()
    const canvas = page.locator("canvas").first()
    await canvas.waitFor({ state: "visible", timeout: 8000 })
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
    console.log(JSON.stringify({ demo, version: browser.version(), frames, errors, changed }))
    assert.deepEqual(errors, [])
    assert(changed)
    await page.close()
  }
} finally {
  await browser.close()
}
