// Rule (playbooks/state-and-upgrades.md 0.13): "dump().machines[name].current is the machine's value, not its state name: compare .current._tag."
import { Debug, HostClock, Machine, Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)
const Flow = Machine.make(Game, "Game/Flow", { Menu: {}, Playing: {} })
const runtime = Game.Runtime.make({
  services: Game.Runtime.services(),
  machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Menu" })),
  debug: Debug.enable({ hostClock: HostClock.test() })
}).value

// Breaking the rule: comparing dump().machines[...].current directly against a string state name.
export const isPlaying = runtime.debug.dump().machines["Game/Flow"]?.current === "Playing"
