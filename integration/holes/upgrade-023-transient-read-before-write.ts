// Rule (playbooks/state-and-upgrades.md 0.23): "a transient resource filled late in a step and read early in the next reads its starting value in the first step after restore."
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"

const Grid = Descriptor.TransientResource<ReadonlyArray<number>>()("Game/Grid")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Grid } }), Root)

const UseGrid = Game.System("Game/UseGrid", { resources: { grid: Game.System.readResource(Grid) } }, ({ resources }) => {
  void resources.grid.get()
})
const FillGrid = Game.System("Game/FillGrid", { resources: { grid: Game.System.writeResource(Grid) } }, ({ resources }) => {
  resources.grid.set([1, 2, 3])
})
// Breaking the rule: transient resource Grid is read before its first writer in update!
const update = Game.Schedule(UseGrid, FillGrid)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Grid: [] },
    debug: { hostClock: HostClock.test() }
  }).value,
  schedules: { update }
})
