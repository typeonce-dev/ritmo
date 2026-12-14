/**
 * System declarations, typed requirements, and execution context.
 *
 * Systems are the main unit of gameplay behavior in the library. A system
 * declares everything it is allowed to touch up front, and the runtime derives
 * a context that exposes exactly that surface and nothing more.
 *
 * This module is where ECS logic becomes explicit and reviewable:
 *
 * - queries describe which entities may be visited
 * - resources, events, services, and machines are requested by name
 * - change detection is per system: each run sees what changed since its previous run
 * - hidden ambient world access is impossible through the public API
 *
 * Reach for this module whenever you are writing gameplay, simulation, reset,
 * input, host sync, or transition logic that should run inside a schedule.
 *
 * @example
 * ```ts
 * // Define one simulation step with explicit world access.
 * const Move = Game.System("Game/Move", {
 *   queries: {
 *     moving: Game.Query({
 *       selection: {
 *         position: Game.Query.write(Position),
 *         velocity: Game.Query.read(Velocity)
 *       }
 *     })
 *   },
 *   resources: {
 *     dt: Game.System.readResource(DeltaTime)
 *   }
 * }, ({ queries, resources }) => {
 *   const dt = resources.dt.get()
 *
 *   for (const { count, position, velocity } of queries.moving.each()) {
 *     for (let i = 0; i < count; i++) {
 *       const p = position[i]!
 *       const v = velocity[i]!
 *       position[i] = {
 *         x: p.x + v.x * dt,
 *         y: p.y + v.y * dt
 *       }
 *     }
 *   }
 * })
 * ```
 *
 * This module holds the types; a game defines systems and their access with
 * `Game.System`.
 *
 * @module System
 * @docGroup core
 *
 * @groupDescription Interfaces
 * Public system contracts and runtime context view shapes derived from one system specification.
 *
 * @groupDescription Type Aliases
 * Shared system dependency, context, and requirement helper types.
 */
export type * from "./internal/modules/System.ts"
export { readRemoved, readDespawned } from "./internal/lifecycleAccess.ts"
