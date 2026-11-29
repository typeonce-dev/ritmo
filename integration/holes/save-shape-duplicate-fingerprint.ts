// Gap 1 (saved-shape): reusing/pasting the same fingerprint across migration steps fails at compile time.
import { Snapshot } from "@typeonce/ritmo"

export const bad = Snapshot.migrations(
  "a1b2c3d4e5f60718",
  Snapshot.migration(1, "a1b2c3d4e5f60718", (s) => s)
)
