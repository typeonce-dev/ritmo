/**
 * Query declarations, matching semantics, and typed slot access surfaces.
 *
 * Queries are the read-side center of ECS gameplay code. They describe which
 * entities a system is allowed to see and exactly which components that
 * system may read or write once a match is found.
 *
 * In practice this module answers three different design questions at once:
 *
 * - which entities should this system iterate over
 * - which components prove an entity belongs in that iteration
 * - which slots are readable, writable, or only optionally available
 *
 * Reach for this module whenever game logic needs to iterate entity state,
 * perform host sync from ECS data, or resolve durable handles back into
 * current-world entity proofs.
 *
 * @example
 * ```ts
 * // Describe exactly which entities the movement system may see.
 * const MovingActors = Game.Query({
 *   selection: {
 *     // Writable slots declare mutation capability in the query result.
 *     position: Game.Query.write(Position),
 *     // Read-only slots prove presence without granting mutation.
 *     velocity: Game.Query.read(Velocity),
 *     // Optional slots do not affect matching: `undefined` when the entity lacks the component.
 *     sprite: Game.Query.optional(Sprite)
 *   },
 *   // Structural filters describe who participates in the system at all.
 *   with: [Player],
 *   without: [Frozen]
 * })
 *
 * const MoveActors = Game.System("Game/MoveActors", {
 *   queries: { moving: MovingActors },
 *   resources: { dt: Game.System.readResource(DeltaTime) }
 * }, ({ queries, resources }) => {
 *   const dt = resources.dt.get()
 *
 *   for (const { count, position, velocity, sprite } of queries.moving.each()) {
 *     for (let i = 0; i < count; i++) {
 *       const p = position[i]!
 *       const v = velocity[i]!
 *       position[i] = {
 *         x: p.x + v.x * dt,
 *         y: p.y + v.y * dt
 *       }
 *
 *       // An optional column is `undefined` for batches lacking the component.
 *       void sprite?.[i]
 *     }
 *   }
 * })
 * ```
 *
 * @module Query
 * @docGroup core
 *
 * @groupDescription Namespaces
 * Grouped proof helpers that derive precise component evidence from one query selection.
 *
 * @groupDescription Interfaces
 * Public query contracts for selections, filters, matches, and read/write views.
 *
 * @groupDescription Type Aliases
 * Shared query access, proof, and lifecycle helper types.
 *
 * @groupDescription Functions
 * Opt-in change filters (`added`, `changed`, `anyOf`), detached row
 * materialization (`rows`), and the typed lookup errors. Build queries and
 * their selection slots with `Game.Query`.
 */
import type { Descriptor } from "./Descriptor.ts"
import { queryFilteredAttachSymbol, queryHandleInternalsSymbol } from "./internal/featureSymbols.ts"
import * as QueryModule from "./internal/modules/Query.ts"
import type { QueryIteration } from "./internal/modules/System.ts"
import type { QueryHandleInternals } from "./internal/queries.ts"
import { attachQueryFiltered } from "./internal/queryFiltered.ts"
import { materializeRows } from "./internal/queryRows.ts"

export type * from "./internal/modules/Query.ts"
export { missingEntityError, multipleEntitiesError, noEntitiesError, queryMismatchError } from "./internal/modules/Query.ts"

const withFilteredAttach = <T extends object>(filter: T): T => {
  Object.defineProperty(filter, queryFilteredAttachSymbol, { value: attachQueryFiltered, enumerable: false })
  return filter
}

/**
 * Declares a `filters` entry matching entities whose component was added since
 * the reading system's previous run.
 *
 * Change detection is per system: every system sees each addition once, on its
 * first run after the addition, independently of other systems. A system's
 * first run sees every existing component as added. Use this for incremental
 * host sync (such as creating renderer nodes).
 *
 * @example
 * ```ts
 * const AddedRenderable = Game.Query({
 *   selection: {
 *     position: Game.Query.read(Position),
 *     renderable: Game.Query.read(Renderable)
 *   },
 *   filters: [Query.added(Renderable)]
 * })
 * ```
 */
export const added = <D extends Descriptor<"component", string, any>>(descriptor: D): QueryModule.AddedFilter<D> =>
  withFilteredAttach(QueryModule.added(descriptor))

/**
 * Declares a `filters` entry matching entities whose component was added, or
 * changed to a different value, since the reading system's previous run.
 *
 * A write counts when the value differs from the one before the writing
 * system's run. Writing back the value read, or an equal number, is not a
 * change; a new object is one even when its fields are equal. Inserting a
 * component counts as added and changed. Rolled-back writes do not count, and
 * a system never sees its own writes on its next run.
 *
 * @example
 * ```ts
 * const Moved = Game.Query({
 *   selection: { position: Game.Query.read(Position) },
 *   filters: [Query.changed(Position)]
 * })
 * ```
 */
export const changed = <D extends Descriptor<"component", string, any>>(descriptor: D): QueryModule.ChangedFilter<D> =>
  withFilteredAttach(QueryModule.changed(descriptor))

/**
 * Declares a `filters` entry passing when at least one of its `Query.added` /
 * `Query.changed` filters does (filters listed side by side in `filters: [...]`
 * must all pass). Each entity is matched once, however many of its filters pass.
 *
 * @example
 * ```ts
 * const Redraw = Game.Query({
 *   selection: { position: Game.Query.read(Position), sprite: Game.Query.read(Sprite) },
 *   filters: [Query.anyOf(Query.changed(Position), Query.changed(Sprite))]
 * })
 * ```
 */
export const anyOf = <
  const Filters extends readonly [
    QueryModule.LifecycleFilter<Descriptor<"component", string, any>>,
    QueryModule.LifecycleFilter<Descriptor<"component", string, any>>,
    ...ReadonlyArray<QueryModule.LifecycleFilter<Descriptor<"component", string, any>>>
  ]
>(...filters: Filters): QueryModule.AnyOfFilter<Filters[number]["descriptor"]> =>
  withFilteredAttach(QueryModule.anyOf(...filters))

/**
 * Reads every entity of a query handle into detached, read-only plain
 * `{ id, values }` rows in strictly ascending entity id order across all
 * matching archetypes.
 *
 * Use this for views, inspector outputs, or tests that keep values past the
 * run. Inside a per-tick system, iterate batches with `queries.x.each()` (or
 * `queries.x.eachById(...)` when ascending entity id order matters) instead.
 *
 * @example
 * ```ts
 * const ReadPositions = Game.Inspector("Game/ReadPositions", {
 *   queries: { movers: Game.Query({ selection: { position: Game.Query.read(Position) } }) }
 * }, ({ queries }) => Query.rows(queries.movers))
 * ```
 */
export const rows = <Q extends QueryModule.Query.Any<any>>(
  handle: QueryIteration<Q>
): ReadonlyArray<QueryModule.QueryRow<Q>> => {
  const internals = (handle as unknown as { readonly [queryHandleInternalsSymbol]?: QueryHandleInternals })[queryHandleInternalsSymbol]
  if (internals === undefined) {
    throw new Error("Query.rows expects a query handle from a system or inspector")
  }
  return materializeRows(
    internals.engine.ctx,
    internals.query,
    internals.reader.since,
    internals.reader.reverts
  ) as unknown as ReadonlyArray<QueryModule.QueryRow<Q>>
}
