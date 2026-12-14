import { describe, expect, it } from "vitest"
import { Command, Descriptor, Inspector, Result, Schema, Snapshot, Query } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Contact = Descriptor.EntityState("State/Contact", {
  ground: Codecs.struct({ platform: Codecs.nullable(Codecs.integer) }),
  crouch: {},
  air: Codecs.struct({ vy: Codecs.number, coyote: Codecs.integer })
}, { transitions: { ground: ["air", "crouch"], crouch: ["ground"], air: ["ground"] } })
const Mode = Descriptor.EntityState("State/Mode", { a: {}, b: Codecs.struct({ n: Codecs.number }), c: {} })

const Root = Schema.defineRoot("Descriptor")
const Game = Schema.bind(Schema.fragment({ components: { Contact, Mode } }), Root)

const Contacts = Game.Query({ selection: { contact: Game.Query.write(Contact) } })
const ReadContacts = Game.Inspector("State/ReadContacts", {
  queries: { contacts: Game.Query({ selection: { contact: Game.Query.read(Contact) } }) }
}, ({ queries }) => Query.rows(queries.contacts).map((row) => row.values.contact))

const makeRuntime = () => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
  const Spawn = Game.System("State/Spawn", {
    commands: Command.allow(Command.spawns(Contact, Mode))
  }, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Contact, { _tag: "ground", platform: 3 }], [Mode, { _tag: "a" }]))
  })
  runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
  return runtime
}

