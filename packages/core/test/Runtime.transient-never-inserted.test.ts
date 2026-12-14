import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Debug, Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"

// A transient component set only at spawn is gone for good after a load:
// restored entities keep their saved components and have none of it.
const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Lost/Health")
const Position = Descriptor.TransientComponent<{ readonly x: number }>()("Lost/Position")
const Spark = Descriptor.TransientComponent<{ readonly life: number }>()("Lost/Spark")
const Hero = Descriptor.Tag("Lost/Hero")
const Root = Schema.defineRoot("Lost")
const Game = Schema.bind(Schema.fragment({ components: { Health, Position, Spark, Hero } }), Root)

const Spawn = Game.System("Lost/Spawn", { commands: Game.System.commands(Game.System.spawns(Health, Position)) }, ({ commands }) => {
  commands.spawn(Game.Command.spawn([Health, { hp: 3 }], [Position, { x: 0 }]))
})
const Move = Game.System("Lost/Move", {
  queries: { movers: Game.Query({ selection: { position: Game.Query.write(Position), health: Game.Query.read(Health) } }) }
}, ({ queries }) => {
  for (const batch of queries.movers.each()) {
    const { position } = batch
    for (let i = 0; i < batch.count; i++) position[i] = { x: position[i]!.x + 1 }
  }
})
// Puts Position back on every entity that gains Health, a restored one included.
const Place = Game.System("Lost/Place", {
  queries: { placed: Game.Query({ selection: { health: Game.Query.read(Health) }, filters: [Game.Query.added(Health)], without: [Position] }) },
  commands: Game.System.commands(Game.System.inserts(Position))
}, ({ queries, commands }) => {
  for (const batch of queries.placed.each()) {
    for (let i = 0; i < batch.count; i++) commands.insert(batch.entities[i]!, [Position, { x: 0 }])
  }
})
// Effects are transient throughout: nothing of them is saved.
const Emit = Game.System("Lost/Emit", { commands: Game.System.commands(Game.System.spawns(Spark)) }, ({ commands }) => {
  commands.spawn(Game.Command.spawn([Spark, { life: 10 }]))
})
const Fade = Game.System("Lost/Fade", {
  queries: { sparks: Game.Query({ selection: { spark: Game.Query.write(Spark) } }) }
}, ({ queries }) => {
  for (const batch of queries.sparks.each()) {
    const { spark } = batch
    for (let i = 0; i < batch.count; i++) spark[i] = { life: spark[i]!.life - 1 }
  }
})

const lost = (runtime: { readonly debug: { readonly describe: () => { readonly lints: ReadonlyArray<{ readonly code: string; readonly message: string }> } } }) =>
  runtime.debug.describe().lints.filter((lint) => lint.code === "transient-component-never-inserted")

const make = () => Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value

describe("transient-component-never-inserted", () => {
  it("warns when a transient component spawned next to saved ones is never inserted, naming both fixes", () => {
    const runtime = make()
    runtime.debug.nameSchedules({ setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Move) })
    expect(lost(runtime)).toEqual([{
      severity: "warning",
      code: "transient-component-never-inserted",
      subject: "Lost/Position",
      message: "Lost/Position is transient and set only when Lost/Spawn spawns it, and no described system inserts it: an entity restored from a save keeps its saved components but has no Lost/Position, and nothing puts it back, so the queries of Lost/Move stop matching it",
      fix: "if a save must keep Lost/Position, declare it with Descriptor.ConstructedComponent(schema); if it is rebuilt from saved state, insert it from a system that queries added(...) of a saved component, with Game.System.inserts(Lost/Position) in its commands"
    }])
  })

  it("is quiet once a system inserts it again", () => {
    const runtime = make()
    runtime.debug.nameSchedules({ setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Place, Move, Game.Schedule.applyDeferred()) })
    expect(lost(runtime)).toEqual([])
  })

  it("names the host when no described system spawns it", () => {
    const runtime = make()
    runtime.debug.nameSchedules({ update: Game.Schedule(Move) })
    expect(lost(runtime).map((lint) => [lint.code, lint.message.split(",")[0]])).toEqual([
      ["transient-component-never-inserted", "Lost/Position is transient and set only outside the described schedules"]
    ])
  })

  it("skips entities that are transient throughout", () => {
    const runtime = make()
    runtime.debug.nameSchedules({ update: Game.Schedule(Emit, Fade, Game.Schedule.applyDeferred()) })
    expect(lost(runtime)).toEqual([])
  })

  it("needs a game that saves entity data: a tag, a clock, or a random state alone is not one", () => {
    const Tagged = Schema.bind(Schema.fragment({ components: { Position, Hero } }), Schema.defineRoot("LostTags"))
    const SpawnHero = Tagged.System("Lost/SpawnHero", { commands: Tagged.System.commands(Tagged.System.spawns(Position, Hero)) }, ({ commands }) => {
      commands.spawn(Tagged.Command.spawn([Position, { x: 0 }], [Hero, {}]))
    })
    const Walk = Tagged.System("Lost/Walk", {
      queries: { heroes: Tagged.Query({ selection: { position: Tagged.Query.write(Position) }, with: [Hero] }) }
    }, () => {})
    const named = { setup: Tagged.Schedule(SpawnHero, Tagged.Schedule.applyDeferred()), update: Tagged.Schedule(Walk) }

    const prototype = Tagged.Runtime.make({ services: Tagged.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value
    prototype.debug.nameSchedules(named)
    expect(lost(prototype)).toEqual([])

    // Pinning a save fingerprint says the game saves: the hero would load without Position.
    const saving = Tagged.Runtime.make({
      services: Tagged.Runtime.services(),
      saves: Snapshot.migrations("0123456789abcdef"),
      debug: Debug.enable({ hostClock: HostClock.test() })
    }).value
    saving.debug.nameSchedules(named)
    expect(lost(saving).map((lint) => lint.code)).toEqual(["transient-component-never-inserted"])
  })

  it("says what a save round trip shows: restored entities lose it until a system inserts it", () => {
    const Movers = Game.Inspector("Lost/Movers", {
      queries: { movers: Game.Query({ selection: { position: Game.Query.read(Position) }, with: [Health] }) }
    }, ({ queries }) => queries.movers.count())
    const runtime = make()
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
    const saved = Snapshot.save(runtime)
    if (!saved.ok) throw new Error("the world saves")
    expect(Snapshot.restore(runtime, JSON.parse(JSON.stringify(saved.value))).ok).toBe(true)
    expect(runtime.inspect(Movers)).toBe(0)
    runtime.tick(Game.Schedule(Place, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(Movers)).toBe(1)
  })
})
