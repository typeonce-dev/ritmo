import { Descriptor, Schema } from "@typeonce/ritmo"
import * as Runtime from "@typeonce/ritmo/Runtime"
import { describe, expect, it } from "tstyche"

// The unbound functions under test are internal: the public modules export their types only.
declare const RuntimeValues: typeof import("../src/internal/modules/Runtime.ts")

const Freeze = Descriptor.TransientResource<{ readonly remaining: number }>()("CheckTypes/Freeze")
const Enemy = Descriptor.Tag("CheckTypes/Enemy")
const Health = Descriptor.TransientComponent<number>()("CheckTypes/Health")
const Ping = Descriptor.Event<number>()("CheckTypes/Ping")
const Clock = Descriptor.Service<{ readonly now: () => number }>()("CheckTypes/Clock")

const Root = Schema.defineRoot("CheckTypes")
const Game = Schema.bind(Schema.fragment({ components: { Enemy, Health }, resources: { Freeze }, events: { Ping } }), Root)
const Flow = Game.StateMachine("CheckTypes/Flow", { Playing: {}, Over: {} })

const OtherFreeze = Descriptor.TransientResource<number>()("CheckTypes/OtherFreeze")
const OtherRoot = Schema.defineRoot("CheckTypes/Other")
const Other = Schema.bind(Schema.fragment({ resources: { OtherFreeze } }), OtherRoot)
const OtherFlow = Other.StateMachine("CheckTypes/OtherFlow", { A: {}, B: {} })

const Noop = Game.System("CheckTypes/Noop", {}, () => {})

