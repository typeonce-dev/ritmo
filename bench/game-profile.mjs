// node --enable-source-maps --import tsx bench/game-profile.mjs ritmo2 crowd
// Sample the unchanged port in isolation. The model runs after sampling,
// outside the profile. Use games/paired.py for timing and the full oracle.
import assert from "node:assert/strict"
import { Session } from "node:inspector/promises"
import { findSourceMap } from "node:module"
import { relative } from "node:path"
import { fileURLToPath } from "node:url"
import { inputTape, kinds, reference, sizes } from "./games/oracle.ts"

const [tag, kind] = process.argv.slice(2)
assert.match(tag, /^(?:(?:ritmo|direct)[1-5]|tuned)$/)
assert(kinds.includes(kind))
const { make } = await import(`./games/${tag}/game.ts`)
const seed = 81769
const warmup = 120
const frames = { catch: 300000, arena: 30000, crowd: 6000 }[kind]
const tape = inputTape(seed, frames + warmup)
const game = make(kind, sizes[kind], seed)
const model = reference(kind, sizes[kind], seed)
const verify = () => {
  assert.equal(game.score(), model.score())
  assert.deepEqual(game.rows(), model.rows())
}
for (let i = 0; i < warmup; i++) {
  game.step(tape[i])
  model.step(tape[i])
}
verify()
const session = new Session()
session.connect()
let profile
try {
  await session.post("Profiler.enable")
  await session.post("Profiler.setSamplingInterval", { interval: 100 })
  await session.post("Profiler.start")
  for (let i = warmup; i < tape.length; i++) game.step(tape[i])
  profile = (await session.post("Profiler.stop")).profile
} finally {
  session.disconnect()
}
for (let i = warmup; i < tape.length; i++) model.step(tape[i])
verify()

const hits = new Map()
for (const { callFrame: frame, hitCount } of profile.nodes) {
  if (!hitCount) continue
  let key = frame.functionName
  if (frame.url.startsWith("file:")) {
    const path = fileURLToPath(frame.url)
    const source = findSourceMap(path)?.findEntry(frame.lineNumber, frame.columnNumber)
    const line = source?.originalLine
    const at = line === undefined ? `generated@${frame.columnNumber}` : line + 1
    key = `${relative(process.cwd(), path)}:${at} ${key}`.trim()
  }
  hits.set(key, (hits.get(key) ?? 0) + hitCount)
}
console.log(JSON.stringify({
  tag, kind, frames, warmup, seed, score: game.score(), samples: profile.samples.length,
  self: Object.fromEntries([...hits].sort((a, b) => b[1] - a[1]))
}))
