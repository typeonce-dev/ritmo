import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { performance } from "node:perf_hooks"
import type { make } from "./direct1/game.ts"

import { inputTape, kinds, reference, sizes } from "./oracle.ts"
import type { Kind } from "./oracle.ts"

const run = (create: typeof make, kind: Kind, seed: number, count: number) => {
  const n = sizes[kind]
  const start = performance.now()
  const game = create(kind, n, seed)
  const setupMs = performance.now() - start
  const model = reference(kind, n, seed)
  const check = () => {
    assert.equal(game.score(), model.score())
    assert.deepEqual(game.rows(), model.rows())
  }
  check()
  const detached = game.rows()
  detached[0]![1] = -1
  check()
  const tape = inputTape(seed, count + 120)
  const samples = []
  const rollback = []
  for (const [i, input] of tape.entries()) {
    if (kind === "arena" && (i % 79 === 0 || i % 120 === 29)) {
      game.step(input ^ 31)
      const before = performance.now()
      game.rewind()
      rollback.push(performance.now() - before)
      check()
    }
    const before = performance.now()
    game.step(input)
    const ms = performance.now() - before
    if (i >= 120) samples.push(ms)
    model.step(input)
    if (i < 60 || i % 60 === 59 || i === tape.length - 1) check()
  }
  return { kind, seed, setupMs, samples, rollback, memory: process.memoryUsage() }
}

const [entry, tag, trial] = process.argv.slice(1)
if (tag) {
  const { make: create } = await import(`./${tag}/game.ts`)
  for (const kind of kinds) {
    try {
      const result = run(create, kind, [3571, 59009, 23743, 40577, 9199, 49999][Number(trial)]!, 1200)
      console.log(JSON.stringify({ tag, trial, ...result }))
    } catch (error) {
      console.log(JSON.stringify({ tag, trial, kind, error: String(error).slice(0, 500) }))
      process.exitCode = 1
    }
  }
} else {
  let bad = false
  for (let t = 0; t < 6; t++) {
    for (let j = 0; j < 5; j++) {
      const pair = 1 + (j + t * 3) % 5
      const order = (pair + t) % 2 ? ["direct", "ritmo"] : ["ritmo", "direct"]
      for (const stack of order) {
        try {
          execFileSync(process.execPath, ["--import", "tsx", entry!, stack + pair, String(t)], { stdio: "inherit" })
        } catch {
          bad = true
        }
      }
    }
  }
  if (bad) process.exitCode = 1
}
