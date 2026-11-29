import { Descriptor, Snapshot } from "@typeonce/ritmo"
import { z } from "zod"

// ---case Snapshot.migrations without fingerprint string---
Snapshot.migrations(Snapshot.migration(1, "0000000000000001", (world) => world))

// ---case Snapshot.migration with non-literal version---
const version: number = 1
Snapshot.migration(version, "0000000000000001", (world) => world)

// ---case Snapshot.migrations with duplicate fingerprint across versions---
Snapshot.migrations("0000000000000001", Snapshot.migration(1, "0000000000000001", (world) => world))

// ---case ConstructedComponent with unknown-decoding z.custom---
const isFoo = (v: unknown): v is { readonly a: number } => typeof v === "object" && v !== null
Descriptor.ConstructedComponent(z.custom(isFoo))("Game/Foo")
