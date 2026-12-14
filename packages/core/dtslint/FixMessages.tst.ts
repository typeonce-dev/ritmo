import { Checkpoint, Debug, Descriptor, Entity, HostClock, Result, Schema } from "@typeonce/ritmo"
import type { RuntimeServices, ValidateScheduleArray } from "@typeonce/ritmo/Runtime"
import type { SystemAccessSpec } from "@typeonce/ritmo/System"
import { describe, expect, it } from "tstyche"
import { z } from "zod"

// Realistic mistakes whose compiler message names the cause and the fix.
// Each failing call sits next to the call that fixes it.

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Fix/Position")
const Health = Descriptor.TransientComponent(0)("Fix/Health")
const Score = Descriptor.TransientResource<number>()("Fix/Score")
const Lives = Descriptor.TransientResource<number>()("Fix/Lives")
const Audio = Descriptor.Service<{ readonly play: (sound: string) => void }>()("Fix/Audio")
const Log = Descriptor.Service<{ readonly log: (line: string) => void }>()("Fix/Log")
const ChildOf = Descriptor.Hierarchy("Fix/ChildOf", "Fix/Children")
const Targets = Descriptor.Relation("Fix/Targets", "Fix/TargetedBy")

const Root = Schema.defineRoot("Fix")
const Game = Schema.bind(Schema.fragment({
  components: { Position, Health },
  resources: { Score, Lives },
  relations: { ChildOf: ChildOf.relation, Targets: Targets.relation }
}), Root)
const Flow = Game.StateMachine("Fix/Flow", { Menu: {}, Playing: {} })

describe("system bodies", () => {
  it("return nothing or Result.failure, and are synchronous", () => {
    const spawns = Game.System.commands(Game.System.spawns(Position))
    Game.System("Fix/Spawn", { commands: spawns }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Position, { x: 1, y: 1 }]))
    })
    // @ts-expect-error a system returns nothing or Result.failure(...), and runs synchronously: wrap an expression body in braces
    Game.System("Fix/SpawnExpression", { commands: spawns }, ({ commands }) => commands.spawn(Game.Command.spawn([Position, { x: 1, y: 1 }])))
    // @ts-expect-error wrap an expression body in braces, and drop async
    Game.System("Fix/ReadExpression", { resources: { score: Game.System.readResource(Score) } }, ({ resources }) => resources.score.get())
    // @ts-expect-error a system returns nothing or Result.failure(...), and runs synchronously
    Game.System("Fix/Async", {}, async () => {})
    const Spend = Game.System("Fix/Spend", { resources: { score: Game.System.readResource(Score) } }, ({ resources }) =>
      resources.score.get() < 10 ? Result.failure("Poor" as const) : undefined)
    // The failure type is still inferred from the body.
    expect(Spend.run).type.toBeAssignableTo<(context: never) => Result.Result<unknown, "Poor"> | void>()
    expect(Spend.run).type.not.toBeAssignableTo<(context: never) => Result.Result<unknown, "Other"> | void>()
  })
})

describe("relation pairs", () => {
  it("register and declare the pair's relation, not the pair", () => {
    expect(Schema.fragment({ relations: { ChildOf: ChildOf.relation } }).relations.ChildOf).type.toBe<typeof ChildOf.relation>()
    // @ts-expect-error ChildOf is the pair Descriptor.Hierarchy(...) returns: register its relation, ChildOf.relation
    Schema.fragment({ relations: { ChildOf } })
    // @ts-expect-error Targets is the pair Descriptor.Relation(...) returns: register its relation, Targets.relation
    Schema.fragment({ relations: { Targets } })
    expect(Game.System.relates).type.toBeCallableWith(Targets.relation, ChildOf.relation)
    // @ts-expect-error Fix/Targets is passed as the pair Descriptor.Hierarchy/Relation(...) returns: pass the relation itself, the pair's .relation
    Game.System.relates(Targets)
  })
})

