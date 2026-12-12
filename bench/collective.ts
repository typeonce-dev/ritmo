// Run with node --expose-gc --import tsx bench/collective.ts [cells] [frames].
// These samples have collective identity. Neither has targetable actors.
import assert from "node:assert/strict"
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

// A worker or a renderer may retain a publication after its tick. Each
// publication is the only object through which its array can be read.
// Weak references are a storage hint only. A missed reuse changes no values.
class Buffers {
  #ring: Array<{ owner: WeakRef<object>; data: Float64Array }> = []
  #next = 0
  allocatedBytes = 0
  reused = 0

  take(owner: object, length: number) {
    const previous = this.#ring[this.#next]
    let data: Float64Array
    if (previous !== undefined && previous.data.length === length && previous.owner.deref() === undefined) {
      data = previous.data
      this.reused++
    } else {
      data = new Float64Array(length)
      this.allocatedBytes += data.byteLength
    }
    this.#ring[this.#next] = { owner: new WeakRef(owner), data }
    this.#next = (this.#next + 1) % 24
    return data
  }
}

const fields = new Buffers()
const pools = new Buffers()

// Flow displacement at fixed sample locations, consumed as one texture.
class Wind {
  readonly #xy: Float64Array
  readonly version: number
  constructor(version: number, source: Wind | readonly number[]) {
    this.version = version
    const before = source instanceof Wind ? source.#xy : source
    const n = before.length / 2
    const xy = this.#xy = fields.take(this, before.length)
    if (source instanceof Wind) {
      for (let i = 0; i < n; i++) {
        xy[i] = before[i]! + (1 + i % 11) / 16
        xy[n + i] = before[n + i]! - (1 + i % 13) / 32
      }
    } else {
      xy.set(source)
    }
    Object.freeze(this)
  }

  next() { return new Wind(this.version + 1, this) }
  save() { return { version: this.version, xy: Array.from(this.#xy) } }
  extract(out: Float64Array) { Float64Array.prototype.set.call(out, this.#xy) }
}

// A visual trail. Elements have no public handles, independent collisions,
// lifecycle events or queries. Compact survivors in insertion order.
class Sparks {
  readonly #values: Float64Array
  readonly count: number
  readonly version: number
  constructor(version: number, source: Sparks | readonly number[]) {
    this.version = version
    if (source instanceof Sparks) {
      const births = version % 90 < 30 ? 128 : 0
      const age = source.#values
      const capacity = 2 ** Math.ceil(Math.log2(Math.max(1, source.count + births)))
      const values = this.#values = pools.take(this, capacity)
      let end = 0
      for (let i = 0; i < source.count; i++) {
        const left = age[i]! - 1
        if (left > 0) values[end++] = left
      }
      for (let i = 0; i < births; i++) values[end++] = 10 + (i + version) % 37
      this.count = end
    } else {
      this.#values = pools.take(this, source.length)
      this.#values.set(source)
      this.count = source.length
    }
    Object.freeze(this)
  }

  next() { return new Sparks(this.version + 1, this) }
  save() { return { version: this.version, ages: Array.from(this.#values.subarray(0, this.count)) } }
  extract(out: Float64Array) { Float64Array.prototype.set.call(out, this.#values.subarray(0, this.count)) }
}

const version = z.int().nonnegative()
const wind = z.object({ version, xy: z.array(z.number()).refine((a) => a.length % 2 === 0) })
const sparks = z.object({ version, ages: z.array(z.int().positive()) })
const WindState = Descriptor.ConstructedResource(Object.assign(
  wind.transform((raw) => new Wind(raw.version, raw.xy)),
  { "~encode": z.instanceof(Wind).transform((value) => value.save()) }
))("Collective/Wind")
const SparkState = Descriptor.ConstructedResource(Object.assign(
  sparks.transform((raw) => new Sparks(raw.version, raw.ages)),
  { "~encode": z.instanceof(Sparks).transform((value) => value.save()) }
))("Collective/Sparks")
const Game = Schema.bind(Schema.fragment({ resources: { WindState, SparkState } }), Schema.defineRoot("Collective"))
const n = Number(process.argv[2] ?? 100000)
const frames = Number(process.argv[3] ?? 300)
const make = () => {
  const created = Game.Runtime.make({
    services: Game.Runtime.services(), checkpoints: 16,
    resources: { WindState: { version: 0, xy: new Array<number>(2 * n).fill(0) }, SparkState: { version: 0, ages: [] } }
  })
  assert(created.ok)
  return created.value
}
const runtime = make()
const schedule = Game.Schedule(Game.System("Collective/Step", {
  resources: { wind: Game.System.writeResource(WindState), sparks: Game.System.writeResource(SparkState) }
}, ({ resources }) => {
  resources.wind.set(resources.wind.get().next())
  resources.sparks.set(resources.sparks.get().next())
}))
const read = Game.Inspector("Collective/Read", {
  resources: { wind: Game.System.readResource(WindState), sparks: Game.System.readResource(SparkState) }
}, ({ resources }) => ({ field: resources.wind.get(), pool: resources.sparks.get() }))
const retained = runtime.inspect(read)
const texture = new Float64Array(n * 2)
const vertices = new Float64Array(4096)
const samples: number[] = []
const extraction: number[] = []
const counts: number[] = []
const memory = []
let oracle: number[] = []
for (let tick = 1; tick <= frames; tick++) {
  const mark = runtime.checkpoint(schedule)
  const start = performance.now()
  assert(runtime.tick(schedule).ok)
  samples.push(performance.now() - start)
  const before = performance.now()
  const { field, pool } = runtime.inspect(read)
  field.extract(texture)
  pool.extract(vertices)
  extraction.push(performance.now() - before)
  counts.push(pool.count)
  oracle = oracle.filter((age) => age > 1).map((age) => age - 1)
  if (tick % 90 < 30) for (let j = 0; j < 128; j++) oracle.push(10 + (j + tick) % 37)
  assert.equal(pool.count, oracle.length)
  for (let i = 0; i < oracle.length; i++) assert.equal(vertices[i], oracle[i])
  if (tick % 10 === 0 || tick === frames) {
    assert.equal(field.version, tick)
    for (let i = 0; i < n; i++) {
      assert.equal(texture[i], tick * (1 + i % 11) / 16)
      assert.equal(texture[n + i], -tick * (1 + i % 13) / 32)
    }
    assert(runtime.rewind(mark).ok)
    assert(runtime.tick(schedule).ok)
    assert.deepEqual(runtime.inspect(read).field.save(), field.save())
    assert.deepEqual(runtime.inspect(read).pool.save(), pool.save())
    await new Promise<void>((resolve) => setImmediate(resolve))
    global.gc?.()
    memory.push({ tick, ...process.memoryUsage() })
  }
}
assert.equal(retained.field.version, 0)
retained.field.extract(texture)
assert(texture.every((v) => v === 0))
assert.deepEqual(retained.pool.save(), { version: 0, ages: [] })
const measured = { fields: { ...fields }, pools: { ...pools } }
const saveStart = performance.now()
const saved = runtime.snapshot()
assert(saved.ok)
const snapshotMs = performance.now() - saveStart
const hashStart = performance.now()
const digest = runtime.checksum()
assert(digest.ok)
const checksumMs = performance.now() - hashStart
const replica = make()
assert(replica.restore(JSON.parse(JSON.stringify(saved.value))).ok)
assert.deepEqual(replica.checksum(), digest)
console.log(JSON.stringify({ n, frames, samples, extraction, counts, memory, snapshotMs, checksumMs, ...measured }))
