import { Descriptor, Schema } from "@typeonce/ritmo"
import { expect, it } from "tstyche"

const Position = Descriptor.TransientComponent<{ x: number }>()("Transform/Position")
const Speed = Descriptor.TransientComponent<number>()("Transform/Speed")
const Mass = Descriptor.TransientComponent<number>()("Transform/Mass")
const Level = Descriptor.TransientComponent<1 | 2>()("Transform/Level")
const Armor = Descriptor.TransientComponent<number>()("Transform/Armor")
const Phase = Descriptor.EntityState("Transform/Phase", { idle: {}, busy: {} })
const Game = Schema.bind(Schema.fragment({ components: { Position, Speed, Mass, Armor, Phase, Level } }), Schema.defineRoot("Transform"))
const Units = Game.Query({ selection: {
  position: Game.Query.write(Position), speed: Game.Query.write(Speed),
  level: Game.Query.write(Level), mass: Game.Query.read(Mass), armor: Game.Query.optional(Armor), phase: Game.Query.write(Phase)
} })
declare const uncertain: "position" | "speed"

it("infers column values and rejects invalid destinations, inputs and results", () => {
  Game.System("Transform/Run", { queries: { units: Units } }, ({ queries: { units } }) => {
    expect(units.transform("position", "speed", (p, speed) => {
      expect(p).type.toBe<{ readonly x: number }>()
      expect(speed).type.toBe<number>()
      return { x: p.x + speed }
    })).type.toBe<void>()
    units.transform("speed", "mass", (speed, mass) => speed / mass)
    expect(units.transform("speed", "mass", { addScaledBy: -0.25 })).type.toBe<void>()
    // @ts-expect-error addScaledBy
    units.transform("speed", "position", { addScaledBy: 1 })
    // @ts-expect-error addScaledBy
    units.transform("position", "speed", { addScaledBy: 1 })
    // @ts-expect-error addScaledBy
    units.transform("level", "speed", { addScaledBy: 1 })
    units.transform("speed", "speed", (speed) => -speed)
    // @ts-expect-error "mass"
    units.transform("mass", "speed", () => 1)
    // @ts-expect-error "phase"
    units.transform("phase", "speed", () => ({ _tag: "idle" }))
    // @ts-expect-error "armor"
    units.transform("speed", "armor", () => 1)
    // @ts-expect-error "missing"
    units.transform("speed", "missing", () => 1)
    // @ts-expect-error not assignable to type 'number'
    units.transform("speed", "mass", () => "bad")
    // @ts-expect-error __fixUpdate__
    units.transform("position", "mass", (p) => ({ ...p, xx: 1 }))
    // @ts-expect-error never
    units.transform(uncertain, "mass", () => 1)
  })
})
