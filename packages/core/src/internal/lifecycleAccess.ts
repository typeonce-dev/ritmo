/**
 * Opt-in lifecycle stream accessors (`System.readRemoved`, `System.readDespawned`).
 *
 * Kept separate from `internal/modules/System.ts` so games that never read
 * removed/despawned streams never bundle `worldLifecycle.ts`.
 */
import type { Descriptor } from "../Descriptor.ts"
import type { DespawnedRead, RemovedRead } from "./modules/System.ts"
import { lifecycleAttachSymbol } from "./featureSymbols.ts"
import { attachWorldLifecycle } from "./worldLifecycle.ts"

/**
 * Declares read access to the entities whose component `descriptor` was removed
 * since this system's previous run (despawns included).
 */
export const readRemoved = <D extends Descriptor<"component", string, any>>(
  descriptor: D
): RemovedRead<D> => {
  const access: RemovedRead<D> = { descriptor }
  Object.defineProperty(access, lifecycleAttachSymbol, { value: attachWorldLifecycle, enumerable: false })
  return access
}

/**
 * Declares read access to the entities despawned since this system's previous
 * run. Use `System.readRemoved(Component)` to react to one component.
 */
export const readDespawned = (): DespawnedRead => {
  const access: DespawnedRead = { kind: "despawned" }
  Object.defineProperty(access, lifecycleAttachSymbol, { value: attachWorldLifecycle, enumerable: false })
  return access
}
