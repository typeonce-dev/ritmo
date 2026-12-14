import { Descriptor, Machine, Schema } from "@typeonce/ritmo"
import * as EntityScope from "@typeonce/ritmo/EntityScope"
import { describe, expect, it } from "tstyche"

const Name = Descriptor.TransientComponent<string>()("ScopeTriggersTypes/Name")
const Root = Schema.defineRoot("ScopeTriggersTypes")
const Game = Schema.bind(Schema.fragment({ components: { Name } }), Root)
const OtherRoot = Schema.defineRoot("ScopeTriggersTypes/Other")
const OtherGame = Schema.bind(Schema.fragment({ resources: {} }), OtherRoot)
const Flow = Machine.make(Game, "ScopeTriggersTypes/Flow", { Menu: {}, Playing: {} })
const OtherFlow = Machine.make(OtherGame, "ScopeTriggersTypes/OtherFlow", { Idle: {} })

describe("Game.EntityScope triggers", () => {
  it("takes a machine of this game and one of its states", () => {
    const Run = EntityScope.make(Game, "ScopeTriggersTypes/Run", { despawnOnExit: [Flow, "Playing"] })
    expect(Run).type.toBe<EntityScope.EntityScope<"ScopeTriggersTypes/Run", typeof Root>>()
    const Both = EntityScope.make(Game, "ScopeTriggersTypes/Both", { despawnOnEnter: [Flow, "Menu"], despawnOnExit: [Flow, "Playing"] })
    expect(Both).type.toBe<EntityScope.EntityScope<"ScopeTriggersTypes/Both", typeof Root>>()
    const Plain = EntityScope.make(Game, "ScopeTriggersTypes/Plain")
    expect(Plain).type.toBe<EntityScope.EntityScope<"ScopeTriggersTypes/Plain", typeof Root>>()
  })

  it("rejects an unknown state", () => {
    // @ts-expect-error Type '"Paused"' is not assignable
    EntityScope.make(Game, "ScopeTriggersTypes/Typo", { despawnOnExit: [Flow, "Paused"] })
    // @ts-expect-error Type '"Paused"' is not assignable
    EntityScope.make(Game, "ScopeTriggersTypes/TypoEnter", { despawnOnEnter: [Flow, "Paused"] })
  })

  it("rejects a machine of another game, naming the fix", () => {
    // @ts-expect-error ScopeTriggersTypes/OtherFlow is a state machine of another game: use a machine defined with Machine.make(Game, ...)
    EntityScope.make(Game, "ScopeTriggersTypes/Foreign", { despawnOnExit: [OtherFlow, "Idle"] })
  })
})
