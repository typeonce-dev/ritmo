/**
 * Implementation of the public `Entity` module. `src/Entity.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type { Brand } from "../brand.ts"
import { makeHandle } from "../entity.ts"
import type { Descriptor } from "../../Descriptor.ts"
import type { StagedRelation } from "./Relation.ts"
import type { RootToken, Schema } from "../../Schema.ts"

/**
 * Entity identities, proofs, and long-lived handles.
 *
 * `EntityId` is the current-runtime identity used by commands, queries, and
 * lookup. `Handle` is the storage-safe long-lived reference type used when the
 * entity must survive across frames inside components, resources, or events.
 *
 * The important distinction is explicit:
 *
 * - `EntityId` is not proof that an entity has specific components
 * - `Handle` is not proof that the entity is still alive
 * - current-world access must come from queries or checked lookup APIs
 *
 * @example
 * ```ts
 * const PlayerQuery = Game.Query({ selection: { position: Game.Query.read(Position) }, with: [Player] })
 *
 * const FollowPlayer = Game.System("Game/FollowPlayer", { queries: { players: PlayerQuery } }, ({ queries }) => {
 *   for (const { count, entities } of queries.players.each()) {
 *     for (let i = 0; i < count; i++) {
 *       const handle = Game.Entity.handle(entities[i]!, Player)
 *       // Later (another run, or after reading it back from a component):
 *       const resolved = queries.players.get(handle)
 *       if (!resolved.ok) return
 *       console.log(queries.players.read(resolved.value, "position"))
 *     }
 *   }
 * })
 * ```
 */
export type EntityTypeId = "~ritmo/Entity"

/**
 * Runtime value for the entity type id.
 */
const entityTypeId: EntityTypeId = "~ritmo/Entity"
const entityHandleTypeId = "~ritmo/EntityHandle" as const

/**
 * A structural proof describing which components are known to be present.
 *
 * The engine uses proof objects instead of pretending entity ids always know
 * their exact runtime component set.
 */
export type ComponentProof = Record<string, unknown>

/**
 * Root-scoped brand carried by an {@link EntityId} of a bound game.
 * Kept as a named interface so errors print `RootToken<"Game">` instead of
 * expanding the full schema definition.
 */
export interface RootEntityIdBrand<Root> {
  readonly __root?: Root
}

/**
 * Schema-scoped brand carried by an {@link EntityId} when no `RootToken` is
 * given (unbound `EntityId<typeof Game.schema>`).
 */
export interface SchemaEntityIdBrand<S extends Schema.Any, Root> {
  readonly __schema?: S
  readonly __root?: Root
}

/**
 * An opaque entity identity scoped to one game's `RootToken`.
 * Structurally identical to `EntityId<typeof Game.schema, typeof Root>`,
 * without carrying the full `SchemaDefinition` in printed types.
 */
export type RootEntityId<Root> = Brand<typeof entityTypeId, number & RootEntityIdBrand<Root>>

/**
 * An opaque schema-bound entity identity.
 *
 * `EntityId` proves only that the id belongs to a runtime built from schema `S`.
 * It does not prove anything about the entity's current component set.
 *
 * It is a branded number. Committed ids stay unique along one timeline.
 * A failed system or exit phase discards its reservations, and rewind or
 * restore can replace a timeline. Discard external ids from abandoned
 * work. On the current timeline, use it as a `Map` or `Set` key and as an external
 * integration key (a renderer's node map), and printed as itself. The brand
 * keeps it apart from a plain number and from a `Handle` at compile time; at
 * runtime it is the number.
 */
export type EntityId<S extends Schema.Any, Root = unknown> =
  [Root] extends [RootToken]
    ? RootEntityId<Root>
    : Brand<typeof entityTypeId, number & SchemaEntityIdBrand<S, Root>>

/**
 * Named brand carried by a {@link Handle}. `__intent` includes `undefined`
 * so two handles of the same game with different intents can still be compared
 * with `===` / `!==` without TS2367, while keeping handles of different games
 * or a handle and an `EntityId` incompatible.
 */
export interface HandleBrand<
  Root,
  Intent extends Descriptor<"component", string, any> | undefined = undefined
> {
  readonly __root?: Root
  readonly __intent?: Intent | undefined
}

/**
 * A durable, long-lived entity reference intended for storage.
 *
 * Unlike `EntityId`, this is explicitly a cross-frame reference that must be
 * resolved back into current-world access through checked lookup APIs.
 *
 * Like an id, a handle is a branded number: it costs nothing to make in a hot
 * loop, compares with `===`, works as a `Set` or `Map` key, and saves as a
 * plain number in snapshots. The intent, when given, exists only at the
 * type level.
 */
