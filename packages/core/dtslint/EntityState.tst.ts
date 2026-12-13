import { Descriptor, Schema } from "@typeonce/ritmo"
import * as Codecs from "../test/codecs.ts"
import type { EntityStateMismatchError } from "@typeonce/ritmo/Query"
import type * as Result from "@typeonce/ritmo/Result"
import { describe, expect, it } from "tstyche"

const Contact = Descriptor.EntityState("StateTypes/Contact", {
  ground: Codecs.struct({ platform: Codecs.nullable(Codecs.integer) }),
  crouch: {},
  air: Codecs.struct({ vy: Codecs.number, coyote: Codecs.integer })
}, { transitions: { ground: ["air", "crouch"], crouch: ["ground", "air"], air: ["ground"] } })
const Phase = Descriptor.EntityState("StateTypes/Phase", { ready: {}, windup: {}, active: {} }, {
  transitions: { ready: ["windup"], windup: ["active", "ready"], active: ["ready"] }
})
const Mode = Descriptor.EntityState("StateTypes/Mode", { a: {}, b: Codecs.struct({ n: Codecs.number }) })

type ContactValue =
  | { readonly _tag: "ground"; readonly platform: number | null }
  | { readonly _tag: "crouch" }
  | { readonly _tag: "air"; readonly vy: number; readonly coyote: number }
type Mismatch = Result.Result<void, EntityStateMismatchError<"ground" | "crouch" | "air">>

const Root = Schema.defineRoot("EntityState")
const Game = Schema.bind(Schema.fragment({ components: { Contact, Phase, Mode } }), Root)
const Bodies = Game.Query({
  selection: { contact: Game.Query.write(Contact), phase: Game.Query.write(Phase), mode: Game.Query.write(Mode) }
})