describe("spec keys", () => {
  it("name the access categories a system spec has", () => {
    // @ts-expect-error querys is not a system spec key: use queries, resources
    Game.System("Fix/Typo", { querys: {}, resources: { score: Game.System.readResource(Score) } }, () => {})
    Game.System("Fix/Spelled", { queries: {}, resources: { score: Game.System.readResource(Score) } }, () => {})
  })

  it("name pauseWhile, which takes the conditions that pause, for pauseWhen", () => {
    const playing = Game.Condition.inState(Flow, "Playing")
    const Read = Game.System("Fix/Read", { resources: { score: Game.System.readResource(Score) } }, () => {})
    // @ts-expect-error pauseWhen is not a system spec key: use pauseWhile, which takes the conditions that pause the system, not the ones it runs under
    Game.System("Fix/PauseWhen", { resources: { score: Game.System.readResource(Score) }, pauseWhen: [playing] }, () => {})
    Game.System("Fix/PauseWhile", { resources: { score: Game.System.readResource(Score) }, pauseWhile: [Game.Condition.not(playing)] }, () => {})
    // @ts-expect-error Did you mean 'pauseWhile'?
    Game.Schedule.pauseWhen([playing], Read)
    Game.Schedule.pauseWhile([Game.Condition.not(playing)], Read)
  })

  it("list every category of SystemAccessSpec", () => {
    // The message of an unknown key lists these: a new category updates it in `System.ts`.
    expect<keyof SystemAccessSpec>().type.toBe<
      | "queries" | "resources" | "events" | "services" | "machines" | "nextMachines" | "transitionEvents" | "removed"
      | "despawned" | "relationFailures" | "droppedRelations" | "commands" | "when" | "pauseWhile" | "transitions" | "local"
    >()
  })
})

describe("inspectors", () => {
  it("only read", () => {
    Game.Inspector("Fix/Positions", { queries: { all: Game.Query({ selection: { position: Game.Query.read(Position) } }) } }, () => 1)
    // @ts-expect-error an inspector only reads: select with Game.Query.read (or optional) instead of Game.Query.write
    Game.Inspector("Fix/Writes", { queries: { all: Game.Query({ selection: { position: Game.Query.write(Position) } }) } }, () => 1)
    const systemSpec = { resources: { score: Game.System.readResource(Score) }, commands: Game.System.commands(Game.System.spawns(Position)) }
    // @ts-expect-error commands is not an inspector spec key: an inspector only reads and accepts queries, resources, events, services, machines, transitionEvents, removed, despawned, relationFailures, or droppedRelations
    Game.Inspector("Fix/SystemSpec", systemSpec, () => 1)
  })
})

describe("query selections", () => {
  it("reject reserved batch keys count and entities, naming the fix", () => {
    Game.Query({
      selection: {
        // @ts-expect-error \"count\" is reserved on query batches: choose another selection slot name
        count: Game.Query.read(Health)
      }
    })
    Game.Query({
      selection: {
        // @ts-expect-error \"entities\" is reserved on query batches: choose another selection slot name
        entities: Game.Query.read(Position)
      }
    })
  })

  it("read a tag, which has no data to write", () => {
    const Player = Descriptor.Tag("Fix/Player")
    const Tagged = Schema.bind(Schema.fragment({ components: { Player, Health } }), Schema.defineRoot("FixTagged"))
    // @ts-expect-error Fix/Player is a tag, with no data to write: select it with Game.Query.read(Fix/Player), or list it in `with` to only require it
    Tagged.Query({ selection: { player: Tagged.Query.write(Player) } })
    Tagged.Query({ selection: { player: Tagged.Query.read(Player) } })
    Tagged.Query({ selection: { health: Tagged.Query.write(Health) }, with: [Player] })
  })
})

describe("query batches and matches", () => {
  const Wounded = Game.Query({ selection: { health: Game.Query.write(Health), position: Game.Query.read(Position) } })
  const Living = Game.Query({ selection: { health: Game.Query.write(Health) } })
  const heal = (health: import("@typeonce/ritmo/Query").WritableColumn<number>, count: number): void => {
    for (let i = 0; i < count; i++) health[i] = health[i]! + 1
  }

  it("loop a batch to count, and write only through a write slot's column", () => {
    const Readers = Game.Query({ selection: { health: Game.Query.read(Health) } })
    Game.System("Fix/Columns", { queries: { readers: Readers, living: Living } }, ({ queries }) => {
      for (const { count, health } of queries.readers.each()) {
        // @ts-expect-error Property 'length' does not exist on type 'ReadonlyColumn<number>'
        for (let i = 0; i < health.length; i++) void health[i]
        for (let i = 0; i < count; i++) void health[i]
        // @ts-expect-error this column is read-only: write a component through the column of a Game.Query.write(...) slot, and move an entity state with transition(...) or setRaw(...)
        heal(health, count)
      }
      for (const { count, health } of queries.living.each()) heal(health, count)
    })
  })

  it("use a match with the query that handed it out", () => {
    Game.System("Fix/Matches", { queries: { wounded: Wounded, living: Living } }, ({ queries }) => {
      const wounded = queries.wounded.single()
      if (!wounded.ok) return
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns
      queries.living.write(wounded.value, "health", 10)
      const living = queries.living.get(wounded.value)
      if (living.ok) queries.living.write(living.value, "health", 10)

      const only = queries.living.singleOptional()
      if (!only.ok) return
      // @ts-expect-error this match can be undefined: singleOptional() holds undefined when no entity matches, so check `value !== undefined` before using it
      queries.living.write(only.value, "health", 10)
      if (only.value !== undefined) queries.living.write(only.value, "health", 10)

      for (const { count, entities, health } of queries.living.each()) {
        for (let i = 0; i < count; i++) {
          // @ts-expect-error pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead
          queries.living.write(entities[i]!, "health", 10)
          health[i] = 10
        }
      }
    })
  })
})

