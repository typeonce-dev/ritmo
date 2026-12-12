// Run with node --expose-gc --import tsx bench/persistence.ts [population] [ticks].
import assert from "node:assert/strict"
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const n = Number(process.argv[2] ?? 10000)
const ticks = Number(process.argv[3] ?? 300)
const X = Descriptor.ConstructedComponent(z.number())("History/X")
const Game = Schema.bind(Schema.fragment({ components: { X } }), Schema.defineRoot("History"))
const make = () => Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 16 }).value
const runtime = make()
const replica = make()
const Spawn = Game.System("History/Spawn", {
  commands: Game.System.commands(Game.System.spawns(X))
}, ({ commands }) => {
  for (let i = 1; i <= n; i++) commands.spawn(Game.Command.spawn([X, i]))
})
const Move = Game.System("History/Move", {
  queries: { q: Game.Query({ selection: { x: Game.Query.write(X) } }) }
}, ({ queries: { q } }) => {
  const { x } = q.data
  for (const actor of q.each()) x.set(actor, x.get(actor) + (1 + actor.id % 7) / 16)
})
const schedule = Game.Schedule(Move)
const checksum = (world: typeof runtime) => {
  const value = world.checksum()
  if (!value.ok) throw new Error("Checksum failed")
  return value.value
}
const times: Record<string, number[]> = {}
const measure = <T>(name: string, action: () => T): T => {
  const start = performance.now()
  const result = action()
  const ms = performance.now() - start
  ;(times[name] ??= []).push(ms)
  return result
}
const memory = () => {
  global.gc?.()
  return process.memoryUsage()
}
assert(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred())).ok)
const initial = memory()
let bytes = 0
for (let tick = 1; tick <= ticks; tick++) {
  const point = measure("checkpoint", () => runtime.checkpoint(schedule))
  assert(measure("step", () => runtime.tick(schedule)).ok)
  if (tick % 30 !== 0) continue
  const expected = measure("checksum", () => checksum(runtime))
  const save = measure("snapshot", () => runtime.snapshot())
  if (!save.ok) throw new Error("Snapshot failed")
  const json = measure("stringify", () => JSON.stringify(save.value))
  bytes = Buffer.byteLength(json)
  const raw: unknown = measure("parse", () => JSON.parse(json))
  assert(measure("restore", () => replica.restore(raw)).ok)
  assert.equal(checksum(replica), expected)
  assert.equal(save.value.entities.length, n)
  for (const [i, entity] of save.value.entities.entries()) {
    assert.equal(entity.id, i + 1)
    assert.equal(entity.components[X.name], entity.id + tick * (1 + entity.id % 7) / 16)
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    assert(measure("rewind", () => runtime.rewind(point)).ok)
    assert(measure("replay", () => runtime.tick(schedule)).ok)
    assert.equal(checksum(runtime), expected)
  }
}
console.log(JSON.stringify({ n, ticks, bytes, initial, retained: memory(), times }))
