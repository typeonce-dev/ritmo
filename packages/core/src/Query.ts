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
 * The typed lookup errors. A game builds queries, their slots, and their
 * filters with `Game.Query`.
 */
export type * from "./internal/modules/Query.ts"
export { missingEntityError, multipleEntitiesError, noEntitiesError, queryMismatchError } from "./internal/modules/Query.ts"