describe("schema fragments", () => {
  it("take records keyed by name", () => {
    expect(Schema.fragment({ components: { Position } }).components.Position).type.toBe<typeof Position>()
    // @ts-expect-error components takes a record keyed by name, not an array: components: { Position, Health }
    Schema.fragment({ components: [Position] })
    // @ts-expect-error resources takes a record keyed by name, not an array: resources: { Score }
    Schema.fragment({ resources: [Score] })
  })
})

describe("value descriptors", () => {
  it("take the name in the second call, and 0 for numeric transient components", () => {
    expect(Descriptor.TransientComponent(0)("Fix/Name").name).type.toBe<"Fix/Name">()
    expect(Descriptor.TransientComponent<string>()("Fix/Text").name).type.toBe<"Fix/Text">()
    // @ts-expect-error pass 0 for a numeric transient component
    Descriptor.TransientComponent<number>()("Fix/Numeric")
    // @ts-expect-error the name goes in the second call: Descriptor.TransientComponent<Value>()(name)
    Descriptor.TransientComponent<string>("Fix/Name")
    // @ts-expect-error the name goes in the second call: Descriptor.TransientResource<Value>()(name)
    Descriptor.TransientResource<number>("Fix/Name")
    // @ts-expect-error the name goes in the second call: Descriptor.Event<Value>()(name)
    Descriptor.Event<number>("Fix/Name")
    // @ts-expect-error the name goes in the second call: Descriptor.Service<Value>()(name)
    Descriptor.Service<number>("Fix/Name")
  })

  it("type a struct's number field as number alone", () => {
    // @ts-expect-error target takes a number and something else, but a number field is stored in a Float64Array column, which holds only numbers: type it number, with a number that means absent (such as -1), or declare the component with Descriptor.TransientComponent<Value>()(name)
    Descriptor.TransientComponent({ target: 0 as number | undefined })("Fix/Target")
    expect(Descriptor.TransientComponent({ target: -1 })("Fix/Target").name).type.toBe<"Fix/Target">()
    expect(Descriptor.TransientComponent<{ readonly target: number | undefined }>()("Fix/Target").name).type.toBe<"Fix/Target">()
  })

  it("give a number schema numbers, or one object schema for a number or something else", () => {
    // @ts-expect-error this schema takes a number and a string, object, or array, and it may get a Float64Array column, which holds only numbers: give it numbers alone (z.number().nullable() if it can be absent), or make it a field of one object schema: Descriptor.ConstructedComponent(objectSchema)(name)
    Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))("Fix/Owner")
    expect(Descriptor.ConstructedComponent(z.int().nullable())("Fix/Owner").name).type.toBe<"Fix/Owner">()
    expect(Descriptor.ConstructedComponent(z.object({ owner: z.union([z.int(), z.string().min(2)]) }))("Fix/Owner").name).type.toBe<"Fix/Owner">()
    // @ts-expect-error kind takes a number and a string, object, or array, and it may get a Float64Array column, which holds only numbers: give it numbers alone (z.number().nullable() if it can be absent), or give the component one schema of the whole object: Descriptor.ConstructedComponent(objectSchema)(name)
    Descriptor.ConstructedComponent({ kind: z.union([z.literal(1), z.literal(2), z.literal("none")]), range: z.number() })("Fix/Aim")
    expect(Descriptor.ConstructedComponent({ kind: z.union([z.literal(1), z.literal(2)]).nullable(), range: z.number() })("Fix/Aim").name).type.toBe<"Fix/Aim">()
    expect(Descriptor.ConstructedComponent(z.object({ kind: z.union([z.literal(1), z.literal(2), z.literal("none")]), range: z.number() }))("Fix/Aim").name).type.toBe<"Fix/Aim">()
    // @ts-expect-error this schema decodes to any (z.any()), which may be a number or a string, and it may get a Float64Array column, which holds only numbers: give it a typed schema of the saved shape refined by its check, such as z.int().min(0).refine(check)
    Descriptor.ConstructedComponent(z.any().refine((value) => Number.isInteger(value)))("Fix/Level")
    expect(Descriptor.ConstructedComponent(z.int().min(0).refine((value) => value < 100))("Fix/Level").name).type.toBe<"Fix/Level">()
  })

  it("name the fix for a schema argument on every TypeScript version", () => {
    // TypeScript 7 prints only the last overload's error: these three printed a mismatch with a record of schemas.
    // @ts-expect-error the name goes in the second call: Descriptor.ConstructedComponent(schema)(name), or Descriptor.ConstructedComponent({ x: schema, y: schema })(name)
    Descriptor.ConstructedComponent("Fix/Name")
    // @ts-expect-error this schema decodes to unknown
    Descriptor.ConstructedComponent(z.custom((value) => value !== 1))
    // @ts-expect-error this schema changes its value when it decodes
    Descriptor.ConstructedComponent(z.number().transform(String))
    // @ts-expect-error pass one schema for a single value, or an object of field schemas for a struct
    Descriptor.ConstructedComponent(0)
  })
})

