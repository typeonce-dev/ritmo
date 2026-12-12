// node bench/machine-caller.mjs > machine.jsonl
// Diagnostic only. Leave the gate, the case and all runtime imports
// unchanged. Compile just the calling benchmark twice with the esbuild
// installed by the pinned TS loader. Don't use this to score the gate.
import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { resolve } from "node:path"

const compiler = createRequire(import.meta.resolve("tsx"))("esbuild")
const cwd = resolve("packages/core/bench")
const source = readFileSync(resolve(cwd, "runtime.bench.ts"), "utf8")
const launch = `
const measured = cases.find(c => c.name === "machine/update-10k")
const begin = performance.now()
const instance = measured.setup()
const setupMs = performance.now() - begin
for (let i = 0; i < 180; i++) instance.run()
const samples = []
for (let i = 0; i < 500; i++) {
  const start = performance.now()
  instance.run()
  samples.push(performance.now() - start)
}
console.log(JSON.stringify({ setupMs, samples, memory: process.memoryUsage() }))
`
const versions = [true, false].map(keepNames => {
  const { code } = compiler.transformSync(source, {
    loader: "ts", format: "esm", target: "node24", minifyWhitespace: true, keepNames
  })
  return { code, keepNames, hash: createHash("sha256").update(code).digest("hex") }
})
for (let trial = 0; trial < 6; trial++) {
  for (const { code, keepNames, hash } of (trial % 2 ? versions.toReversed() : versions)) {
    const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-"], {
      cwd, encoding: "utf8", input: code + "\n" + launch
    })
    console.log(JSON.stringify({ trial, side: keepNames ? "base" : "candidate",
      mode: "machine/update-10k", compiler: compiler.version, hash, keepNames, frames: 500, ...JSON.parse(output) }))
  }
}
