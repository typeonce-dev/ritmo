import { describe, expect, it } from "vitest"
import { Condition, Descriptor, Machine, Schema } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"

const Count = Descriptor.ConstructedComponent(Codecs.number)("Documented/Count")
const Ping = Descriptor.Event<number>()("Documented/Ping")
const Gold = Descriptor.ConstructedResource(Codecs.number)("Documented/Gold")
const Gems = Descriptor.ConstructedResource(Codecs.number)("Documented/Gems")
const Root = Schema.defineRoot("Documented")
const Game = Schema.bind(Schema.fragment({ components: { Count }, events: { Ping }, resources: { Gold, Gems } }), Root)
const Flow = Machine.make(Game, "Documented/Flow", { A: {}, B: {} })

const unwrap = <T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T => {
  if (!result.ok) throw new Error("expected success")
  return result.value
}
const makeRuntime = () => unwrap(Game.Runtime.make({
  services: Game.Runtime.services(),
  resources: { Gold: 1, Gems: 1 },
  machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "A" }))
}))

describe("documented semantics", () => {
  it("stateChanged holds for the rest of the schedule that applied the change only", () => {
    const runtime = makeRuntime()
    const seen: Array<boolean> = []
    const Watch = Game.System("Documented/Watch", { machines: { flow: Game.System.machine(Flow) } }, () => {})
    const changed = (label: string) => Game.Schedule.when([Condition.stateChanged(Flow)], Game.System(`Documented/${label}`, {}, () => { seen.push(true) }))
    const ToB = Game.System("Documented/ToB", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "B" })
    })
    runtime.tick(Game.Schedule(Watch, ToB, Game.Schedule.applyStateTransitions(), changed("First"), changed("Second")))
    runtime.tick(Game.Schedule(changed("Later")))
    expect(seen).toEqual([true, true])
  })

})
