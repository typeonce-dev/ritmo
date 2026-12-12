// Run at the repo root after a frozen install. Every port in movers.ts
// checks every row before warmup, after warmup and after the timed steps.
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { cpus } from "node:os"

const n = Number(process.argv[2] ?? 100_000)
const trials = Number(process.argv[3] ?? 6)
const frames = Number(process.argv[4] ?? 180)
const modes = [
  "ritmo-number", "ritmo-scaled-number", "ritmo-transform-number", "ritmo-inline-number",
  "bitecs-number", "direct", "ritmo-object", "ritmo-transform-object", "bitecs-object"
]
const rows = []
const quantile = (items, q) => items.slice().sort((a, b) => a - b)[Math.ceil(items.length * q) - 1]
const median = (items) => (quantile(items, 0.5) + items.slice().sort((a, b) => a - b)[Math.floor(items.length / 2)]) / 2
const runner = "bench/compare/src/movers.ts"
for (let trial = 0; trial < trials; trial++) {
  // Balance forward and reverse order, rotating the first case each pair.
  const offset = (Math.floor(trial / 2) * 4) % modes.length
  const order = modes.slice(offset).concat(modes.slice(0, offset))
  if (trial % 2) order.reverse()
  for (const mode of order) {
    const line = execFileSync(process.execPath, ["--import", "tsx", runner, mode, String(n), String(frames)], { encoding: "utf8" })
    const row = JSON.parse(line)
    if (row.samples.length !== frames || row.mode !== mode) throw new Error(mode)
    rows.push({ trial, ...row })
  }
}
const result = { cpu: cpus()[0].model, node: process.version, n, trials, frames, rows }
writeFileSync(`.bench/columns-${n}.json`, JSON.stringify(result))
console.log(result.cpu, result.node, n, "entities,", trials, "processes per mode")
for (const mode of modes) {
  const samples = rows.filter((r) => r.mode === mode).map((r) => r.samples)
  const medians = samples.map(median)
  const summary = {
    mode, medianMs: median(medians), p95Ms: median(samples.map((s) => quantile(s, 0.95))),
    p99Ms: median(samples.map((s) => quantile(s, 0.99))), maxMs: Math.max(...samples.flat()),
    minMedianMs: Math.min(...medians), maxMedianMs: Math.max(...medians)
  }
  console.log(JSON.stringify(summary))
}
