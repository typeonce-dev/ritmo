/**
 * Explicit schedule construction and visibility boundaries.
 *
 * Authoring-time structure is validated once, then schedules carry only their
 * normalized steps, systems, and nominal requirement union.
 *
 * Steps run in authored order. `when(conditions, ...entries)` gates a whole
 * group of systems on run conditions at once, and `pauseWhile(...)` pauses a
 * group while a condition holds without losing the events published meanwhile. Marker steps are the only way queued
 * structural work is applied, and nothing is flushed implicitly when a
 * schedule ends:
 *
 * - `applyDeferred()` applies queued commands
 * - `applyStateTransitions(...)` applies queued commands, then queued machine
 *   transitions
 *
 * Reads need no marker. Change detection (`added`, `changed`, removed and
 * despawned reads), events, transition events, and relation failures are
 * per-reader streams: each system sees what was published since its own
 * previous run, once, in order. Removed/despawned records, events,
 * transition events, and relation failures are kept until every system that
 * reads them has run, so schedules may be ticked at different rates.
 *
 * A system skipped by its run conditions (`when`) discards the events,
 * transition events, and relation failures published meanwhile, but keeps
 * its change-detection position: when it runs again, `added`/`changed`
 * filters and removed/despawned reads still show everything since its
 * previous completed run. Use `pauseWhile` to keep the messages too.
 *
 * @module Schedule
 * @docGroup runtime
 */
export type * from "./internal/modules/Schedule.ts"
export { isSystemStep } from "./internal/modules/Schedule.ts"
