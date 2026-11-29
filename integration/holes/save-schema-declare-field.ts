// Saved-shape: an Effect field written with Schema.declare emits {} in JSON Schema, so a change to it never moves the save fingerprint; ritmo-devtools lint fails with save-schema-unconstrained.
import { Clock, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { Schema as S } from "effect"

const codec = <A extends S.Top & { readonly DecodingServices: never; readonly EncodingServices: never }>(schema: A) => {
  const json = S.toCodecJson(schema)
  return {
    "~standard": S.toStandardJSONSchemaV1(S.toStandardSchemaV1(json))["~standard"],
    "~encode": S.toStandardSchemaV1(S.flip(json))
  }
}

const step = Clock.hz(60)
const Weapon = Descriptor.ConstructedComponent(codec(S.Struct({ ready: S.declare(Clock.isDeadline(step)), ammo: S.Int })))("Game/Weapon")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Weapon } }), Root)
const Tick = Game.System("Game/Tick", { queries: { weapons: Game.Query({ selection: { weapon: Game.Query.read(Weapon) } }) } }, ({ queries }) => {
  void queries.weapons.each()
})
const update = Game.Schedule(Tick)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({
    services: Game.Runtime.services(),
    debug: { hostClock: HostClock.test() }
  }).value,
  schedules: { update }
})
