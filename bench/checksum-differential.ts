// node --import tsx bench/checksum-differential.ts /path/to/upstream
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
const source = "packages/core/src/internal/checksum.ts"
const checksum: (value: unknown) => string = (await import(pathToFileURL(resolve(source)).href)).checksum

const base = pathToFileURL(resolve(process.argv[2]!, source))
const reference = (await import(base.href)).checksum as typeof checksum
const specimen = {
  "99": -0, "100": 2 ** 32, z: undefined, x: "❄🦕",
  a: [0, 9, 10, 99, 100, 100000, 2 ** 32 - 1, Number.MAX_SAFE_INTEGER, -13.75, null, undefined, 1e-19, 1e24, NaN, Infinity, -Infinity],
  map: new Map([[1, new Set(["b", 2, false])]]), b: -25n
}
assert.equal(checksum(specimen), "d16685ea6a1f99bc")
assert.equal(checksum(specimen), reference(specimen))
let seed = 1729
for (let i = 0; i < 10000; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  const item = { z: seed / 16, [String(seed)]: i, a: seed, k: i % 7 === 0 ? undefined : [seed, -seed] }
  assert.equal(checksum(item), reference(item))
}
const data = Array.from({ length: 10000 }, (_, i) => ({
  id: i + 1,
  components: { "History/X": i + 1 + 18.75 * ((i + 1) % 7 + 1) }
}))
const digest = reference(data)
const times = { before: Array<number>(), after: Array<number>() }
const order = ["before", "after"] as const
for (let i = 0; i < 100; i++) {
  for (const name of i % 2 === 0 ? order : [...order].reverse()) {
    const hash = name === "before" ? reference : checksum
    const start = performance.now()
    const got = hash(data)
    const elapsed = performance.now() - start
    assert.equal(got, digest)
    if (i >= 10) times[name].push(elapsed)
  }
}
console.log(JSON.stringify({ seed: 1729, digest, times }))
