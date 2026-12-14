import { describe, expect, it } from "vitest"
import { Command, Descriptor, Schema } from "@typeonce/ritmo"

const Position = Descriptor.TransientComponent<{ x: number }>()("Requires/Position")
const Velocity = Descriptor.TransientComponent<{ x: number }>()("Requires/Velocity")
const Body = Descriptor.TransientComponent<{}>()("Requires/Body")
const Player = Descriptor.TransientComponent<{}>()("Requires/Player")

const Root = Schema.defineRoot("Requires")
const Game = Schema.bind(
  Schema.fragment({ components: { Position, Velocity, Body } }),
  Schema.fragment({
    components: { Player },
    requires: [Schema.requires(Player, Body, Velocity), Schema.requires(Body, Position)]
  }),
  Root
)

describe("Schema.requires", () => {
  it("merges requirements across fragments", () => {
    expect(Game.schema.requires.map((requirement) => [requirement.component.name, requirement.required.map((d) => d.name)])).toEqual([
      ["Requires/Player", ["Requires/Body", "Requires/Velocity"]],
      ["Requires/Body", ["Requires/Position"]]
    ])
  })

  it("expands spawns(...) to what the components require, transitively", () => {
    const system = Game.System("Requires/Spawn", { commands: Command.allow(Command.spawns(Player)) }, () => {})
    const spawns = system.spec.commands.permissions[0]!
    expect(spawns.values.map((descriptor) => (descriptor as { readonly name: string }).name)).toEqual([
      "Requires/Player",
      "Requires/Body",
      "Requires/Position",
      "Requires/Velocity"
    ])
  })
})
