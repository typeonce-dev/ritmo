// Opt-in Linux fallback for the local browser smoke test only. Never loaded by CI.
import { chromium } from "../packages/devtools/node_modules/playwright/index.mjs"
const launch = chromium.launch.bind(chromium)
chromium.launch = options => launch({ ...options, executablePath: "/usr/bin/chromium" })
chromium.executablePath = () => "/usr/bin/chromium"
