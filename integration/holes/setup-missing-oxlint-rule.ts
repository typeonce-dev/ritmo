// Rule (playbooks/state-and-upgrades.md Any version & SETUP.md step 3): "A new lint rule is off until .oxlintrc.json lists it." [2-PLACES]
// Tested via simulationCoverage / oxlint-config check in holes.test.ts: a game config missing newly added ritmo/* rules passes `ritmo-devtools lint`!
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)
const Tick = Game.System("Game/Tick", { queries: { all: Game.Query({ selection: { pos: Game.Query.read(Pos) } }) } }, ({ queries }) => {
  void queries.all.each()
})
const update = Game.Schedule(Tick)

// A stale .oxlintrc.json that only enables ritmo/keep-simulation-headless and omits all other installed ritmo/* rules.
export const staleOxlintConfig = {
  jsPlugins: ["@typeonce/oxlint-plugin-ritmo"],
  rules: {
    "ritmo/handle-runtime-result": "error"
  },
  overrides: [
    {
      files: ["**/*.ts"],
      rules: {
        "ritmo/keep-simulation-headless": "error"
      }
    }
  ]
}

export const lintTarget = () => ({
  runtime: Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } }).value,
  schedules: { update }
})
