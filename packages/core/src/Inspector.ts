/**
 * Read-only world projections for tests, saves, debugging, and host code.
 *
 * Inspectors declare the same reads as systems, but they cannot request write
 * queries, write resources, commands, events, or queued state transitions.
 * They run on demand through `runtime.inspect(...)` and return a value without
 * running a schedule or changing the world.
 *
 * Like a system, each inspector reads per-reader streams: `added`/`changed`
 * filters, `removed`/`despawned` records, and events show what happened since
 * that inspector's own previous evaluation, once. Events are not held for
 * inspectors, so one evaluated less often than events are dropped reports
 * `lagged()` instead: host code that acts on a tick's events (sounds,
 * particles) reads them with `runtime.events(...)`, which holds them.
 *
 * An inspector is the one typed read-only view of the world: tests, saves, UI,
 * `Game.Condition.check(...)` projections, and devtools invariants
 * (`Invariant.fromInspector(...)`) are all built from it. `runtime.inspect`
 * rejects at compile time an inspector that reads a resource, service, or
 * machine the runtime was not given.
 *
 * @module Inspector
 * @docGroup runtime
 */
import type * as InspectorModule from "./internal/modules/Inspector.ts"
import type * as Runtime from "./internal/modules/Runtime.ts"
import { internalsOf } from "./internal/runtimeSymbol.ts"
import { advanceTick, beginRun, endRun } from "./internal/world.ts"
import type * as Schema from "./Schema.ts"

export type * from "./internal/modules/Inspector.ts"

/**
 * Evaluates a declared read-only projection against `runtime` without running
 * a schedule. Like a system, the inspector sees `added`/`changed` matches,
 * removed and despawned records, and events published since its own previous
 * evaluation, once.
 *
 * Inspect between ticks: calling it while a schedule is running throws
 * (read the world from a system instead). Return plain data: query matches
 * are valid during the read only, so a match in the result throws when used.
 */
export const run = <
  S extends Schema.Schema.Any,
  Services extends Record<string, unknown>,
  Resources extends object,
  Root,
  Machines extends Record<string, unknown>,
  const Selected extends InspectorModule.InspectorDefinition<any, unknown, Root, any, any>
>(
  runtime: Runtime.Runtime<S, Services, Resources, Root, Machines>,
  inspector: Selected & Runtime.ValidateInspector<Selected, Services, Resources, Machines>
): InspectorModule.Inspector.Value<Selected> => {
  const internals = internalsOf(runtime)
  if (internals.getInTick()) {
    throw new Error(`Inspector.run(${inspector.name}) was called while a schedule is running: read the world from a system, or inspect between ticks`)
  }
  const { context, reader } = internals.slotOf(inspector.system, false)
  reader.since = reader.lastRun
  reader.streamSince = reader.streamLastRun
  beginRun(internals.world)
  let value: InspectorModule.Inspector.Value<Selected>
  try {
    value = inspector.read(context) as InspectorModule.Inspector.Value<Selected>
  } finally {
    endRun(internals.world)
  }
  reader.lastRun = advanceTick(internals.world)
  reader.streamLastRun = reader.lastRun
  reader.reverts = undefined
  return value
}
