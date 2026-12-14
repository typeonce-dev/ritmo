import { Condition, Descriptor, Entity, Events, Machine, Schema } from "@typeonce/ritmo"
import type * as Runtime from "@typeonce/ritmo/Runtime"
import { describe, expect, it } from "tstyche"

const Ping = Descriptor.Event<number>()("Types/Ping")
const Outside = Descriptor.Event<number>()("Types/Outside")
const Ready = Descriptor.TransientResource<boolean>()("Types/Ready")
const Position = Descriptor.TransientComponent(0)("Types/Position")
const Root = Schema.defineRoot("HostTypes")
const Game = Schema.bind(Schema.fragment({ events: { Ping }, resources: { Ready }, components: { Position } }), Root)
const ready = Condition.check(Game, "Types/Ready", { resources: { ready: Game.System.readResource(Ready) } }, ({ resources }) => resources.ready.get())

describe("host APIs", () => {
  it("infers local state and requires a factory", () => {
    Game.System("Types/Local", { local: () => ({ buffer: new Array<number>() }) }, ({ local }) => {
      expect(local).type.toBe<{ buffer: Array<number> }>()
      local.buffer.push(1)
      // @ts-expect-error Property 'missing' does not exist
      local.missing
    })
    Game.System("Types/NoLocal", {}, ({ local }) => { expect(local).type.toBe<undefined>() })
    const optional: { local?: () => { runs: number } } = {}
    Game.System("Types/OptionalLocal", optional, ({ local }) => {
      expect(local).type.toBe<{ runs: number } | undefined>()
      // @ts-expect-error 'local' is possibly 'undefined'
      local.runs++
      if (local !== undefined) local.runs++
    })
    const conditional = (access: { local: () => { runs: number } } | {}) => {
      Game.System("Types/ConditionalLocal", access, ({ local }) => {
        expect(local).type.toBe<{ runs: number } | undefined>()
      })
    }
    conditional({})
    conditional({ local: () => ({ runs: 0 }) })
    // @ts-expect-error is not assignable to type '() => unknown'
    Game.System("Types/BadFactory", { local: {} }, () => {})
  })

  it("carries pause requirements through nesting and rejects foreign conditions", () => {
    const system = Game.System("Types/Run", {}, () => {})
    const gated = Game.Schedule.when([ready], Game.Schedule.pauseWhile([Condition.not(ready)], system))
    const missing = Game.Runtime.make({ services: Game.Runtime.services() }).value
    // @ts-expect-error the runtime is missing resource
    missing.tick(gated)
    const supplied = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Ready: true } }).value
    supplied.tick(gated)
    const Other = Schema.bind(Schema.fragment({ resources: { Ready } }), Schema.defineRoot("Other"))
    const mode = Machine.make(Other, "Other/Mode", { Playing: {} })
    // @ts-expect-error Type '"Other"' is not assignable to type '"HostTypes"'.
    Game.Schedule.pauseWhile([Condition.inState(mode, "Playing")], system)
  })

  it("accepts only schema events and their payloads", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    expect(Events.send(runtime, Ping, 1)).type.toBe<void>()
    // @ts-expect-error is not assignable to parameter of type 'number'
    Events.send(runtime, Ping, "bad")
    // @ts-expect-error is not assignable to parameter of type
    Events.send(runtime, Outside, 1)
    // @ts-expect-error is not assignable to parameter of type
    Events.send(runtime, Ready, true)
  })

  it("reads only schema events back, as read-only records", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const pings = Events.reader(runtime, Ping)
    expect(pings).type.toBe<Runtime.EventReader<number>>()
    expect(pings.take()).type.toBe<ReadonlyArray<Runtime.EventRecord<number>>>()
    expect(pings.lost()).type.toBe<Runtime.EventsLost | undefined>()
    expect<NonNullable<ReturnType<typeof pings.lost>>["reason"]>().type.toBe<"unread" | "restore" | "rewind">()
    const Moved = Descriptor.Event<{ x: number }>()("Types/Moved")
    const Moves = Schema.bind(Schema.fragment({ events: { Moved } }), Schema.defineRoot("MovesTypes"))
    const moves = Events.reader(Moves.Runtime.make({ services: Moves.Runtime.services() }).value, Moved)
    const [record] = moves.take()
    // @ts-expect-error Cannot assign to 'x' because it is a read-only property
    record!.value.x = 1
    // @ts-expect-error Cannot assign to 'tick' because it is a read-only property
    record!.tick = 1
    // @ts-expect-error parameter of type 'Descriptor<"event", "Types/Ping", number>'
    Events.reader(runtime, Outside)
    // @ts-expect-error parameter of type 'Descriptor<"event", "Types/Ping", number>'
    Events.reader(runtime, Ready)
  })

  it("keeps numeric brands, roots, ids, and intents distinct", () => {
    const id = 1 as Entity.EntityId<typeof Root>
    const handle = Game.Entity.handle(id, Position)
    expect(id).type.toBeAssignableTo<number>()
    expect(handle).type.toBe<Entity.Handle<typeof Root, typeof Position>>()
    expect(handle).type.toBeAssignableTo<number>()
    expect<number>().type.not.toBeAssignableTo<typeof id>()
    expect<number>().type.not.toBeAssignableTo<typeof handle>()
    expect<typeof handle>().type.not.toBeAssignableTo<typeof id>()
    expect<Entity.Handle<Schema.RootToken<"Other">, typeof Position>>().type.not.toBeAssignableTo<typeof handle>()
    const Health = Descriptor.TransientComponent(0)("Types/Health")
    expect<Entity.Handle<typeof Root, typeof Health>>().type.not.toBeAssignableTo<typeof handle>()
  })
})
