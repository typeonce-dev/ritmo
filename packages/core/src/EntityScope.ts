/**
 * Typed ownership scopes for groups of runtime entities.
 *
 * An entity scope is a lifetime token, not a component and not proof that an
 * entity is alive. Systems can spawn entities into a scope and later queue one
 * deferred cleanup for the complete group. This is the small piece needed to
 * build scenes without teaching the ECS runtime about menus, levels, overlays,
 * or any other game-specific scene model.
 *
 * Use a scope when a set of entities shares one lifetime and nothing else: a
 * level's walls, a menu's buttons. Membership is flat, unordered, and not
 * queryable. Use `Descriptor.Hierarchy(...)` instead when entities form a
 * parent-child tree: ordered children, `lookup.related` / `descendants`
 * traversal, and children despawned with their parent.
 *
 * A scope whose lifetime is a game state declares it:
 * `Game.EntityScope(name, { despawnOnExit: [Flow, "Playing"] })` despawns
 * every member when `applyStateTransitions(...)` commits that state change,
 * with no system, permission, or marker to place.
 *
 * @module EntityScope
 * @docGroup core
 */
import type { Named } from "./Descriptor.ts"
import type * as Machine from "./internal/modules/Machine.ts"
import type * as Schema from "./Schema.ts"
import type { EntityScope as EntityScopeType, Trigger } from "./internal/modules/EntityScope.ts"
import { make as makeToken } from "./internal/modules/EntityScope.ts"
import { scopeAttachSymbol } from "./internal/featureSymbols.ts"
import { gameInternalsOf } from "./internal/game.ts"
import { attachWorldScopes } from "./internal/worldScopes.ts"

export type * from "./internal/modules/EntityScope.ts"
export { keyOf, nameOf } from "./internal/modules/EntityScope.ts"

/**
 * Declares one entity lifetime scope bound to `game`.
 *
 * Pass `despawnOnExit` or `despawnOnEnter` to despawn every member automatically
 * when `applyStateTransitions(...)` commits that state change.
 */
export const make = <
  S extends Schema.Schema.Any,
  Root,
  const Name extends string,
  Enter extends Machine.StateMachine.Any = never,
  Exit extends Machine.StateMachine.Any = never
>(
  game: Schema.Schema.Game<S, Root>,
  name: Name,
  options?: {
    /** Despawns every member when the machine enters this state, before its `onEnter` schedules run. */
    readonly despawnOnEnter?: readonly [Enter & Machine.SameGame<Enter, Root>, Machine.StateMachine.State<Enter>]
    /** Despawns every member when the machine leaves this state, after its `onExit` schedules run. */
    readonly despawnOnExit?: readonly [Exit & Machine.SameGame<Exit, Root>, Machine.StateMachine.State<Exit>]
  }
): Named<Name, EntityScopeType<Name, Root>> => {
  const internals = gameInternalsOf(game)
  if (internals.definedScopeNames.has(name)) {
    throw new Error(`Duplicate entity scope name: ${name}`)
  }
  const triggers: Array<Trigger> = []
  if (options?.despawnOnExit !== undefined) {
    triggers.push({ phase: "exit", machine: options.despawnOnExit[0], state: options.despawnOnExit[1] })
  }
  if (options?.despawnOnEnter !== undefined) {
    triggers.push({ phase: "enter", machine: options.despawnOnEnter[0], state: options.despawnOnEnter[1] })
  }
  const scope = makeToken(name, triggers) as unknown as EntityScopeType<Name, Root>
  Object.defineProperty(scope, scopeAttachSymbol, { value: attachWorldScopes, enumerable: false })
  internals.definedScopes.push(scope)
  internals.definedScopeNames.add(name)
  internals.scopeAttach = attachWorldScopes
  return scope as Named<Name, EntityScopeType<Name, Root>>
}
