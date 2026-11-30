/**
 * Deferred command builders and typed entity-draft helpers.
 *
 * This module exists for the part of ECS work that wants to describe mutation
 * now and make it visible later. Systems often decide that an entity should be
 * spawned, despawned, or extended while iterating queries, but the actual
 * world change is intentionally deferred until the schedule reaches
 * `Game.Schedule.applyDeferred()`.
 *
 * `Command` is therefore the write-side companion to `Query`:
 *
 * - queries prove what exists right now
 * - commands stage what should exist after the next deferred boundary
 *
 * Reach for this module when gameplay logic needs explicit world mutation,
 * especially for setup, reset, projectiles, pickups, despawns, and relation
 * edits that should stay schedule-visible instead of happening implicitly.
 *
 * @example
 * ```ts
 * // Build drafts as values so spawn intent stays explicit inside the system.
 * const EnemyWave = Game.System(
 *   "Game/EnemyWave",
 *   // Declare which components this system may spawn.
 *   { commands: Game.System.commands(Game.System.spawns(Position, Enemy, Health)) },
 *   ({ commands }) => {
 *     const enemy = Game.Command.spawn(
 *       // Validate raw authored input through the constructed descriptor.
 *       Game.Command.entryRaw(Position, { x: 96, y: 32 }),
 *       // Add already-validated marker or config components directly.
 *       [Enemy, {}],
 *       [Health, 3]
 *     )
 *
 *     if (!enemy.ok) {
 *       return
 *     }
 *
 *     // Queue the world write now. The entity becomes visible later.
 *     commands.spawn(enemy.value)
 *   }
 * )
 *
 * // Make the deferred mutation boundary part of the schedule itself.
 * const update = Game.Schedule(
 *   EnemyWave,
 *   Game.Schedule.applyDeferred(),
 *   Move // sees the new enemies: the spawn applied just before
 * )
 * ```
 *
 * @module Command
 * @docGroup core
 *
 * @groupDescription Namespaces
 * Type-level draft helpers that derive exact component proofs while command values are still staged.
 *
 * @groupDescription Interfaces
 * Structural command-side contracts used by the deferred mutation layer.
 *
 * @groupDescription Type Aliases
 * Explicit entry, error, and proof-folding shapes used by staged command builders.
 *
 * @groupDescription Functions
 * The command queue the runtime makes for each system run. A game builds
 * commands with `Game.Command` and declares them with `Game.System.commands`.
 */
export type * from "./internal/modules/Command.ts"
export { makeCommands } from "./internal/modules/Command.ts"