export type Handle<
  Root,
  Intent extends Descriptor<"component", string, any> | undefined = undefined
> = Brand<typeof entityHandleTypeId, number & HandleBrand<Root, Intent>>

/** Type-level helpers for entity handles. */
export namespace Handle {
  /** The game root a handle belongs to. */
  export type Root<T extends import("./Entity.ts").Handle<any, any>> = T extends import("./Entity.ts").Handle<infer R, any> ? R : never
  /** The component a handle was made for (`Game.Entity.handle(id, Player)`), or `undefined` for a plain handle. */
  export type Intent<T extends import("./Entity.ts").Handle<any, any>> =
    T extends import("./Entity.ts").Handle<any, infer I extends Descriptor<"component", string, any> | undefined> ? I : never
}

/**
 * A staged entity with an exact compile-time component proof.
 *
 * Drafts exist before the command queue is flushed. This is the place where the
 * API can safely carry exact structural information.
 */
export interface EntityDraft<S extends Schema.Any, out P extends ComponentProof, Root = unknown, out Relates = never> {
  /**
   * Runtime tag for debugging and pattern matching.
   */
  readonly kind: "EntityDraft"
  /**
   * The schema-bound entity identity associated with the draft.
   */
  readonly id: EntityId<S, Root>
  readonly __schemaRoot?: Root | undefined
  /**
   * Exact staged component proof.
   */
  readonly proof: P
  /**
   * Staged components in insertion order, keyed by their descriptors.
   *
   * `proof` is the typed view of the same data; the runtime applies these
   * entries so storage identity always comes from the descriptor itself.
   */
  readonly components: ReadonlyArray<StagedComponent>
  /**
   * Staged relationship edges attached to the entity before spawn.
   */
  readonly relations: ReadonlyArray<StagedRelation<S, Root>>
  /**
   * The relations `Game.Command.relate(...)` staged on this draft: spawning
   * it needs them in the system's `Game.System.relates(...)`. Type-level only.
   */
  readonly __relates?: (_: never) => Relates
}

/**
 * One staged component value paired with the descriptor that owns it.
 */
export type StagedComponent = readonly [Descriptor<"component", string, any>, unknown]

/**
 * Compile-time proof markers carried by an {@link EntityRef}.
 *
 * `__entity: true` marks a proven entity (distinct from a raw `EntityId`).
 * The proof functions are optional and include `undefined` so entities from
 * two different queries of the same game still overlap under `===` / `!==`
 * (avoiding TS2367), while remaining contravariant for assignability: a ref
 * proving more is a subtype, and a union (`cond ? a : b`) keeps only what
 * both prove.
 */
export interface EntityProofs<Proves = never, Lacks = never, Relates = never> {
  /** Marks a proven entity (distinct from a raw `EntityId`). Type-level only. */
  readonly __entity: true
  /**
   * The component descriptors the query that produced this ref proves (its
   * required slots and `with`): what `commands.despawn`, `insert`, and
   * `remove` check. Type-level only. Contravariant on purpose: a ref proving
   * more is a subtype, so a union of refs (`cond ? a : b`) keeps only what both
   * prove.
   */
  readonly __proves?: ((_: Proves) => void) | undefined
  /**
   * The component descriptors the producing query proves absent (its
   * `without`): what `commands.remove` checks against `Schema.requires`.
   * Type-level only.
   */
  readonly __lacks?: ((_: Lacks) => void) | undefined
  /**
   * The relation descriptors the producing query proves (its required relation
   * slots, `withRelations`, and `withRelated`). Type-level only.
   */
  readonly __relates?: ((_: Relates) => void) | undefined
}

/**
 * One proven entity identity from a query (`batch.entities[i]`, or a
 * `QueryMatch` from `get(id)` / `single()`).
 *
 * At runtime it is the entity's numeric `EntityId` (zero heap allocation).
 * At compile time it also carries what the producing query proved about the
 * entity's components and relations, so `commands.despawn`, `commands.insert`,
 * and `commands.remove` can verify permissions and `Schema.requires`.
 *
 * Because `EntityRef` is a subtype of `EntityId`, pass it directly to
 * `commands`, `lookup`, `queries.x.get`, `Game.Entity.handle`, and `Map`/`Set`
 * keys. To follow an entity across runs, keep it as a `Game.Entity.handle(...)`
 * and resolve it with `queries.x.get(...)` in each run, which is fallible.
 */
export type EntityRef<S extends Schema.Any, Root = unknown, Proves = never, Lacks = never, Relates = never> =
  EntityId<S, Root> & EntityProofs<Proves, Lacks, Relates>

