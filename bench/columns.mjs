// Diagnostic controls for the cost of numeric storage and ordered indirection.
// There is no ECS in this file. Neither a peer nor a public way to run a game.
import assert from "node:assert/strict"

const [mode, size = "100000", layout = "aligned"] = process.argv.slice(2)
const n = Number(size)
assert(Number.isSafeInteger(n) && n > 1)
assert(["aligned", "fragmented"].includes(layout))
const time = performance.now()
let seed = 37081
const indexes = Uint32Array.from({ length: n }, (_, i) => i)
if (layout === "fragmented") {
  for (let i = n - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const j = seed % (i + 1)
    const old = indexes[i]
    indexes[i] = indexes[j]
    indexes[j] = old
  }
}
const x = new Float64Array(n)
const y = new Float64Array(n)
const u = new Float64Array(n)
const v = new Float64Array(n)
const records = Array.from(indexes, (address, i) => {
  const id = i + 1
  x[address] = id / 4
  y[address] = -id / 8
  u[address] = (1 + id % 11) / 16
  v[address] = -(1 + id % 13) / 32
  return { id, address }
})
const beforeX = new Float64Array(n)
const beforeY = new Float64Array(n)
const saved = new Uint32Array(Math.ceil(n / 32))
const loops = {
  vector() {
    for (let i = 0; i < n; i++) {
      const s = indexes[i]
      x[s] += u[s]
      y[s] += v[s]
    }
  },
  records() {
    for (const row of records) {
      const s = row.address
      x[s] += u[s]
      y[s] += v[s]
    }
  },
  copy() {
    beforeX.set(x)
    beforeY.set(y)
    loops.vector()
  },
  journal() {
    for (const row of records) {
      const s = row.address
      const word = s >>> 5
      const bit = 1 << (s & 31)
      if ((saved[word] & bit) === 0) {
        saved[word] |= bit
        beforeX[s] = x[s]
        beforeY[s] = y[s]
      }
      x[s] += u[s]
      y[s] += v[s]
    }
    saved.fill(0)
  }
}
const step = loops[mode]
assert(Object.hasOwn(loops, mode))
const verify = steps => {
  let i = 0
  for (const { id, address: s } of records) {
    assert.equal(id, ++i)
    assert.equal(x[s], id / 4 + steps * (1 + id % 11) / 16)
    assert.equal(y[s], -id / 8 - steps * (1 + id % 13) / 32)
    if (steps > 0 && (mode === "journal" || mode === "copy")) {
      assert.equal(beforeX[s], x[s] - u[s])
      assert.equal(beforeY[s], y[s] - v[s])
    }
  }
}
const setupMs = performance.now() - time
verify(0)
for (let i = 0; i < 60; i++) step()
verify(60)
const samples = []
for (let i = 0; i < 180; i++) {
  const start = performance.now()
  step()
  samples.push(performance.now() - start)
}
verify(240)
console.log(JSON.stringify({ mode, n, layout, samples, setupMs, memory: process.memoryUsage() }))