describe("Descriptor.EntityState", () => {
  it("is a component whose value is a tagged union of its states", () => {
    expect<Descriptor.EntityStateOf<typeof Contact>>().type.toBe<ContactValue>()
    expect<Descriptor.EntityStateOf<typeof Contact, "air">>().type.toBe<{ readonly _tag: "air"; readonly vy: number; readonly coyote: number }>()
    expect<Descriptor.EntityStateOf<typeof Contact, "crouch">>().type.toBe<{ readonly _tag: "crouch" }>()
    // @ts-expect-error Type '"swim"' does not satisfy the constraint '"ground" | "crouch" | "air"'.
    type Unknown = Descriptor.EntityStateOf<typeof Contact, "swim">

    expect(Game.Command.spawn([Contact, { _tag: "ground", platform: null }], [Phase, { _tag: "ready" }], [Mode, { _tag: "a" }])).type.not.toRaiseError()
    expect(Game.Command.spawn).type.not.toBeCallableWith([Contact, { _tag: "swim" }])
    expect(Game.Command.spawn).type.not.toBeCallableWith([Contact, { _tag: "air", vy: 2 }])
  })

  it("reads a value that narrows on _tag", () => {
    Game.System("StateTypes/Read", { queries: { bodies: Bodies } }, ({ queries }) => {
      for (const { count, contact } of queries.bodies.each()) {
        for (let i = 0; i < count; i++) {
          const current = contact.get(i)
          expect(current).type.toBe<ContactValue>()
          expect(contact[i]!).type.toBe<ContactValue>()
          if (current._tag === "air") expect(current.vy).type.toBe<number>()
          // @ts-expect-error Property 'vy' does not exist on type '{ readonly _tag: "ground"; readonly platform: number | null; }'.
          if (current._tag === "ground") current.vy
        }
      }
    })
  })

  it("moves with transition(index, { from, to, data }): to's fields, checked against the graph", () => {
    Game.System("StateTypes/Move", { queries: { bodies: Bodies } }, ({ queries }) => {
      for (const { count, contact, phase, mode } of queries.bodies.each()) {
        for (let i = 0; i < count; i++) {
          expect(contact.transition(i, { from: "ground", to: "air", data: { vy: 2, coyote: 0 } })).type.toBe<Mismatch>()
          expect(contact.transition(i, { from: "air", to: "ground", data: { platform: 1 } })).type.not.toRaiseError()
          expect(contact.transition(i, { from: "ground", to: "crouch" })).type.not.toRaiseError()
          // Not an allowed move.
          // @ts-expect-error Type '"crouch"' is not assignable to type '"ground"'.
          contact.transition(i, { from: "air", to: "crouch" })
          // Unknown states.
          expect(contact.transition).type.not.toBeCallableWith(i, { from: "swim", to: "ground", data: { platform: 1 } })
          // The target's fields are required, exactly.
          // @ts-expect-error Property 'data' is missing in type
          contact.transition(i, { from: "air", to: "ground" })
          // @ts-expect-error Property 'coyote' is missing in type '{ vy: number; }' but required in type
          contact.transition(i, { from: "ground", to: "air", data: { vy: 2 } })
          // @ts-expect-error Object literal may only specify known properties, and 'platform' does not exist in type
          contact.transition(i, { from: "ground", to: "air", data: { vy: 2, coyote: 0, platform: 1 } })
          // A state without fields takes no data.
          // @ts-expect-error Type '{ platform: number; }' is not assignable to type 'never'.
          contact.transition(i, { from: "ground", to: "crouch", data: { platform: 1 } })
          // With a union `from`, only the moves every one of them allows.
          const current = contact.get(i)._tag as "ground" | "crouch"
          expect(contact.transition(i, { from: current, to: "air", data: { vy: 2, coyote: 0 } })).type.not.toRaiseError()
          // @ts-expect-error Type '"crouch"' is not assignable to type '"air"'.
          contact.transition(i, { from: current, to: "crouch" })
          // Without a graph any pair of states is accepted, unknown states are not.
          expect(mode.transition(i, { from: "a", to: "b", data: { n: 1 } })).type.not.toRaiseError()
          expect(mode.transition(i, { from: "b", to: "b", data: { n: 2 } })).type.not.toRaiseError()
          // @ts-expect-error Type '"c"' is not assignable to type '"a" | "b"'.
          mode.transition(i, { from: "a", to: "c" })
          expect(phase.transition(i, { from: "windup", to: "active" })).type.not.toRaiseError()
        }
      }
      // Single-entity QueryMatch operates through the query handle (read, write, update, transition, setRaw).
      const single = queries.bodies.single()
      if (single.ok) {
        const match = single.value
        expect(queries.bodies.read(match, "contact")).type.toBe<ContactValue>()
        expect(queries.bodies.transition(match, "contact", { from: "ground", to: "air", data: { vy: 2, coyote: 0 } })).type.toBe<Mismatch>()
        // @ts-expect-error Type '"crouch"' is not assignable to type '"ground"'.
        queries.bodies.transition(match, "contact", { from: "air", to: "crouch" })
        // @ts-expect-error this entity state declares `transitions`: move it with transition(match, slot, { from, to, data }), which checks the graph and the current state, or write external data with setRaw(match, slot, raw)
        queries.bodies.write(match, "contact", { _tag: "ground", platform: null })
        expect(queries.bodies.setRaw(match, "contact", { _tag: "crouch" })).type.not.toRaiseError()
        expect(queries.bodies.write(match, "mode", { _tag: "b", n: 1 })).type.toBe<void>()
        expect(queries.bodies.update(match, "contact", { state: "air", data: (air) => ({ ...air, vy: air.vy - 1 }) })).type.toBe<Mismatch>()
        // @ts-expect-error air has no field platform
        queries.bodies.update(match, "contact", { state: "air", data: (air) => ({ ...air, platform: 1 }) })
        // EntityState slots are excluded from updateRaw.
        // @ts-expect-error Argument of type '"contact"' is not assignable to parameter of type 'never'
        queries.bodies.updateRaw(match, "contact", () => ({ _tag: "crouch" }))
      }
    })
  })

  it("changes the current state's fields with update(index, { state, data })", () => {
    Game.System("StateTypes/Update", { queries: { bodies: Bodies } }, ({ queries }) => {
      for (const { count, contact } of queries.bodies.each()) {
        for (let i = 0; i < count; i++) {
          expect(contact.update(i, { state: "air", data: (air) => ({ ...air, vy: air.vy - 1 }) })).type.toBe<Mismatch>()
          expect(contact.update(i, { state: "air", data: () => ({ vy: 1, coyote: 0 }) })).type.not.toRaiseError()
          contact.update(i, {
            state: "air",
            data: (air) => {
              expect(air).type.toBe<{ readonly _tag: "air"; readonly vy: number; readonly coyote: number }>()
              return air
            }
          })
          // @ts-expect-error Property 'coyote' is missing in type '{ vy: number; }'
          contact.update(i, { state: "air", data: () => ({ vy: 1 }) })
          // A field of another state does not compile, even through a spread.
          // @ts-expect-error air has no field platform
          contact.update(i, { state: "air", data: (air) => ({ ...air, platform: 1 }) })
          // It cannot leave the state.
          // @ts-expect-error Type '"ground"' is not assignable to type '"air"'.
          contact.update(i, { state: "air", data: (air) => ({ ...air, _tag: "ground" as const }) })
          // @ts-expect-error Type '"swim"' is not assignable to type '"ground" | "crouch" | "air"'.
          contact.update(i, { state: "swim", data: (value) => value })
        }
      }
    })
  })

  it("keeps set only without a graph, keeps setRaw, and drops the unscoped writes", () => {
    Game.System("StateTypes/Reset", { queries: { bodies: Bodies } }, ({ queries }) => {
      for (const { count, contact, phase, mode } of queries.bodies.each()) {
        for (let i = 0; i < count; i++) {
          // Without a graph, set writes any value of the state.
          expect(mode.set(i, { _tag: "b", n: 1 })).type.toBe<void>()
          // @ts-expect-error Object literal may only specify known properties, and 'm' does not exist in type
          mode.set(i, { _tag: "b", n: 1, m: 1 })
          // With one, no set gets around it.
          // @ts-expect-error this entity state declares `transitions`: move it with transition(index, { from, to, data }), which checks the graph and the current state, or write external data with setRaw(index, raw)
          contact.set(i, { _tag: "ground", platform: null })
          // @ts-expect-error this entity state declares `transitions`: move it with transition(index, { from, to, data }), which checks the graph and the current state
          phase.set(i, { _tag: "ready" })
          expect(contact.setRaw(i, { _tag: "crouch" })).type.not.toRaiseError()
          expect(contact).type.not.toHaveProperty("updateRaw")
          // Three arguments: the positional form is gone.
          // @ts-expect-error Expected 2 arguments, but got 3.
          phase.transition(i, "ready", "windup")
        }
      }
    })
  })

  it("requires states with fields, a graph listing exactly the states, and no _tag field", () => {
    // Missing state.
    // @ts-expect-error Property 'b' is missing in type '{ a: "b"[]; }' but required in type 'StateTransitions<{ readonly a: {}; readonly b: {}; }>'.
    Descriptor.EntityState("StateTypes/Missing", { a: {}, b: {} }, { transitions: { a: ["b"] } })
    // Unknown target.
    // @ts-expect-error Type '"c"' is not assignable to type '"a" | "b"'.
    Descriptor.EntityState("StateTypes/Target", { a: {}, b: {} }, { transitions: { a: ["c"], b: [] } })
    // Unknown source.
    // @ts-expect-error this key is not a state: `transitions` lists the moves of the declared states only
    Descriptor.EntityState("StateTypes/Source", { a: {}, b: {} }, { transitions: { a: ["b"], b: [], c: ["a"] } })
    // Terminal states list no moves.
    expect(Descriptor.EntityState("StateTypes/Terminal", { a: {}, b: {} }, { transitions: { a: ["b"], b: [] } })).type.not.toRaiseError()
    // At least one state.
    // @ts-expect-error an entity state needs at least one state
    Descriptor.EntityState("StateTypes/Empty", {})
    // Data is one schema, not a record of fields.
    // @ts-expect-error a state is `{}` or one schema for all of its data: wrap the fields in your library's object schema
    Descriptor.EntityState("StateTypes/NotCodec", { a: { n: "number" } })
    // `_tag` is the state's name.
    // @ts-expect-error `_tag` holds the state's name: give this field another name
    Descriptor.EntityState("StateTypes/Tag", { a: Codecs.struct({ _tag: Codecs.string }) })
  })
})