/**
 * The parameter of a lookup or command that takes an id (`queries.x.get`,
 * `lookup.related`, `commands.relate`): an `EntityId` (or `EntityRef` /
 * `QueryMatch`, both subtypes of `EntityId`).
 */
export type IdParameter<S extends Schema.Any, Root = unknown> =
  EntityId<S, Root>

type IdArgRejection<S extends Schema.Any, Root, Target> =
  0 extends 1 & Target ? EntityId<S, Root>
  : Target extends unknown
    ? [Target] extends [EntityId<S, Root>] ? Target
    : [Target] extends [EntityId<any, any>] ? EntityId<S, Root>
    : [Target] extends [Handle<Root, any>] ? "pass an entity id, not a Handle: resolve the handle with queries.x.get(handle) or unwrap it with Game.Entity.id(handle)"
    : [Target] extends [Handle<any, any>] ? EntityId<S, Root>
    : [Target] extends [number] ? "a plain number is not an entity id: pass entities[i] from a query, or check a stored number with Entity.isHandle(Root) and resolve it with queries.x.get(handle) or Game.Entity.id(handle)"
    : EntityId<S, Root>
  : never

type IdArgCheck<S extends Schema.Any, Root, Target> =
  [Target] extends [EntityId<S, Root>] ? unknown : IdArgRejection<S, Root, Target>

/**
 * Checked entity-id argument for lookups and commands that take an `EntityId`:
 * accepts any `EntityId` / `EntityRef` / `QueryMatch` / `SpawnedId` of the
 * same game, and names `Entity.isHandle(Root)` (or `queries.x.get` /
 * `Game.Entity.id`) when given a plain `number` or a `Handle`.
 */
export type IdArg<S extends Schema.Any, Root, Target> =
  unknown extends IdArgCheck<S, Root, Target> ? Target : IdArgCheck<S, Root, Target>

type RootIdArgRejection<Root, Target> =
  0 extends 1 & Target ? RootEntityId<Root>
  : Target extends unknown
    ? [Target] extends [RootEntityId<Root>] ? Target
    : [Target] extends [EntityId<any, any>] ? RootEntityId<Root>
    : [Target] extends [Handle<Root, any>] ? "pass an entity id, not a Handle: resolve the handle with queries.x.get(handle) or unwrap it with Game.Entity.id(handle)"
    : [Target] extends [Handle<any, any>] ? RootEntityId<Root>
    : [Target] extends [number] ? "a plain number is not an entity id: pass entities[i] from a query, or check a stored number with Entity.isHandle(Root) and resolve it with queries.x.get(handle) or Game.Entity.id(handle)"
    : RootEntityId<Root>
  : never

type RootIdArgCheck<Root, Target> =
  [Target] extends [RootEntityId<Root>] ? unknown : RootIdArgRejection<Root, Target>

/** Bound form of {@link IdArg} for a game with a `RootToken` (skips `SchemaDefinition`). */
export type RootIdArg<Root, Target> =
  unknown extends RootIdArgCheck<Root, Target> ? Target : RootIdArgCheck<Root, Target>

type HandleTargetArgRejection<S extends Schema.Any, Root, Target> =
  0 extends 1 & Target ? HandleTarget<S, Root>
  : Target extends unknown
    ? [Target] extends [HandleTarget<S, Root>] ? Target
    : [Target] extends [EntityId<any, any> | { readonly id: EntityId<any, any> }] ? HandleTarget<S, Root>
    : [Target] extends [Handle<Root, any>] ? "this is already a Handle: pass it directly to queries.x.get(handle), or pass an entity id from a query to Game.Entity.handle(...)"
    : [Target] extends [number] ? "a plain number is not an entity id: pass entities[i] from a query, or check a stored number with Entity.isHandle(Root) to narrow it to a Handle"
    : HandleTarget<S, Root>
  : never

type HandleTargetArgCheck<S extends Schema.Any, Root, Target> =
  [Target] extends [HandleTarget<S, Root>] ? unknown : HandleTargetArgRejection<S, Root, Target>

/**
 * Checked target argument for `Game.Entity.handle(target, intent?)`: accepts
 * an `EntityId` or `{ id }` row of the same game, and names
 * `Entity.isHandle(Root)` when given a plain `number`.
 */
export type HandleTargetArg<S extends Schema.Any, Root, Target> =
  unknown extends HandleTargetArgCheck<S, Root, Target> ? Target : HandleTargetArgCheck<S, Root, Target>

