/**
 * Implementation of the public `EntityScope` module. `src/EntityScope.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type { Named } from "../../Descriptor.ts"

/** A nominal entity-lifetime scope tied to one bound game root. */
export interface EntityScope<
  out Name extends string = string,
  out Root = unknown
> {
  readonly kind: "entityScope"
  readonly name: Name
  readonly key: symbol
  /** State changes that despawn every member, applied by `applyStateTransitions(...)`. */
  readonly despawnOn: ReadonlyArray<Trigger>
  readonly __schemaRoot?: Root | undefined
}

/**
 * One state change that despawns a scope: leaving (`exit`) or entering
 * (`enter`) `state` of `machine`.
 */
export interface Trigger {
  readonly phase: "enter" | "exit"
  readonly machine: { readonly key: symbol; readonly name: string }
  readonly state: string | number
}

/** Type-level helpers for entity scopes. */
export namespace EntityScope {
  /** Any entity scope, whatever its name and game; a bound for generic code. */
  export type Any = EntityScope<string, any>
  /** The scope's name, as passed to `Game.EntityScope(name, ...)`. */
  export type Name<T extends Any> = T["name"]
  /** The game root a scope belongs to. */
  export type Root<T extends Any> = T extends EntityScope<string, infer Root> ? Root : never
}

/**
 * Creates one canonical entity-scope token.
 *
 * Normal game code should use `Game.EntityScope(...)` so the returned token is
 * branded to that game's root.
 */
export const make = <const Name extends string, Root = unknown>(
  name: Name,
  despawnOn: ReadonlyArray<Trigger> = []
): Named<Name, EntityScope<Name, Root>> => ({
  kind: "entityScope",
  name,
  key: keyOf(name),
  despawnOn
}) as never

const keyPrefix = "ritmo/entityScope/"

/** The storage key of the scope named `name`: the same for every scope value of that name. */
export const keyOf = (name: string): symbol => Symbol.for(`${keyPrefix}${name}`)

/** The name of the scope behind a storage key made by {@link keyOf}. */
export const nameOf = (key: symbol): string | undefined => {
  const description = Symbol.keyFor(key)
  return description?.startsWith(keyPrefix) ? description.slice(keyPrefix.length) : undefined
}