describe("Game.Condition.check", () => {
  it("types the predicate context from the declared reads, read-only", () => {
    Game.Condition.check("typed", {
      resources: { freeze: Game.System.readResource(Freeze) },
      machines: { flow: Game.System.machine(Flow) },
      queries: { enemies: Game.Query({ selection: { health: Game.Query.read(Health) }, with: [Enemy] }) }
    }, (context) => {
      expect(context.resources.freeze.get().remaining).type.toBe<number>()
      expect(context.machines.flow.get()).type.toBe<{ readonly _tag: "Playing" } | { readonly _tag: "Over" }>()
      expect(context.queries.enemies.data.health.get(context.queries.enemies.each()[0]!)).type.toBe<number>()
      // @ts-expect-error Property 'set' does not exist on type 'ResourceReadView<{ readonly remaining: number; }>'.
      context.resources.freeze.set({ remaining: 0 })
      // @ts-expect-error Property 'events' does not exist on type 'CheckContext<SystemSpec<SchemaDefinition<{ readonly Enemy
      context.events
      // @ts-expect-error Property 'services' does not exist on type 'CheckContext<SystemSpec<SchemaDefinition<{ readonly Enemy
      context.services
      // @ts-expect-error Property 'commands' does not exist on type 'CheckContext<SystemSpec<SchemaDefinition<{ readonly Enemy
      context.commands
      return true
    })
  })

  it("rejects reads that consume or advance a cursor, services, and unknown categories", () => {
    // @ts-expect-error Object literal may only specify known properties, and 'events' does not exist in type
    Game.Condition.check("events", { events: { ping: Game.System.readEvent(Ping) } }, () => true)
    // @ts-expect-error Object literal may only specify known properties, and 'services' does not exist in type
    Game.Condition.check("services", { services: { clock: Game.System.service(Clock) } }, () => true)
    // @ts-expect-error Object literal may only specify known properties, and 'removed' does not exist in type
    Game.Condition.check("removed", { removed: { enemy: Game.System.readRemoved(Enemy) } }, () => true)
    // @ts-expect-error Object literal may only specify known properties, and 'despawned' does not exist in type
    Game.Condition.check("despawned", { despawned: { entities: Game.System.readDespawned() } }, () => true)
    // @ts-expect-error Object literal may only specify known properties, and 'transitionEvents' does not exist in type
    Game.Condition.check("transitions", { transitionEvents: { flow: Game.System.readTransitionEvent(Flow) } }, () => true)
    // @ts-expect-error a check cannot write resources: use Game.System.readResource
    Game.Condition.check("writes", { resources: { freeze: Game.System.writeResource(Freeze) } }, () => true)
    // @ts-expect-error Object literal may only specify known properties, and 'commands' does not exist in type
    Game.Condition.check("unknown", { commands: {} }, () => true)
    const withEvents = { resources: { freeze: Game.System.readResource(Freeze) }, events: { ping: Game.System.readEvent(Ping) } }
    // @ts-expect-error events is not a check spec key: a check reads committed values without a cursor and accepts only queries, resources, or machines
    Game.Condition.check("spreadEvents", withEvents, () => true)
  })

  it("rejects queries that write or filter on changes", () => {
    Game.Condition.check("writeQuery", {
      // @ts-expect-error a check only reads: select with Game.Query.read (or optional) instead of Game.Query.write
      queries: { enemies: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, () => true)
    Game.Condition.check("changedQuery", {
      // @ts-expect-error a check owns no cursor and cannot use added/changed query filters: use a stateless query here, and filter on changes in the gated system
      queries: { enemies: Game.Query({ selection: { health: Game.Query.read(Health) }, filters: [Game.Query.changed(Health)] }) }
    }, () => true)
    Game.Condition.check("addedQuery", {
      // @ts-expect-error a check owns no cursor and cannot use added/changed query filters: use a stateless query here, and filter on changes in the gated system
      queries: { enemies: Game.Query({ selection: { health: Game.Query.read(Health) }, filters: [Game.Query.added(Health)] }) }
    }, () => true)
  })

  it("rejects descriptors of another game and non-boolean predicates", () => {
    // @ts-expect-error Type '"CheckTypes/OtherFreeze"' is not assignable to type '"CheckTypes/Freeze"'.
    Game.Condition.check("foreignResource", { resources: { freeze: Other.System.readResource(OtherFreeze) } }, () => true)
    // @ts-expect-error Type 'RootToken<"CheckTypes/Other">' is not assignable to type 'RootToken<"CheckTypes">'
    Game.Condition.check("foreignMachine", { machines: { flow: Other.System.machine(OtherFlow) } }, () => true)
    Game.Condition.check("notBoolean", { resources: { freeze: Game.System.readResource(Freeze) } },
      // @ts-expect-error Type 'number' is not assignable to type 'boolean'.
      ({ resources }) => resources.freeze.get().remaining)
  })

  it("makes what it reads a requirement, through not/and/or, system `when`, and Schedule.when", () => {
    const frozen = Game.Condition.check("frozen", { resources: { freeze: Game.System.readResource(Freeze) } }, ({ resources }) => resources.freeze.get().remaining > 0)
    const gatedSystem = Game.System("CheckTypes/Gated", { when: [Game.Condition.not(frozen)] }, () => {})
    const group = Game.Schedule.when([Game.Condition.and(frozen, Game.Condition.inState(Flow, "Playing"))], Noop)

    const withoutFreeze = Game.Runtime.make({ services: RuntimeValues.services(), machines: RuntimeValues.machines(RuntimeValues.machine(Flow, { _tag: "Playing" })) }).value
    // @ts-expect-error the runtime is missing resource CheckTypes/Freeze
    withoutFreeze.tick(Game.Schedule(gatedSystem))
    // @ts-expect-error the runtime is missing resource CheckTypes/Freeze
    withoutFreeze.tick(group)

    const ready = Game.Runtime.make({
      services: RuntimeValues.services(),
      resources: { Freeze: { remaining: 0 } },
      machines: RuntimeValues.machines(RuntimeValues.machine(Flow, { _tag: "Playing" }))
    }).value
    expect(ready.tick(Game.Schedule(gatedSystem, group)).ok).type.toBe<boolean>()
  })

  it("makes what a pauseWhile condition reads a requirement, on a system and on Schedule.pauseWhile", () => {
    const frozen = Game.Condition.check("frozen", { resources: { freeze: Game.System.readResource(Freeze) } }, ({ resources }) => resources.freeze.get().remaining > 0)
    const pausedSystem = Game.System("CheckTypes/Paused", { pauseWhile: [frozen] }, () => {})
    const pausedGroup = Game.Schedule.pauseWhile([frozen, Game.Condition.inState(Flow, "Playing")], Noop)
    expect(pausedGroup).type.toBe(Game.Schedule.when([frozen, Game.Condition.inState(Flow, "Playing")], Noop))

    const withoutFreeze = Game.Runtime.make({ services: RuntimeValues.services(), machines: RuntimeValues.machines(RuntimeValues.machine(Flow, { _tag: "Playing" })) }).value
    // @ts-expect-error the runtime is missing resource CheckTypes/Freeze
    withoutFreeze.tick(Game.Schedule(pausedSystem))
    // @ts-expect-error the runtime is missing resource CheckTypes/Freeze
    withoutFreeze.tick(pausedGroup)
  })
})
