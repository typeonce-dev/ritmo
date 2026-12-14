import { Condition, Descriptor, EntityScope, Schema } from "@typeonce/ritmo"
import * as Machine from "@typeonce/ritmo/Machine"
import type * as Result from "@typeonce/ritmo/Result"
import type * as SchemaTypes from "@typeonce/ritmo/Schema"
import { describe, expect, it } from "tstyche"

const Name = Descriptor.TransientComponent<string>()("SubStateTypes/Name")
const Root = Schema.defineRoot("SubStateTypes")
const Game = Schema.bind(Schema.fragment({ components: { Name } }), Root)
const OtherRoot = Schema.defineRoot("SubStateTypes/Other")
const OtherGame = Schema.bind(Schema.fragment({ resources: {} }), OtherRoot)
const Session = Machine.make(Game, "SubStateTypes/Session", { Menu: {}, Playing: {} })
const Phase = Machine.make(Game, "SubStateTypes/Phase", { Setup: {}, Battle: {} }, { within: [Session, "Playing"] })
const OtherFlow = Machine.make(OtherGame, "SubStateTypes/OtherFlow", { Idle: {} })

describe("sub-states", () => {
  it("is a bound machine that records its parent", () => {
    expect(Phase).type.toBe<SchemaTypes.Schema.BoundStateMachine<typeof Root, "SubStateTypes/Phase", { readonly Setup: {}; readonly Battle: {} }, typeof Session>>()
    expect(Session).type.toBe<SchemaTypes.Schema.BoundStateMachine<typeof Root, "SubStateTypes/Session", { readonly Menu: {}; readonly Playing: {} }>>()
  })

  it("reads as possibly absent and sets as a Result; top-level machines are unchanged", () => {
    Game.System("SubStateTypes/Read", {
      machines: { phase: Game.System.machine(Phase), session: Game.System.machine(Session) },
      nextMachines: { phase: Game.System.nextState(Phase), session: Game.System.nextState(Session) },
      transitionEvents: { phase: Machine.readTransitionEvent(Phase), session: Machine.readTransitionEvent(Session) }
    }, ({ machines, nextMachines, transitionEvents }) => {
      expect(machines.phase.get()).type.toBe<{ readonly _tag: "Setup" } | { readonly _tag: "Battle" } | undefined>()
      expect(machines.session.get()).type.toBe<{ readonly _tag: "Menu" } | { readonly _tag: "Playing" }>()
      expect(nextMachines.phase.set({ _tag: "Battle" })).type.toBe<Result.Result<void, Machine.SubStateInactiveError>>()
      expect(nextMachines.phase.setIfChanged({ _tag: "Battle" })).type.toBe<Result.Result<void, Machine.SubStateInactiveError>>()
      expect(nextMachines.session.set({ _tag: "Menu" })).type.toBe<void>()
      expect(transitionEvents.phase.all()[0]!.to).type.toBe<"Setup" | "Battle" | undefined>()
      expect(transitionEvents.session.all()[0]!.to).type.toBe<"Menu" | "Playing">()
    })
  })

  it("updates as a Result that also fails while the parent is elsewhere", () => {
    Game.System("SubStateTypes/Update", {
      machines: { phase: Game.System.updateMachine(Phase), session: Game.System.updateMachine(Session) }
    }, ({ machines }) => {
      expect(machines.phase.update({ state: "Battle", data: (battle) => battle })).type.toBe<
        Result.Result<void, Machine.MachineStateMismatchError<"Setup" | "Battle"> | Machine.SubStateInactiveError>
      >()
      expect(machines.session.update({ state: "Menu", data: (menu) => menu })).type.toBe<
        Result.Result<void, Machine.MachineStateMismatchError<"Menu" | "Playing">>
      >()
    })
  })

  it("gates, schedules, and scopes like any machine", () => {
    expect(Condition.inState(Phase, "Battle")).type.toBe<Machine.InStateCondition<typeof Phase>>()
    Machine.onEnter(Game, Phase, "Battle", [])
    EntityScope.make(Game, "SubStateTypes/Battlefield", { despawnOnExit: [Phase, "Battle"] })
    Game.Runtime.machine(Phase, { _tag: "Setup" })
  })

  it("rejects a parent state that does not exist", () => {
    // @ts-expect-error Type '"Paused"' is not assignable
    Machine.make(Game, "SubStateTypes/Typo", { A: {} }, { within: [Session, "Paused"] })
  })

  it("rejects a parent from another game, naming the fix", () => {
    // @ts-expect-error SubStateTypes/OtherFlow is a state machine of another game: use a machine defined with Machine.make(Game, ...)
    Machine.make(Game, "SubStateTypes/Foreign", { A: {} }, { within: [OtherFlow, "Idle"] })
  })
})
