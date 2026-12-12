import { describe, expect, it } from "vitest"
import { Descriptor, Schema } from "@typeonce/ritmo"

type ModeValue = { readonly _tag: "a" } | { readonly _tag: "b" }
const Mode = Descriptor.TransientComponent<ModeValue>()("Identity/Mode")
const Kind = Descriptor.TransientComponent<"tree" | "rock">()("Identity/Kind", { immutable: true })
const Root = Schema.defineRoot("Identity")
const Game = Schema.bind(Schema.fragment({ components: { Mode, Kind } }), Root)

const spawn = Game.System("Identity/Spawn", { commands: Game.System.commands(Game.System.spawns(Mode, Kind)) }, ({ commands }) => {
  commands.spawn(Game.Command.spawn([Mode, { _tag: "a" }], [Kind, "tree"]))
})

describe("a query naming a look-alike descriptor", () => {
  it("throws when the look-alike adds behaviour the schema does not declare", () => {
    // Same kind and name as the registered transient Mode, but an entity state with transitions.
    const ModeState = Descriptor.EntityState("Identity/Mode", { a: {}, b: {} }, { transitions: { a: ["b"], b: [] } })
    // The types reject the look-alike; an erased query reaches the runtime check.
    const write = Game.Query.write as (descriptor: unknown) => ReturnType<typeof Game.Query.write<typeof Mode>>
    const Flip = Game.System("Identity/Flip", {
      queries: { modes: Game.Query({ selection: { mode: write(ModeState) } }) }
    }, ({ queries }) => {
      for (const { count, mode } of queries.modes.each()) {
        for (let i = 0; i < count; i++) mode[i] = { _tag: "b" }
      }
    })
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))
    expect(() => runtime.tick(Game.Schedule(Flip))).toThrow(
      "Identity/Mode is transient in this schema, but this query names a descriptor that is an entity state, constructed"
    )
  })

  it("throws when the look-alike drops behaviour, such as immutability", () => {
    const MutableKind = Descriptor.TransientComponent<"tree" | "rock">()("Identity/Kind")
    // The types reject writing an immutable component; an erased query reaches the runtime check.
    const write = Game.Query.write as (descriptor: unknown) => ReturnType<typeof Game.Query.write<typeof Mode>>
    const Retag = Game.System("Identity/Retag", {
      queries: { kinds: Game.Query({ selection: { kind: write(MutableKind) } }) }
    }, ({ queries }) => {
      for (const { count, kind } of queries.kinds.each()) {
        for (let i = 0; i < count; i++) kind[i] = { _tag: "a" }
      }
    })
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))
    expect(() => runtime.tick(Game.Schedule(Retag))).toThrow("Identity/Kind is immutable, transient in this schema, but this query names a descriptor that is transient")
  })

  it("accepts a look-alike that behaves like the registered descriptor", () => {
    const SameMode = Descriptor.TransientComponent<ModeValue>()("Identity/Mode")
    const seen: Array<string> = []
    const Read = Game.System("Identity/Read", {
      queries: { modes: Game.Query({ selection: { mode: Game.Query.read(SameMode) } }) }
    }, ({ queries }) => {
      for (const { count, mode } of queries.modes.each()) {
        for (let i = 0; i < count; i++) seen.push(mode[i]!._tag)
      }
    })
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred(), Read))
    expect(seen).toEqual(["a"])
  })
})
