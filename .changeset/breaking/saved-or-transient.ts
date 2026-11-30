import { Debug, Descriptor, Schema } from "@typeonce/ritmo"
import type * as Snapshot from "@typeonce/ritmo/Snapshot"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)
declare const error: Snapshot.RestoreError

// ---case Descriptor.Component declares a component with no save decision---
export const Position = Descriptor.Component<{ readonly x: number }>()("Game/Position")

// ---case Descriptor.Resource declares a resource with no save decision---
export const Score = Descriptor.Resource<number>()("Game/Score")

// ---case Snapshot.Gate types snapshot by its descriptors---
export type Snap = Snapshot.Gate<typeof Game.schema, () => void>

// ---case Snapshot.Unvalidated names the undecided descriptors---
export type Names = Snapshot.Unvalidated<typeof Game.schema>

// ---case restore fails with UnvalidatedDescriptor---
export const unvalidated = error._tag === "UnvalidatedDescriptor"

// ---case Debug.Storage has plain---
export const storage: Debug.Storage = "plain"