describe("ids", () => {
  it("take batch entities and QueryMatch directly as ids", () => {
    const Positions = Game.Query({ selection: { position: Game.Query.read(Position) } })
    const relates = Game.System.commands(Game.System.relates(ChildOf.relation))
    Game.System("Fix/Ids", { queries: { positions: Positions }, commands: relates }, ({ queries, commands, lookup }) => {
      for (const { count, entities } of queries.positions.each()) {
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!
          queries.positions.get(entity)
          lookup.related(entity, ChildOf.relation)
          commands.relate(entity, ChildOf.relation, entity)
        }
      }
      const one = queries.positions.single()
      if (one.ok) {
        const match = one.value
        queries.positions.get(match)
        lookup.related(match, ChildOf.relation)
        commands.relate(match, ChildOf.relation, match)
        expect(match).type.not.toHaveProperty("id")
        expect(match).type.not.toHaveProperty("data")
      }
    })
  })

  it("name Entity.isHandle(Root) when a plain number is passed where an id or handle is expected", () => {
    const Positions = Game.Query({ selection: { position: Game.Query.read(Position) } })
    const cmds = Game.System.commands(
      Game.System.inserts(Health),
      Game.System.relates(ChildOf.relation)
    )
    const isEntity = Entity.isHandle(Root)
    const plain = 42 as number
    Game.System("Fix/PlainNumberIds", { queries: { positions: Positions }, commands: cmds }, ({ queries, commands, lookup }) => {
      // @ts-expect-error check a stored number with Entity.isHandle(Root) first
      queries.positions.get(plain)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      queries.positions.children(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      queries.positions.descendants(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      lookup.related(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      lookup.relatedSources(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      lookup.ancestors(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      lookup.descendants(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      lookup.root(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      commands.insert(plain, [Health, 1])
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      commands.relate(plain, ChildOf.relation, plain)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      commands.unrelate(plain, ChildOf.relation)
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      commands.reorderChildren(plain, ChildOf.relation, [])
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      Game.Entity.handle(plain)
      // @ts-expect-error check a stored number with Entity.isHandle(Root) first
      Game.Entity.id(plain)
      const draft = Game.Command.spawn([Position, { x: 0, y: 0 }])
      // @ts-expect-error check a stored number with Entity.isHandle(Root)
      Game.Command.relate(draft, ChildOf.relation, plain)

      if (isEntity(plain)) {
        queries.positions.get(plain)
        // @ts-expect-error pass an entity id, not a Handle: resolve the handle with queries.x.get(handle) or unwrap it with Game.Entity.id(handle)
        lookup.related(plain, ChildOf.relation)
        // @ts-expect-error pass an entity id, not a Handle: resolve the handle with queries.x.get(handle) or unwrap it with Game.Entity.id(handle)
        commands.relate(plain, ChildOf.relation, Game.Entity.id(plain))
        const id = Game.Entity.id(plain)
        queries.positions.children(id, ChildOf.relation)
        queries.positions.descendants(id, ChildOf.relation)
        lookup.related(id, ChildOf.relation)
        lookup.relatedSources(id, ChildOf.relation)
        lookup.ancestors(id, ChildOf.relation)
        lookup.descendants(id, ChildOf.relation)
        lookup.root(id, ChildOf.relation)
        commands.insert(id, [Health, 1])
        commands.relate(id, ChildOf.relation, id)
        commands.unrelate(id, ChildOf.relation)
        commands.reorderChildren(id, ChildOf.relation, [id])
        // @ts-expect-error check a stored number with Entity.isHandle(Root)
        commands.reorderChildren(id, ChildOf.relation, [plain as number])
        Game.Entity.handle(id)
        Game.Command.relate(draft, ChildOf.relation, id)
      }
    })
  })

  it("compare entity ids across queries, matches, spawns, and handles of the same game without TS2367", () => {
    const Positions = Game.Query({ selection: { position: Game.Query.read(Position) } })
    const Healths = Game.Query({ selection: { health: Game.Query.write(Health) } })
    const NoPosition = Game.Query({ selection: { health: Game.Query.read(Health) }, without: [Position] })
    const Cared = Game.Query({
      selection: { position: Game.Query.read(Position), health: Game.Query.optional(Health) }
    })
    const OtherRoot = Schema.defineRoot("Fix/Other")
    const OtherGame = Schema.bind(Schema.fragment({ components: { Position } }), OtherRoot)
    const OtherPositions = OtherGame.Query({ selection: { position: OtherGame.Query.read(Position) } })

    const byId = <B extends { readonly count: number; readonly entities: { readonly [i: number]: number } }>(batches: ReadonlyArray<B>) => {
      const rows: Array<{ readonly batch: B; readonly i: number }> = []
      for (const batch of batches) for (let i = 0; i < batch.count; i++) rows.push({ batch, i })
      return rows
    }

    Game.System("Fix/CompareIds", {
      queries: { positions: Positions, healths: Healths, noPosition: NoPosition, cared: Cared },
      commands: Game.System.commands(Game.System.spawns(Position, Health))
    }, ({ queries, commands }) => {
      const caredRows = byId(queries.cared.each())
      const idOf = ({ batch, i }: (typeof caredRows)[number]) => batch.entities[i]!
      for (const { batch, i } of byId(queries.healths.each())) {
        const entity = batch.entities[i]!
        caredRows.filter((row) => idOf(row) !== entity)
      }
      for (const pb of queries.positions.each()) {
        const pe = pb.entities[0]!
        for (const hb of queries.healths.each()) {
          void (pe === hb.entities[0]!)
        }
        for (const nb of queries.noPosition.each()) {
          void (pe === nb.entities[0]!)
        }
        const s1 = commands.spawn(Game.Command.spawn([Position, { x: 0, y: 0 }]))
        const s2 = commands.spawn(Game.Command.spawn([Health, 10]))
        void (s1 === s2)
        void (s1 === pe)
        const handlePlain = Game.Entity.handle(pe)
        const handlePos = Game.Entity.handle(pe, Position)
        const handleHealth = Game.Entity.handle(pe, Health)
        void (handlePlain === handlePos)
        void (handlePos === handleHealth)
        // @ts-expect-error have no overlap
        void (pe === handlePos)
        OtherGame.System("Fix/CompareOther", { queries: { other: OtherPositions } }, ({ queries: oq }) => {
          for (const ob of oq.other.each()) {
            const oe = ob.entities[0]!
            // @ts-expect-error have no overlap
            void (pe === oe)
            // @ts-expect-error have no overlap
            void (handlePos === OtherGame.Entity.handle(oe, Position))
          }
        })
      }
      const m1 = queries.positions.single()
      const m2 = queries.healths.single()
      if (m1.ok && m2.ok) {
        void (m1.value === m2.value)
        for (const hb of queries.healths.each()) void (m1.value === hb.entities[0]!)
      }
    })
  })
})

describe("transition schedules", () => {
  it("run from applyStateTransitions, not on their own", () => {
    const EnterPlaying = Game.Schedule.onEnter(Flow, "Playing", [])
    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Menu" })),
      debug: Debug.enable({ hostClock: HostClock.test() })
    }).value
    const checkpoints = Checkpoint.make(runtime)
    runtime.tick(Game.Schedule(Game.Schedule.applyStateTransitions(Game.Schedule.transitions(EnterPlaying))))
    // @ts-expect-error onEnter, onExit, and onTransition schedules run when their machine changes state: bundle them with Game.Schedule.transitions(...) and pass that to Game.Schedule.applyStateTransitions(...)
    runtime.tick(EnterPlaying)
    // @ts-expect-error bundle them with Game.Schedule.transitions(...) and pass that to Game.Schedule.applyStateTransitions(...)
    runtime.tryTick(EnterPlaying)
    // @ts-expect-error bundle them with Game.Schedule.transitions(...) and pass that to Game.Schedule.applyStateTransitions(...)
    checkpoints.take(EnterPlaying)
    // @ts-expect-error bundle them with Game.Schedule.transitions(...) and pass that to Game.Schedule.applyStateTransitions(...)
    runtime.debug.beginFrame(EnterPlaying)
    // @ts-expect-error bundle them with Game.Schedule.transitions(...) and pass that to Game.Schedule.applyStateTransitions(...)
    Game.Schedule(EnterPlaying)
  })
})

describe("runtime requirements", () => {
  it("name every missing one at tick, and where to provide it", () => {
    const Needs = Game.System("Fix/Needs", {
      resources: { score: Game.System.readResource(Score), lives: Game.System.readResource(Lives) },
      services: { audio: Game.System.service(Audio), log: Game.System.service(Log) },
      machines: { flow: Game.System.machine(Flow) }
    }, () => {})
    const update = Game.Schedule(Needs)
    const provided = Game.Runtime.make({
      services: Game.Runtime.services(Game.Runtime.service(Audio, { play: () => {} }), Game.Runtime.service(Log, { log: () => {} })),
      resources: { Score: 0, Lives: 3 },
      machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Menu" }))
    }).value
    provided.tick(update)
    const bare = Game.Runtime.make({ services: Game.Runtime.services() }).value
    // The message is a property name, which the compiler prints whole: its end comes after all five.
    // @ts-expect-error machine Fix/Flow: add to Game.Runtime.make({ resources: { Key: value }, services: Game.Runtime.services(Game.Runtime.service(Descriptor, implementation)), machines: Game.Runtime.machines(Game.Runtime.machine(Machine, initial)) })
    bare.tick(update)
    type Message = keyof ValidateScheduleArray<readonly [typeof update], {}, {}, {}>
    expect<Message>().type.toBeAssignableTo<`the runtime is missing resource ${string}, resource ${string}, service ${string}, service ${string}, machine Fix/Flow: ${string}`>()
    expect<Message>().type.toBeAssignableTo<`${string}resource Fix/Score${string}`>()
    expect<Message>().type.toBeAssignableTo<`${string}resource Fix/Lives${string}`>()
    expect<Message>().type.toBeAssignableTo<`${string}service Fix/Audio${string}`>()
    expect<Message>().type.toBeAssignableTo<`${string}service Fix/Log${string}`>()
  })
})

describe("runtime provisions", () => {
  it("are built with Game.Runtime.services and Game.Runtime.machines", () => {
    Game.Runtime.make({ services: Game.Runtime.services() })
    // @ts-expect-error services are built with Game.Runtime.services(Game.Runtime.service(Descriptor, implementation)), or Game.Runtime.services() when there are none
    Game.Runtime.make({ services: {} })
    // @ts-expect-error services are built with Game.Runtime.services(Game.Runtime.service(Descriptor, implementation))
    Game.Runtime.make({ services: { "Fix/Audio": { play: () => {} } } })
    Game.Runtime.make({ services: Game.Runtime.services(), machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Menu" })) })
    // @ts-expect-error machines are started with Game.Runtime.machines(Game.Runtime.machine(Machine, initial)), or left out when there are none
    Game.Runtime.make({ services: Game.Runtime.services(), machines: {} })
    // A helper that forwards its services still compiles.
    const makeRuntime = <const Services extends RuntimeServices>(services: Services) => Game.Runtime.make({ services })
    expect(makeRuntime(Game.Runtime.services(Game.Runtime.service(Audio, { play: () => {} }))).value.services).type.toBe<{ readonly "Fix/Audio": { readonly play: (sound: string) => void } }>()
  })
})