type HandleArgRejection<Root, Intent extends Descriptor<"component", string, any>, Target> =
  0 extends 1 & Target ? Handle<Root, Intent | undefined>
  : Target extends unknown
    ? [Target] extends [Handle<Root, Intent | undefined>] ? Target
    : [Target] extends [Handle<any, any>] ? Handle<Root, Intent | undefined>
    : [Target] extends [number] ? "a plain number is not a Handle: pass a Game.Entity.handle(...), or check a stored number with Entity.isHandle(Root) first"
    : Handle<Root, Intent | undefined>
  : never

type HandleArgCheck<Root, Intent extends Descriptor<"component", string, any>, Target> =
  [Target] extends [Handle<Root, Intent | undefined>] ? unknown : HandleArgRejection<Root, Intent, Target>

/**
 * Checked handle argument for `Game.Entity.id(handle)`: accepts a `Handle` of
 * the same game, and names `Entity.isHandle(Root)` when given a plain `number`.
 */
export type HandleArg<Root, Intent extends Descriptor<"component", string, any>, Target> =
  unknown extends HandleArgCheck<Root, Intent, Target> ? Target : HandleArgCheck<Root, Intent, Target>

/**
 * Anything that identifies one current-runtime entity: an `EntityId`
 * (including `EntityRef` / `QueryMatch` from a query), or a `{ id }` row from
 * `queries.x.rows()`.
 */
export type HandleTarget<S extends Schema.Any, Root = unknown> =
  | EntityId<S, Root>
  | { readonly id: EntityId<S, Root> }

/**
 * Converts a current entity into a durable handle for storage.
 *
 * The handle is storage-safe, not a proof of liveness: resolve it later with
 * `queries.x.get(handle)` (through a declared query), which fails explicitly when the entity is gone.
 *
 * Pass an `intent` component when later code assumes a role such as "player"
 * or "damage source". An intent does not prove the component is still present;
 * it forces resolution through a query that proves it.
 *
 * @example
 * ```ts
 * declare const playerId: Entity.EntityId<typeof Game.schema, typeof Root>
 * const Players = Game.Query({ selection: { position: Game.Query.read(Position) }, with: [Player] })
 * declare const entity: Query.QueryEntity<typeof Game.schema, typeof Players>
 * // ---cut---
 * const any = Game.Entity.handle(entity)
 * const player = Game.Entity.handle(playerId, Player)
 * ```
 */
export const handle = <
  S extends Schema.Any,
  Root = unknown,
  const Target = HandleTarget<S, Root>,
  const Intent extends Descriptor<"component", string, any> | undefined = undefined
>(
  target: HandleTargetArg<S, Root, Target>,
  _intent?: Intent
): Handle<Root, Intent> =>
  makeHandle<Root, Intent>(typeof target === "number" ? target : (target as { readonly id: EntityId<S, Root> }).id)

/**
 * Checks that untrusted data is a stored handle for schema root `Root`
 * (optionally with an intent component): a guard to build a handle schema
 * with the game's schema library, so components and resources that store
 * handles validate them like any other value on restore.
 *
 * A handle only names an entity; it never proves the entity exists. Resolving
 * it with `queries.x.get(handle)` (through a declared query) stays the
 * checked step, so any positive integer id passes. Object-shaped handles and
 * other non-numeric values are rejected. A handle is a number, so it needs no
 * `"~encode"`.
 *
 * @example
 * ```ts
 * // Zod (narrow from z.int().min(1) so JSON Schema describes an integer, not `{}`)
 * const Target = Descriptor.ConstructedComponent(z.object({
 *   enemy: z.int().min(1).refine(Entity.isHandle(Root, Health)).meta({ description: "ritmo/Entity.Handle" })
 * }))("Game/Target")
 * ```
 *
 * ```ts
 * // Effect, through the playbook's `codec`
 * import { Schema } from "effect"
 *
 * const EnemyHandle = Schema.Int.pipe(
 *   Schema.check(Schema.isGreaterThanOrEqualTo(1)),
 *   Schema.annotate({ description: "ritmo/Entity.Handle" }),
 *   Schema.refine(Entity.isHandle(Root, Health))
 * )
 * const Target = Descriptor.ConstructedComponent(codec(Schema.Struct({ enemy: EnemyHandle })))("Game/Target")
 * ```
 */
export const isHandle = <
  Root extends RootToken,
  const Intent extends Descriptor<"component", string, any> | undefined = undefined
>(
  _root: Root,
  _intent?: Intent
): (raw: unknown) => raw is Handle<Root, Intent> =>
  (raw: unknown): raw is Handle<Root, Intent> => typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 && raw < Number.MAX_SAFE_INTEGER
