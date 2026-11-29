// Rule (Snapshot.ts:368): "number migrations 1, 2, 3, ... in order." (non-literal number bypasses type check and throws at runtime)
import { Snapshot } from "@typeonce/ritmo"

declare const version: number
// Breaking the rule: non-literal version bypasses Consecutive<Steps> and throws at runtime!
export const migs = Snapshot.migrations("a1b2c3d4e5f60718", Snapshot.migration(version, "b2c3d4e5f6071829", (s) => s))
