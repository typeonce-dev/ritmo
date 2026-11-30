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
export type * from "./internal/modules/Inspector.ts"
