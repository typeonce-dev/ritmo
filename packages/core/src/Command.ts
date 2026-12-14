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
 *   { commands: Command.allow(Command.spawns(Position, Enemy, Health)) },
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
import type { Descriptor } from "./Descriptor.ts"
import type * as EntityScope from "./internal/modules/EntityScope.ts"
import type * as Relation from "./internal/modules/Relation.ts"
import type {
  CommandAccess,
  Permission,
  PermissionKind
} from "./internal/modules/Command.ts"
import {
  commands as makeCommandAccess,
  despawns as makeDespawns,
  despawnsScope as makeDespawnsScope,
  inserts as makeInserts,
  relates as makeRelates,
  removes as makeRemoves,
  spawns as makeSpawns
} from "./internal/modules/Command.ts"
import { commandAttachSymbol, commandVerbSymbol } from "./internal/featureSymbols.ts"
import { attachCommandRuntime } from "./internal/commands.ts"
import type { CommandVerbTable } from "./internal/commands.ts"
import {
  destroyBatch,
  destroyEntity,
  insertComponents,
  insertSingleBatch,
  removeComponents,
  removeSingleBatch,
  spawnBatch,
  spawnEntity
} from "./internal/world.ts"

export type * from "./internal/modules/Command.ts"
export { makeCommands } from "./internal/modules/Command.ts"

type NonEmpty<T> = readonly [T, ...Array<T>]

type PermissionValue<Permissions, Kind extends PermissionKind> =
  Permissions extends Permission<Kind, infer Value> ? Value : never

type RelationPair = { readonly relation: Relation.Relation.Any; readonly related: Relation.RelatedDefinition<any, any, any, any> }

/** Rejects a relation pair passed to `Command.relates(...)`, naming its `relation`. */
type RelatesPairs<Relations extends ReadonlyArray<unknown>> = {
  readonly [I in keyof Relations]: Relations[I] extends { readonly relation: { readonly name: infer Name extends string } }
    ? { readonly __fixSystem__: `${Name} is passed as the pair Descriptor.Hierarchy/Relation(...) returns: pass the relation itself, the pair's .relation` }
    : Relations[I]
}

const tagVerb = <P extends object>(permission: P, verbs: CommandVerbTable): P => {
  Object.defineProperty(permission, commandVerbSymbol, { value: verbs, enumerable: false })
  return permission
}

/**
 * Declares the deferred commands a system may queue, for its spec's `commands`:
 * `commands: Command.allow(Command.spawns(Enemy, Position), Command.despawns(Enemy))`.
 */
export const allow = <const Permissions extends ReadonlyArray<Permission<PermissionKind, unknown>>>(
  ...permissions: Permissions
): CommandAccess<
  PermissionValue<Permissions[number], "spawns">,
  PermissionValue<Permissions[number], "inserts">,
  PermissionValue<Permissions[number], "removes">,
  PermissionValue<Permissions[number], "despawns">,
  PermissionValue<Permissions[number], "despawnsScope">,
  PermissionValue<Permissions[number], "relates">
> => {
  const access = makeCommandAccess(...permissions)
  const verbs: CommandVerbTable = {}
  for (let i = 0; i < permissions.length; i++) {
    const v = (permissions[i] as unknown as Record<symbol, CommandVerbTable | undefined>)[commandVerbSymbol]
    if (v !== undefined) {
      if (v.spawn !== undefined) verbs.spawn = v.spawn
      if (v.despawn !== undefined) verbs.despawn = v.despawn
      if (v.insert !== undefined) verbs.insert = v.insert
      if (v.remove !== undefined) verbs.remove = v.remove
    }
  }
  Object.defineProperty(access, commandAttachSymbol, { value: attachCommandRuntime, enumerable: false })
  Object.defineProperty(access, commandVerbSymbol, { value: verbs, enumerable: false })
  return access
}

/** Allows spawning drafts whose components are all among these and what they require (`Schema.requires`). */
export const spawns = <const Components extends NonEmpty<Descriptor<"component", string, any>>>(
  ...components: Components
): Permission<"spawns", Components[number]> =>
  tagVerb(makeSpawns(...components), { spawn: { single: spawnEntity, batch: spawnBatch } })

/** Allows `despawn` of entities a query proves have one of these components. */
export const despawns = <const Components extends NonEmpty<Descriptor<"component", string, any>>>(
  ...components: Components
): Permission<"despawns", Components[number]> =>
  tagVerb(makeDespawns(...components), { despawn: { single: destroyEntity, batch: destroyBatch } })

/** Allows `insert` (add or replace at the next `applyDeferred()`) of these components. */
export const inserts = <const Components extends NonEmpty<Descriptor<"component", string, any>>>(
  ...components: Components
): Permission<"inserts", Components[number]> =>
  tagVerb(makeInserts(...components), { insert: { single: insertComponents, batch: insertSingleBatch } })

/** Allows `remove` of these components. */
export const removes = <const Components extends NonEmpty<Descriptor<"component", string, any>>>(
  ...components: Components
): Permission<"removes", Components[number]> =>
  tagVerb(makeRemoves(...components), { remove: { single: removeComponents, batch: removeSingleBatch } })

/** Allows `despawnScope` of this scope. */
export const despawnsScope = <const Scope extends EntityScope.EntityScope<string, any>>(
  scope: Scope
): Permission<"despawnsScope", Scope> => makeDespawnsScope(scope)

/**
 * Allows `relate`, `unrelate`, and `reorderChildren` of these relations, and
 * spawning drafts that stage them with `Game.Command.relate(...)`.
 */
export const relates = <const Relations extends NonEmpty<Relation.Relation.Any | RelationPair>>(
  ...relations: RelatesPairs<Relations>
): Permission<"relates", Extract<Relations[number], Relation.Relation.Any>> =>
  makeRelates(...(relations as unknown as NonEmpty<Relation.Relation.Any>)) as never
