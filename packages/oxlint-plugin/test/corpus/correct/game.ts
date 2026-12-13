/**
 * The game the fixtures of correct code are written for: a small arena of
 * units and walls. It compiles against `@typeonce/ritmo` like a game's own
 * schema, so that every fixture beside it is code a game could ship.
 */
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

export const Position = Descriptor.TransientComponent({ x: 0, y: 0 })("Corpus/Position")
export const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("Corpus/Velocity")
export const Health = Descriptor.TransientComponent(0)("Corpus/Health")
export const Heal = Descriptor.TransientComponent(0)("Corpus/Heal")
export const Range = Descriptor.TransientComponent(0)("Corpus/Range")
export const Team = Descriptor.TransientComponent(0)("Corpus/Team")
export const Peak = Descriptor.TransientComponent(0)("Corpus/Peak")
export const Box = Descriptor.TransientComponent<{ readonly width: number; readonly height: number }>()("Corpus/Box")
export const Target = Descriptor.TransientComponent<{ readonly id: number; readonly distance: number | null }>()("Corpus/Target")
export const Contact = Descriptor.EntityState("Corpus/Contact", {
  ground: z.object({ platform: z.int().nullable() }),
  air: z.object({ vy: z.number(), coyote: z.int() })
})
export const Unit = Descriptor.Tag("Corpus/Unit")
export const Wall = Descriptor.Tag("Corpus/Wall")

/** What the debug overlay shows about storage, rebuilt every frame. */
export interface StorageStats {
  readonly batches: number
  readonly entities: number
  readonly largest: number
  /** The mean number of entities in a batch. */
  readonly average: number
}

export const BatchCount = Descriptor.TransientResource<number>()("Corpus/BatchCount")
export const LastBatchCount = Descriptor.TransientResource<number>()("Corpus/LastBatchCount")
export const Overlay = Descriptor.TransientResource<string>()("Corpus/Overlay")
export const Storage = Descriptor.TransientResource<StorageStats>()("Corpus/Storage")
export const Alive = Descriptor.TransientResource<number>()("Corpus/Alive")
export const Runs = Descriptor.TransientResource<ReadonlyArray<readonly [start: number, end: number]>>()("Corpus/Runs")
export const Overlaps = Descriptor.TransientResource<number>()("Corpus/Overlaps")
export const Fill = Descriptor.TransientResource<number>()("Corpus/Fill")

export const Resplit = Descriptor.Event<{ readonly from: number; readonly to: number }>()("Corpus/Resplit")

export const Game = Schema.bind(
  Schema.fragment({
    components: { Position, Velocity, Health, Heal, Range, Team, Peak, Box, Target, Contact, Unit, Wall },
    resources: { BatchCount, LastBatchCount, Overlay, Storage, Alive, Runs, Overlaps, Fill },
    events: { Resplit }
  }),
  Schema.defineRoot("Corpus")
)

export const Units = Game.Query({
  selection: { position: Game.Query.read(Position), health: Game.Query.read(Health), team: Game.Query.read(Team) },
  with: [Unit]
})
export const Walls = Game.Query({ selection: { position: Game.Query.read(Position), box: Game.Query.read(Box) }, with: [Wall] })
