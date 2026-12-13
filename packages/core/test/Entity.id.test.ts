import { describe, expect, it } from "vitest"
import { Descriptor, Schema } from "@typeonce/ritmo"

const Health = Descriptor.TransientComponent(0)("EntityId/Health")
const Root = Schema.defineRoot("EntityId")
const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)

describe("Game.Entity.id", () => {
  it("returns the id a handle names, and handles of one entity compare by ===", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const seen: Array<boolean> = []
    runtime.tick(Game.Schedule(
      Game.System("EntityId/Spawn", { commands: Game.System.commands(Game.System.spawns(Health)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Health, 3]))
      }),
      Game.Schedule.applyDeferred(),
      Game.System("EntityId/Check", { queries: { healths: Game.Query({ selection: { health: Game.Query.read(Health) } }) } }, ({ queries }) => {
        for (const { count, entities } of queries.healths.each()) {
          for (let i = 0; i < count; i++) {
            const entity = entities[i]!
            const handle = Game.Entity.handle(entity, Health)
            seen.push(Game.Entity.id(handle) === entity, handle === Game.Entity.handle(entity, Health))
            seen.push(queries.healths.get(Game.Entity.id(handle)).ok)
          }
        }
      })
    ))
    expect(seen).toEqual([true, true, true])
  })
})
