import { describe, expect, it } from "vitest"
import { Checkpoint, Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"

const Position = Descriptor.TransientComponent<{ x: number }>()("AnyOf/Position")
const Sprite = Descriptor.TransientComponent<string>()("AnyOf/Sprite")
const Paved = Descriptor.TransientComponent<{}>()("AnyOf/Paved")

const Root = Schema.defineRoot("AnyOf")
const Game = Schema.bind(Schema.fragment({ components: { Position, Sprite, Paved } }), Root)

const makeRuntime = () => Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value

const Redraw = Game.Query({
  selection: { position: Game.Query.read(Position) },
  filters: [Game.Query.anyOf(Game.Query.changed(Position), Game.Query.changed(Sprite))]
})

const observer = () => {
  const runs: Array<Array<number>> = []
  const system = Game.System("AnyOf/Observer", { queries: { redraw: Redraw } }, ({ queries }) => {
    runs.push(queries.redraw.rows().map((row) => row.values.position.x))
  })
  return { system, runs }
}

const spawn = (count: number) => Game.System("AnyOf/Spawn", {
  commands: Game.System.commands(Game.System.spawns(Position, Sprite))
}, ({ commands }) => {
  for (let x = 0; x < count; x++) {
    commands.spawn(Game.Command.spawn([Position, { x }], [Sprite, "idle"]))
  }
})

const touch = (name: string, pick: (x: number) => boolean, slot: "position" | "sprite") =>
  Game.System(name, {
    queries: {
      all: Game.Query({ selection: { position: Game.Query.write(Position), sprite: Game.Query.write(Sprite) } })
    }
  }, ({ queries }) => {
    for (const { count, position, sprite } of queries.all.each()) {
      for (let i = 0; i < count; i++) {
        const pos = position[i]!
        if (!pick(pos.x)) continue
        if (slot === "position") position[i] = { x: pos.x }
        else sprite[i] = "hit"
      }
    }
  })

describe("Game.Query.anyOf", () => {
  it("matches an entity once when any member passes", () => {
    const reader = observer()
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(spawn(3), Game.Schedule.applyDeferred(), reader.system))
    runtime.tick(Game.Schedule(
      touch("AnyOf/MovePosition", (x) => x === 0, "position"),
      touch("AnyOf/RestyleSprite", (x) => x === 0 || x === 2, "sprite"),
      reader.system
    ))
    runtime.tick(Game.Schedule(reader.system))

    // First run sees everything; then entity 0 (both changed) once and entity 2 (sprite only).
    expect(reader.runs).toEqual([[0, 1, 2], [0, 2], []])
  })

  it("mixes added and changed members, and combines with other filters by AND", () => {
    const seen: Array<Array<number>> = []
    const Index = Game.System("AnyOf/Index", {
      queries: {
        tiles: Game.Query({
          selection: { position: Game.Query.read(Position) },
          filters: [Game.Query.anyOf(Game.Query.added(Paved), Game.Query.changed(Sprite)), Game.Query.changed(Position)]
        })
      }
    }, ({ queries }) => {
      seen.push(queries.tiles.rows().map((row) => row.values.position.x))
    })
    const Pave = Game.System("AnyOf/Pave", {
      queries: { all: Game.Query({ selection: { position: Game.Query.read(Position) } }) },
      commands: Game.System.commands(Game.System.inserts(Paved))
    }, ({ queries, commands }) => {
      for (const { count, entities, position } of queries.all.each()) {
        for (let i = 0; i < count; i++) {
          if (position[i]!.x === 1) commands.insert(entities[i]!, [Paved, {}])
        }
      }
    })
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(spawn(3), Game.Schedule.applyDeferred(), Index))
    // Paved is added to 1, but its Position did not change: the second filter rejects it.
    runtime.tick(Game.Schedule(Pave, Game.Schedule.applyDeferred(), Index))
    // Position changes on 1 and 2, but neither was paved or restyled since Index's previous run.
    runtime.tick(Game.Schedule(touch("AnyOf/Move12", (x) => x >= 1, "position"), Index))
    // Position and Sprite change on 2: both filters pass.
    runtime.tick(Game.Schedule(touch("AnyOf/Move2", (x) => x === 2, "position"), touch("AnyOf/Restyle2", (x) => x === 2, "sprite"), Index))
    expect(seen).toEqual([[0, 1, 2], [], [], [2]])
  })

  it("is described as one any-of entry", () => {
    const reader = observer()
    const runtime = makeRuntime()
    runtime.debug.nameSchedules({ update: Game.Schedule(reader.system) })
    const query = runtime.debug.describe().systems[0]?.queries[0]
    expect(query?.anyOf).toEqual([{ added: [], changed: ["AnyOf/Position", "AnyOf/Sprite"] }])
    expect(query?.changed).toEqual([])
  })
})

it("shares exact anyOf intervals without sharing reader progress or branch history", () => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
  const checkpoints = Checkpoint.make(runtime, { window: 4 })
  const fast = observer()
  const runs: number[][] = []
  const other = Game.System("AnyOf/Paused", { queries: { redraw: Redraw } }, ({ queries }) => {
    runs.push(queries.redraw.rows().map((row) => row.values.position.x))
  })
  const paused = { system: other, runs }
  const frame = Game.Schedule(fast.system, paused.system)
  expect(runtime.tick(Game.Schedule(spawn(40), Game.Schedule.applyDeferred())).ok).toBe(true)
  expect(runtime.tick(frame).ok).toBe(true)
  const first = touch("AnyOf/First", (x) => x === 3, "position")
  const second = touch("AnyOf/Second", (x) => x === 37, "sprite")
  expect(runtime.tick(Game.Schedule(first, fast.system)).ok).toBe(true)
  expect(runtime.tick(Game.Schedule(fast.system)).ok).toBe(true)
  expect(runtime.tick(Game.Schedule(second, fast.system, paused.system)).ok).toBe(true)
  expect(fast.runs.slice(1)).toEqual([[3], [], [37]])
  expect(paused.runs[1]).toEqual([3, 37])

  const point = checkpoints.take(frame)
  for (const x of [7, 11, 7]) {
    expect(checkpoints.rewind(point).ok).toBe(true)
    const update = touch("AnyOf/Branch", (index) => index === x, "position")
    expect(runtime.tick(Game.Schedule(update, fast.system, paused.system)).ok).toBe(true)
    expect(fast.runs.at(-1)).toEqual([x])
    expect(paused.runs.at(-1)).toEqual([x])
  }
})
