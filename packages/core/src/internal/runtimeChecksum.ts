/**
 * Standalone `Snapshot.checksum` runtime implementation, separated from
 * `runtimeSnapshot.ts` so games that save/restore without checksumming never
 * bundle `checksum.ts`.
 */
import * as Result from "../Result.ts"
import type * as Snapshot from "../Snapshot.ts"
import * as Checksum from "./checksum.ts"
import { saveInternals } from "./runtimeSnapshot.ts"
import { internalsOf } from "./runtimeSymbol.ts"

export const checksumRuntime = (runtime: unknown): Result.Result<string, Snapshot.SnapshotError> => {
  const internals = internalsOf(runtime)
  internals.assertBetweenTicks(
    "Snapshot.checksum",
    "Snapshot.checksum was called while a schedule is running: it would hash writes a failing system rolls back; take it between ticks"
  )
  const saved = saveInternals(internals)
  if (!saved.ok) return saved
  const { nextStates, schema: _schema, ...rest } = saved.value
  const payload = Object.keys(nextStates).length === 0 ? rest : { ...rest, nextStates }
  return Result.success(Checksum.checksum(payload))
}
