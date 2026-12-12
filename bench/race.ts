// Public headless race workload. Node 24, see bench/race.py.
// Progress is in integer track units. Racing lines repeat every 4096.
// Cars accelerate, brake and change lanes. A car in the same lane close
// behind another car gets a drafting bonus. All decisions use the grid
// at the start of the tick. Every lap crossing emits one ordered event.
import assert from "node:assert/strict"
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const count = Number(process.argv[2])
const seed = Number(process.argv[3])
assert([1, 6].includes(count) && Number.isSafeInteger(seed))
const Car = Descriptor.ConstructedComponent(z.object({
  distance: z.number().int(), speed: z.number().int(), lane: z.number().int()
}))("Race/Car")
const Lap = Descriptor.Event<number>()("Race/Lap")
const Input = Descriptor.Service<{ snapshot(): number }>()("Race/Input")
const Game = Schema.bind(Schema.fragment({ components: { Car }, events: { Lap } }), Schema.defineRoot("Race"))
let input = 0
const make = () => Game.Runtime.make({
  services: Game.Runtime.services(Game.Runtime.service(Input, { snapshot: () => input })), checkpoints: 8
}).value
const Seed = Game.System("Race/Grid", {
  commands: Game.System.commands(Game.System.spawns(Car))
}, ({ commands }) => {
  for (let id = 1; id <= count; id++) {
    commands.spawn(Game.Command.spawn([Car, { distance: 9 * id, speed: id, lane: id % 2 }]))
  }
})
const Move = Game.System("Race/Move", {
  queries: { grid: Game.Query({ selection: { car: Game.Query.write(Car) } }) },
  events: { lap: Game.System.writeEvent(Lap) },
  services: { input: Game.System.consumeService(Input) }
}, ({ queries: { grid }, events, services }) => {
  const throttle = services.input.snapshot()
  const { car } = grid.data
  const actors = grid.each()
  const old = actors.map(e => car.get(e))
  for (const e of actors) {
    const prev = car.get(e)
    const code = (throttle >>> (e.id * 3)) & 7
    const drafting = old.some(other => {
      const gap = (other.distance - prev.distance) & 4095
      return other.lane === prev.lane && gap > 0 && gap <= 90
    })
    const speed = Math.min(72, Math.max(1, prev.speed + code - 3 + Number(drafting)))
    const distance = prev.distance + speed
    const lane = code === 7 ? (prev.lane + 1) % 3 : prev.lane
    car.set(e, { distance, speed, lane })
    if (Math.floor(distance / 4096) !== Math.floor(prev.distance / 4096)) events.lap.emit(e.id)
  }
})
let laps: readonly number[] = []
const ReadLaps = Game.System("Race/Laps", {
  events: { lap: Game.System.readEvent(Lap) }
}, ({ events }) => {
  laps = events.lap.all()
})
const View = Game.Inspector("Race/View", {
  queries: { grid: Game.Query({ selection: { car: Game.Query.read(Car) } }) }
}, ({ queries: { grid } }) => {
  const { car } = grid.data
  return grid.each().map(e => {
    const state = car.get(e)
    return [e.id, state.distance, state.speed, state.lane]
  })
})
const schedule = Game.Schedule(Move, ReadLaps)
const runtime = make()
assert(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok)
const peer = make()
const checksum = (world: typeof runtime) => {
  const result = world.checksum()
  if (!result.ok) throw new Error("Race checksum failed")
  return result.value
}
let save = ""
const digests: string[] = []
const samples: number[] = []
const extract: number[] = []
const rollback: number[] = []
const periodic: number[] = []
let tape = seed
let draftCount = 0
let lapCount = 0
// Independent model. No runtime handles or closures shared with the systems.
let expected = Array.from({ length: count }, (_, i) => [i + 1, 9 * (i + 1), i + 1, (i + 1) % 2])
for (let tick = 1; tick <= 1320; tick++) {
  tape = (Math.imul(tape, 1664525) + 1013904223) >>> 0
  const crossed: number[] = []
  const next = expected.map(row => {
    const id = row[0]!
    const position = row[1]!
    const turn = Math.floor(tape / 8 ** id) % 8
    let bonus = 0
    for (const car of expected) {
      if (row[3] !== car[3]) continue
      const gap = (car[1]! % 4096 + 4096 - position % 4096) % 4096
      if (gap >= 1 && gap < 91) bonus = 1
    }
    draftCount += bonus
    const speed = Math.max(1, Math.min(72, row[2]! - 3 + turn + bonus))
    if (position % 4096 + speed >= 4096) crossed.push(id)
    return [id, position + speed, speed, (row[3]! + Number(turn === 7)) % 3]
  })
  if (tick % 79 === 0) {
    const start = performance.now()
    const mark = runtime.checkpoint(schedule)
    input = tape ^ 0xffffff
    assert(runtime.tick(schedule).ok)
    assert(runtime.rewind(mark).ok)
    rollback.push(performance.now() - start)
    assert.deepEqual(runtime.inspect(View), expected)
  }
  input = tape
  const start = performance.now()
  runtime.checkpoint(schedule)
  const result = runtime.tick(schedule)
  const elapsed = performance.now() - start
  assert(result.ok)
  const viewStart = performance.now()
  const view = runtime.inspect(View)
  const viewMs = performance.now() - viewStart
  assert.deepEqual(view, next)
  assert.deepEqual(laps, crossed)
  lapCount += crossed.length
  expected = next
  if (tick > 120) {
    samples.push(elapsed)
    extract.push(viewMs)
  }
  if (tick % 30 === 0) {
    const digestStart = performance.now()
    const digest = checksum(runtime)
    periodic.push(performance.now() - digestStart)
    digests.push(digest)
    if (tick === 300) {
      const snapshot = runtime.snapshot()
      if (!snapshot.ok) throw new Error("Race snapshot failed")
      save = JSON.stringify(snapshot.value)
      const raw: unknown = JSON.parse(process.argv[4] ?? save)
      assert(peer.restore(raw).ok)
      assert.deepEqual(peer.inspect(View), expected)
      assert.equal(checksum(peer), digest)
    }
  }
  if (tick > 300 && tick <= 360) {
    assert(peer.tick(schedule).ok)
    assert.deepEqual(peer.inspect(View), expected)
    assert.deepEqual(laps, crossed)
    assert.equal(checksum(peer), checksum(runtime))
  }
}
assert(lapCount > 0 && (count === 1 ? draftCount === 0 : draftCount > 0))
console.log(JSON.stringify({ count, seed, samples, extract, rollback, periodic, digests, save, lapCount, draftCount }))