describe("Descriptor.EntityState", () => {
  it("moves between states with a compare-and-set that writes only the target's fields", () => {
    const runtime = makeRuntime()
    const results: Array<unknown> = []
    const Jump = Game.System("State/Jump", { queries: { contacts: Contacts } }, ({ queries }) => {
      for (const { count, contact } of queries.contacts.each()) {
        for (let i = 0; i < count; i++) {
          results.push(contact.transition(i, { from: "ground", to: "air", data: { vy: 2, coyote: 0 } }))
          // Stale: the contact is no longer "ground", so nothing is written.
          results.push(contact.transition(i, { from: "ground", to: "air", data: { vy: 9, coyote: 9 } }))
        }
      }
    })
    runtime.tick(Game.Schedule(Jump))
    expect(results).toEqual([
      { ok: true, value: undefined },
      { ok: false, error: { _tag: "EntityStateMismatch", component: "State/Contact", expected: "ground", actual: "air" } }
    ])
    // The ground's platform does not survive the move.
    expect(Inspector.run(runtime, ReadContacts)).toEqual([{ _tag: "air", vy: 2, coyote: 0 }])
  })

  it("changes the current state's fields with update, and fails in another state", () => {
    const runtime = makeRuntime()
    const results: Array<unknown> = []
    const Fall = Game.System("State/Fall", { queries: { contacts: Contacts } }, ({ queries }) => {
      for (const { count, contact } of queries.contacts.each()) {
        for (let i = 0; i < count; i++) {
          results.push(contact.update(i, { state: "air", data: (air) => ({ ...air, vy: air.vy - 1 }) }))
          contact.transition(i, { from: "ground", to: "air", data: { vy: 2, coyote: 0 } })
          results.push(contact.update(i, { state: "air", data: (air) => ({ ...air, vy: air.vy - 1 }) }))
          results.push(contact.update(i, { state: "air", data: (air) => ({ vy: air.vy - 1, coyote: 4 }) }))
        }
      }
    })
    runtime.tick(Game.Schedule(Fall))
    expect(results).toEqual([
      { ok: false, error: { _tag: "EntityStateMismatch", component: "State/Contact", expected: "air", actual: "ground" } },
      { ok: true, value: undefined },
      { ok: true, value: undefined }
    ])
    const [contact] = Inspector.run(runtime, ReadContacts)
    expect(contact).toEqual({ _tag: "air", vy: 0, coyote: 4 })
    // `_tag` stays the first key, as a transition writes it.
    expect(Object.keys(contact!)[0]).toBe("_tag")
  })

  it("writes one shared value for a state without fields", () => {
    const runtime = makeRuntime()
    const seen: Array<unknown> = []
    const Crouch = Game.System("State/Crouch", { queries: { contacts: Contacts } }, ({ queries }) => {
      for (const { count, contact } of queries.contacts.each()) {
        for (let i = 0; i < count; i++) {
          contact.transition(i, { from: "ground", to: "crouch" })
          seen.push(contact.get(i))
          contact.transition(i, { from: "crouch", to: "ground", data: { platform: null } })
          contact.transition(i, { from: "ground", to: "crouch" })
          seen.push(contact.get(i))
        }
      }
    })
    runtime.tick(Game.Schedule(Crouch))
    expect(seen[0]).toEqual({ _tag: "crouch" })
    expect(seen[0]).toBe(seen[1])
    expect(Object.isFrozen(seen[0])).toBe(true)
  })

  it("accepts any pair of states without a transition graph", () => {
    const runtime = makeRuntime()
    const Jump = Game.System("State/Wander", {
      queries: { modes: Game.Query({ selection: { mode: Game.Query.write(Mode) } }) }
    }, ({ queries }) => {
      for (const { count, mode } of queries.modes.each()) {
        for (let i = 0; i < count; i++) {
          mode.transition(i, { from: "a", to: "c" })
          mode.transition(i, { from: "c", to: "b", data: { n: 1 } })
        }
      }
    })
    const ReadModes = Game.Inspector("State/ReadModes", {
      queries: { modes: Game.Query({ selection: { mode: Game.Query.read(Mode) } }) }
    }, ({ queries }) => Query.rows(queries.modes).map((row) => row.values.mode))
    runtime.tick(Game.Schedule(Jump))
    expect(Inspector.run(runtime, ReadModes)).toEqual([{ _tag: "b", n: 1 }])
  })

  it("is an ordinary write: change detection sees it and a failed system rolls it back", () => {
    const runtime = makeRuntime()
    const Fail = Game.System("State/Fail", { queries: { contacts: Contacts } }, ({ queries }) => {
      for (const { count, contact } of queries.contacts.each()) {
        for (let i = 0; i < count; i++) contact.transition(i, { from: "ground", to: "crouch" })
      }
      return Result.failure("Rejected" as const)
    })
    expect(runtime.tick(Game.Schedule(Fail)).ok).toBe(false)
    expect(Inspector.run(runtime, ReadContacts)).toEqual([{ _tag: "ground", platform: 3 }])

    const changed: Array<number> = []
    const Crouch = Game.System("State/CrouchOnce", { queries: { contacts: Contacts } }, ({ queries }) => {
      for (const { count, contact } of queries.contacts.each()) {
        for (let i = 0; i < count; i++) contact.transition(i, { from: "ground", to: "crouch" })
      }
    })
    const Watch = Game.System("State/Watch", {
      queries: {
        changed: Game.Query({ selection: { contact: Game.Query.read(Contact) }, filters: [Query.changed(Contact)] })
      }
    }, ({ queries }) => {
      changed.push(queries.changed.count())
    })
    runtime.tick(Game.Schedule(Watch))
    runtime.tick(Game.Schedule(Crouch, Watch))
    runtime.tick(Game.Schedule(Watch))
    expect(changed).toEqual([1, 1, 0])
  })

  it("validates setRaw, and decodes each state's fields in snapshots", () => {
    const runtime = makeRuntime()
    const results: Array<unknown> = []
    const Raw = Game.System("State/Raw", { queries: { contacts: Contacts } }, ({ queries }) => {
      for (const { count, contact } of queries.contacts.each()) {
        for (let i = 0; i < count; i++) {
          results.push(
            contact.setRaw(i, { _tag: "air", vy: 1, coyote: 2 }).ok,
            contact.setRaw(i, { _tag: "swim" } as never),
            contact.setRaw(i, { _tag: "air", vy: "fast" } as never)
          )
        }
      }
    })
    runtime.tick(Game.Schedule(Raw))
    expect(results).toEqual([
      true,
      { ok: false, error: { _tag: "SchemaIssues", issues: [{ message: "Expected \"ground\" | \"crouch\" | \"air\"", path: ["_tag"] }] } },
      { ok: false, error: { _tag: "SchemaIssues", issues: [{ message: "Expected a finite number", path: ["vy"] }] } }
    ])

    const snapshot = worldOf(Snapshot.save(runtime))
    const entity = snapshot.entities[0]!
    const restoreWith = (contact: unknown) =>
      Snapshot.restore(runtime, { ...snapshot, entities: [{ ...entity, components: { ...entity.components, "State/Contact": contact } }] })
    const unknownState = restoreWith({ _tag: "swim" })
    expect(unknownState.ok ? undefined : unknownState.error._tag).toBe("InvalidComponent")
    // The fields of another state do not decode as this one's.
    const wrongFields = restoreWith({ _tag: "ground", vy: 1, coyote: 2 })
    expect(wrongFields.ok ? undefined : wrongFields.error._tag).toBe("InvalidComponent")
    // A field another state has is dropped on load, so a save cannot carry it into this state.
    expect(restoreWith({ _tag: "ground", platform: 1, vy: 4 }).ok).toBe(true)
    expect(Inspector.run(runtime, ReadContacts)).toEqual([{ _tag: "ground", platform: 1 }])

    expect(Snapshot.restore(runtime, JSON.parse(JSON.stringify(snapshot))).ok).toBe(true)
    expect(Inspector.run(runtime, ReadContacts)).toEqual([{ _tag: "air", vy: 1, coyote: 2 }])
  })
})
