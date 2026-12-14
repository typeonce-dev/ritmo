/**
 * Implementation of the public `Query` module. `src/Query.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import * as DescriptorModule from "../../Descriptor.ts"
import type { Descriptor, StateDefinitions, EntityStateDescriptor, SchemaIssues, StateEncodedOf, StateName, StateValueOf } from "../../Descriptor.ts"
import type { EntityId, EntityProofs, EntityRef, RootEntityId } from "./Entity.ts"
import type * as Result from "../../Result.ts"
import type * as Relation from "./Relation.ts"
import type { RootToken, Schema } from "../../Schema.ts"
import type { ExtraFields } from "../exact.ts"
import { isTag } from "../schema.ts"

type ComponentDescriptor = Descriptor<"component", string, any>

/**
 * Query declarations and typed query slots.
 *
 * Queries are the main way systems gain typed entity access. A query spec is
 * fully explicit:
 *
 * - `selection` declares readable and writable slots
 * - `with` / `without` refine structural matching
 * - `added` / `changed` refine matching to changes since the system's previous run
 * - relation filters refine matching using explicit relation state
 *
 * The key mental model is that query matching is separate from the slot API:
 * required slots affect matching, while `optional(...)` does not.
 *
 * @example
 * ```ts
 * const Moving = Game.Query({
 *   selection: {
 *     position: Game.Query.write(Position),
 *     velocity: Game.Query.read(Velocity),
 *     sprite: Game.Query.optional(Sprite)
 *   },
 *   with: [Position, Velocity]
 * })
 * ```
 */

/**
 * A read access declaration for a descriptor.
 *
 * Read accesses allow systems to observe data without gaining mutation
 * capability in the resulting query or view type.
 */
export interface ReadAccess<D extends ComponentDescriptor> {
  /**
   * Distinguishes read access from write access at both type and runtime level.
   */
  readonly mode: "read"
  /**
   * The descriptor being accessed.
   */
  readonly descriptor: D
}

/**
 * A write access declaration for a descriptor.
 *
 * Write accesses produce writable slots.
 */
export interface WriteAccess<D extends ComponentDescriptor> {
  /**
   * Distinguishes write access from read access at both type and runtime level.
   */
  readonly mode: "write"
  /**
   * The descriptor being accessed.
   */
  readonly descriptor: D
}

/**
 * Any supported query access declaration.
 */
export interface OptionalReadAccess<D extends ComponentDescriptor> {
  /**
   * Distinguishes maybe-present reads from required reads.
   */
  readonly mode: "optional"
  /**
   * The component descriptor being accessed.
   */
  readonly descriptor: D
}

/** A component slot of a selection: `read`, `write`, or `optional`. */
export type Access<D extends ComponentDescriptor> =
  | ReadAccess<D>
  | WriteAccess<D>
  | OptionalReadAccess<D>

/** Anything a query `selection` slot accepts: a component slot or a relation read. */
export type SelectionAccess<
  S extends Schema.Any = Schema.Any,
  Root = unknown
> = Access<ComponentDescriptor> | Relation.SelectionAccess<S, Root>

/**
 * A filter that matches entities whose component was added since the reading
 * system's previous run.
 */
export interface AddedFilter<D extends ComponentDescriptor> {
  readonly kind: "added"
  readonly descriptor: D
}

/**
 * A filter that matches entities whose component was added, or changed to a
 * different value, since the reading system's previous run.
 */
export interface ChangedFilter<D extends ComponentDescriptor> {
  readonly kind: "changed"
  readonly descriptor: D
}

/** An `added` or `changed` filter: the filters `anyOf` combines. */
export type LifecycleFilter<D extends ComponentDescriptor> =
  | AddedFilter<D>
  | ChangedFilter<D>

/**
 * A filter that matches entities passing at least one of its `added` /
 * `changed` filters since the reading system's previous run.
 */
export interface AnyOfFilter<D extends ComponentDescriptor> {
  readonly kind: "anyOf"
  readonly filters: ReadonlyArray<LifecycleFilter<D>>
}

/** An entry of a query's `filters`: `added`, `changed`, or `anyOf`. */
export type Filter<D extends ComponentDescriptor> =
  | LifecycleFilter<D>
  | AnyOfFilter<D>

/**
 * Declares read-only access to a component in a query selection.
 *
 * A required read slot is both a matching requirement and a typing decision:
 * the entity has that component, and the resulting slot becomes a
 * `ReadCell`. Use this for data the system inspects read-only.
 */
export const read = <D extends ComponentDescriptor>(descriptor: D): ReadAccess<D> => ({
  mode: "read",
  descriptor
})

/**
 * Declares writable access to a component in a query selection.
 *
 * Use this when the system is responsible for mutating component state in
 * place. A write slot both requires component presence and exposes the slot as
 * a `WriteCell`, so mutation capability stays visible in the query spec rather
 * than appearing ad hoc in the loop body.
 *
 * Components declared `immutable: true` cannot be written: replace them with
 * `commands.insert(...)` instead. A `Descriptor.Tag` cannot be written
 * either, because it has no data: select it with `read`, or list it in `with`.
 */
export const write = <D extends ComponentDescriptor>(descriptor: D & Writable<D>): WriteAccess<D> => {
  if (DescriptorModule.isImmutable(descriptor)) {
    throw new Error(immutableMessage(descriptor.name))
  }
  if (isTag(descriptor)) {
    throw new Error(tagMessage(descriptor.name))
  }
  return { mode: "write", descriptor }
}

const immutableMessage = (name: string) =>
  `${name} is immutable: replace it with commands.insert(entity, [${name}, value])`

const tagMessage = (name: string) =>
  `${name} is a tag, with no data to write: select it with Game.Query.read(${name}), or list it in \`with\` to only require it`

type NameOf<D> = D extends { readonly name: infer Name extends string } ? Name : never

/**
 * `unknown` for a component a query may write. For one declared
 * `immutable: true`, and for a `Descriptor.Tag`, an argument error naming
 * the fix.
 */
export type Writable<D> = D extends DescriptorModule.Immutable
  ? { readonly __immutable__: `${NameOf<D>} is immutable: replace it with commands.insert(entity, [${NameOf<D>}, value])` }
  : D extends DescriptorModule.ConstructedDescriptor<"component", string, infer Value, any, any>
    ? IsTagValue<Value> extends true
      ? { readonly __fixTag__: `${NameOf<D>} is a tag, with no data to write: select it with Game.Query.read(${NameOf<D>}), or list it in \`with\` to only require it` }
      : unknown
  : unknown

/**
 * Whether a constructed component's value is `{}`, as a `Descriptor.Tag`'s
 * is: `string` fits `{}`, and does not fit `object` or a type with a field.
 */
type IsTagValue<Value> = 0 extends 1 & Value ? false : [string] extends [Value] ? [Value] extends [object] ? true : false : false

/**
 * Declares maybe-present read-only access to a component in a query
 * specification.
 *
 * `optional(...)` is for reading extra data when the entity holds it, not for
 * matching: the query matches entities with or without the component. The
 * slot reads the component's value when the entity holds it and `undefined`
 * when it does not, so check it (`data.sprite?.get()`, or
 * `data.sprite !== undefined`) before reading. For a component whose own
 * value can be `undefined`, an `undefined` slot means absent and `get()`
 * returning `undefined` means present.
 *
 * To match only entities that hold a component (such as "is this the
 * player?"), list it in the query's `with: [Player]` filter, or read it with
 * `Game.Query.read(...)`, instead of an optional slot.
 *
 * @example
 * ```ts
 * // Keep the main query focused on movers, but read sprite data when available.
 * const query = Game.Query({
 *   selection: {
 *     position: Game.Query.read(Position),
 *     sprite: Game.Query.optional(Sprite)
 *   }
 * })
 *
 * const DrawMovers = Game.System("Game/DrawMovers", { queries: { movers: query } }, ({ queries }) => {
 *   for (const { count, sprite } of queries.movers.each()) {
 *     for (let i = 0; i < count; i++) {
 *       const frame = sprite?.[i]?.frame ?? 0
 *       void frame
 *     }
 *   }
 * })
 * ```
 */
export const optional = <D extends ComponentDescriptor>(descriptor: D): OptionalReadAccess<D> => ({
  mode: "optional",
  descriptor
})

/**
 * Declares a filter that matches components added since the reading system's
 * previous run.
 *
 * Change detection is per system: every system sees each addition exactly
 * once, on its first run after the addition, independently of other systems.
 * A system's first run sees every existing component as added. This is the
 * usual entrypoint for incremental host sync, such as creating renderer nodes.
 *
 * @example
 * ```ts
 * const AddedRenderableQuery = Game.Query({
 *   selection: {
 *     position: Game.Query.read(Position),
 *     renderable: Game.Query.read(Renderable)
 *   },
 *   filters: [Game.Query.added(Renderable)]
 * })
 * ```
 */
export const added = <D extends ComponentDescriptor>(descriptor: D): AddedFilter<D> => ({
  kind: "added",
  descriptor
})

/**
 * Declares a filter that matches components added, or changed to a different
 * value, since the reading system's previous run.
 *
 * A write counts when the value differs from the one before the writing
 * system's run: a different number or string (`NaN` equals `NaN`), or a
 * different object. Writing back the value read, or an equal number, is not
 * a change; a new object is one even when its fields are equal, so write the
 * value you read when nothing moved. Inserting a component counts as added
 * and changed. Writes from a system whose run failed are rolled back and do
 * not count. A system never sees its own writes as changes on its next run
 * (it does see the events it emitted).
 *
 * @example
 * ```ts
 * const MovedQuery = Game.Query({
 *   selection: {
 *     position: Game.Query.read(Position)
 *   },
 *   filters: [Game.Query.changed(Position)]
 * })
 * ```
 */
export const changed = <D extends ComponentDescriptor>(descriptor: D): ChangedFilter<D> => ({
  kind: "changed",
  descriptor
})

/**
 * Declares a filter that matches entities passing at least one of `filters`
 * (`added` / `changed`) since the reading system's previous run. Each entity
 * is matched once, however many of its filters pass.
 *
 * Filters listed side by side in `filters: [...]` must all pass; use `anyOf`
 * when any one of them is enough, for example to redraw when either the
 * position or the sprite changed.
 *
 * @example
 * ```ts
 * const RedrawQuery = Game.Query({
 *   selection: { position: Game.Query.read(Position), sprite: Game.Query.read(Sprite) },
 *   filters: [Game.Query.anyOf(Game.Query.changed(Position), Game.Query.changed(Sprite))]
 * })
 * ```
 */
export const anyOf = <
  const Filters extends readonly [
    LifecycleFilter<ComponentDescriptor>,
    LifecycleFilter<ComponentDescriptor>,
    ...ReadonlyArray<LifecycleFilter<ComponentDescriptor>>
  ]
>(...filters: Filters): AnyOfFilter<Filters[number]["descriptor"]> => ({
  kind: "anyOf",
  filters
})

/**
 * A fully explicit query specification.
 *
 * Queries describe exactly which components are read or written, plus optional
 * `with` and `without` filters. They are the source of typed entity proofs.
 */
export interface QuerySpec<
  out Selection extends Record<string, SelectionAccess<any, Root>>,
  out With extends ReadonlyArray<ComponentDescriptor> = [],
  out Without extends ReadonlyArray<ComponentDescriptor> = [],
  out Filters extends ReadonlyArray<Filter<ComponentDescriptor>> = [],
  out WithRelations extends ReadonlyArray<Relation.Relation.Any> = [],
  out WithoutRelations extends ReadonlyArray<Relation.Relation.Any> = [],
  out WithRelated extends ReadonlyArray<Relation.Relation.Any> = [],
  out WithoutRelated extends ReadonlyArray<Relation.Relation.Any> = [],
  Root = unknown
> {
  /**
   * Named access slots that become the query's typed `data`.
   */
  readonly selection: Selection
  /**
   * Components that must be present for an entity to match.
   */
  readonly with: With
  /**
   * Components that must be absent for an entity to match.
   */
  readonly without: Without
  /**
   * Change filters that refine matching relative to the reading system's previous run.
   */
  readonly filters: Filters
  /**
   * Relations that must be present on the entity as outgoing edges.
   */
  readonly withRelations: WithRelations
  /**
   * Relations that must be absent on the entity as outgoing edges.
   */
  readonly withoutRelations: WithoutRelations
  /**
   * Reverse relation collections that must be present and non-empty.
   */
  readonly withRelated: WithRelated
  /**
   * Reverse relation collections that must be absent or empty.
   */
  readonly withoutRelated: WithoutRelated
  /**
   * Hidden schema-root brand used by schema-bound APIs.
   */
  readonly __schemaRoot?: Root | undefined
}

/**
 * Type-level helpers for queries.
 */
export namespace Query {
  /**
   * A non-empty readonly array.
   */
  export type NonEmptyReadonlyArray<T> = readonly [T, ...T[]]

  /**
   * Any supported query specification.
   */
  export type Any<Root = unknown> = QuerySpec<
    Record<string, SelectionAccess<any, Root>>,
    ReadonlyArray<ComponentDescriptor>,
    ReadonlyArray<ComponentDescriptor>,
    ReadonlyArray<Filter<ComponentDescriptor>>,
    ReadonlyArray<Relation.Relation.Any>,
    ReadonlyArray<Relation.Relation.Any>,
    ReadonlyArray<Relation.Relation.Any>,
    ReadonlyArray<Relation.Relation.Any>,
    Root
  >

  /**
   * Extracts the schema-root brand carried by one query.
   */
  export type Root<T extends Any> = T extends QuerySpec<any, any, any, any, any, any, any, any, infer R> ? R : never

  type FilteredDescriptors<F> = F extends { readonly kind: "added" | "changed"; readonly descriptor: infer D } ? D : never

  type RequiredSelectionDescriptors<T extends Any> = {
    readonly [K in keyof T["selection"]]:
      T["selection"][K] extends ReadAccess<infer D> | WriteAccess<infer D> ? D : never
  }[keyof T["selection"]]

  /**
   * Whether one query statically proves the presence of a component descriptor.
   *
   * This is used by durable-handle resolution so intent-qualified handles can
   * only be resolved with queries that actually prove the intended role.
   */
  export type ProvesComponent<
    T extends Any,
    D extends ComponentDescriptor
  > = [Extract<Proven<T>, D>] extends [never]
    ? false
    : true

  /**
   * The component descriptors a query proves its matches have: required
   * selection slots, `with`, and the component of each `added` / `changed`
   * filter (a matching entity has it). A `Query.anyOf` member proves nothing alone.
   */
  export type Proven<T extends Any> = RequiredSelectionDescriptors<T> | T["with"][number] | FilteredDescriptors<T["filters"][number]>

  /** The component descriptors a query proves its matches lack: its `without`. */
  export type Excluded<T extends Any> = T["without"][number]

  type RelationDescriptors<T extends Any> = {
    readonly [K in keyof T["selection"]]:
      T["selection"][K] extends { readonly mode: "readRelation" | "readRelated"; readonly descriptor: infer R } ? R : never
  }[keyof T["selection"]] | T["withRelations"][number] | T["withRelated"][number]

  /** The relations a query proves its entities have: its required relation slots, `withRelations`, and `withRelated`. */
  export type ProvenRelations<T extends Any> = RelationDescriptors<T>

  /**
   * Entity lookup failed because the entity id is not currently alive.
   */
  export interface MissingEntityError {
    readonly _tag: "MissingEntity"
    readonly entityId: number
  }

  /**
   * Entity lookup failed because the entity does not satisfy the query.
   */
  export interface QueryMismatchError {
    readonly _tag: "QueryMismatch"
    readonly entityId: number
  }

  /**
   * A query expected one result, but matched none.
   */
  export interface NoEntitiesError {
    readonly _tag: "NoEntities"
  }

  /**
   * A query expected one result, but matched multiple.
   */
  export interface MultipleEntitiesError {
    readonly _tag: "MultipleEntities"
    readonly count: number
  }

  /**
   * Errors produced by exact entity lookup helpers.
   */
  export type LookupError = MissingEntityError | QueryMismatchError

  /**
   * Errors produced by exact-one query helpers.
   */
  export type SingleError = NoEntitiesError | MultipleEntitiesError
}

/**
 * Deep read projection used by every ECS read capability: what `get()`
 * returns.
 *
 * Helpers that take values read from slots or cells type their parameter
 * `ReadonlyValue<T>`, not `T`, so `get()` results pass in without a cast.
 * To change a value, write a new one with the slot's or cell's `update`; stored values
 * are never mutated in place (a runtime made with `debug` freezes them).
 *
 * @example
 * ```ts
 * import type { ReadonlyValue } from "@typeonce/ritmo/Query"
 *
 * type TuningValue = Descriptor.Descriptor.Value<typeof Tuning>
 * const spawnRate = (tuning: ReadonlyValue<TuningValue>) => tuning.waves[0]?.rate ?? 1
 *
 * Game.System("Game/Spawner", { resources: { tuning: Game.System.readResource(Tuning) } }, ({ resources }) => {
 *   spawnRate(resources.tuning.get())
 * })
 * ```
 */
export type ReadonlyValue<T> =
  T extends string | number | boolean | bigint | symbol | null | undefined ? T
  : T extends (...args: ReadonlyArray<any>) => any ? T
  : T extends ReadonlyMap<infer Key, infer Value> ? ReadonlyMap<ReadonlyValue<Key>, ReadonlyValue<Value>>
  : T extends ReadonlySet<infer Value> ? ReadonlySet<ReadonlyValue<Value>>
  : T extends readonly unknown[] ? { readonly [K in keyof T]: ReadonlyValue<T[K]> }
  : T extends object ? { readonly [K in keyof T]: ReadonlyValue<T[K]> }
  : T

/**
 * A read-only cell of a resource or machine. Entities have {@link ReadSlot}.
 *
 * Object and collection values are deeply readonly so in-place mutation cannot
 * bypass lifecycle tracking, validation, or a system transaction.
 */
export interface ReadCell<T> {
  /**
   * Reads the current value.
   */
  get(): ReadonlyValue<T>
}

/**
 * A mutable cell of a resource. Entities have {@link WriteSlot}.
 *
 * This gives a narrow mutation surface instead of exposing raw storage objects.
 * Values written here are already valid. Data that still needs validation
 * goes through its descriptor's schema: declare the descriptor with
 * `Descriptor.ConstructedComponent` / `ConstructedResource` and write with
 * `setRaw` / `updateRaw` on its {@link ConstructedWriteCell}.
 */
export interface WriteCell<T, Name extends string = string> extends ReadCell<T> {
  /**
   * Replaces the current value. Takes the readonly shape reads return, so a
   * value read from any slot or cell can be written back as it is.
   *
   * The world owns `value` from here (`debug` freezes it, and
   * `ritmo/no-mutate-after-write` rejects mutations to it afterwards): build a
   * new value to change it later.
   */
  set(value: ReadonlyValue<T>): void
  /**
   * Updates the current value based on the previous one. Return a new value
   * (`(body) => ({ ...body, x: body.x + 1 })`); the world owns it, as with
   * `set`. A field the value does not have does not compile, spread or not
   * (see {@link ExactUpdate}).
   */
  update<Next extends ReadonlyValue<T>>(f: ((current: ReadonlyValue<T>) => Next) & ExactUpdate<T, Next, Name>): void
}

/**
 * Writable cell for a resource backed by a constructed descriptor.
 *
 * This extends the normal write-cell surface with explicit raw-validation
 * helpers. It never appears for transient descriptors.
 */
export interface ConstructedWriteCell<T, Raw, Error, Name extends string = string> extends WriteCell<T, Name> {
  /**
   * Validates one raw candidate and writes it only on success.
   *
   * @example
   * ```ts
   * declare const position: Query.ConstructedWriteCell<{ x: number; y: number }, { x: number; y: number }, unknown>
   * // ---cut---
   * const written = position.setRaw({ x: 16, y: 24 })
   * if (!written.ok) console.error(written.error)
   * ```
   */
  setRaw(raw: Raw): Result.Result<void, Error>
  /**
   * Derives one raw candidate from the current value, validates it, and writes
   * it only on success.
   *
   * @example
   * ```ts
   * declare const position: Query.ConstructedWriteCell<{ x: number; y: number }, { x: number; y: number }, unknown>
   * // ---cut---
   * const written = position.updateRaw((current) => ({
   *   x: current.x + 1,
   *   y: current.y
   * }))
   * if (!written.ok) console.error(written.error)
   * ```
   */
  updateRaw<Next extends Raw>(f: ((current: ReadonlyValue<T>) => Next) & ExactUpdate<Raw, Next, Name>): Result.Result<void, Error>
}

/**
 * Rejects an `update` (or `updateRaw`) callback of a component or resource
 * whose result has a field the value does not have. A spread in a callback's
 * result escapes TypeScript's excess property check, so `({ ...p, xx: 1 })`
 * would store `xx` next to the value's own fields, and a save holding it
 * would fail to restore against a strict schema. `Name` is the component or
 * resource.
 */
export type ExactUpdate<T, Next, Name extends string> =
  [ExtraFields<T, Next>] extends [never] ? unknown
    : { readonly __fixUpdate__: `${Name} has no field ${ExtraFields<T, Next> & string}: return only its own fields` }

/**
 * A `transition` or `update` found the entity state in another state, so
 * nothing was written.
 */
export interface EntityStateMismatchError<State extends string> {
  readonly _tag: "EntityStateMismatch"
  /** Name of the `Descriptor.EntityState` component. */
  readonly component: string
  /** The state the move expected (`from`, or `update`'s `state`). */
  readonly expected: State
  /** The state the component was actually in. */
  readonly actual: State
}

/**
 * The states every one of `From` may move to in a transition graph (of an
 * entity state or a state machine): with a union `from`, only the moves all
 * of them allow.
 */
export type StateTargets<Transitions, From extends keyof Transitions> =
  (From extends unknown ? (to: Transitions[From] extends ReadonlyArray<infer To> ? To : never) => void : never) extends
    (to: infer To) => void ? To : never

/** The names of a state's fields: its value's keys besides `_tag`. */
type StateFieldName<States extends StateDefinitions, State extends StateName<States>> = Exclude<keyof StateValueOf<States, State>, "_tag">

/** A state's fields as a write takes them: the value without `_tag`. */
export type StateData<States extends StateDefinitions, State extends StateName<States>> = ReadonlyValue<
  { readonly [Field in StateFieldName<States, State>]: StateValueOf<States, State>[Field] }
>

/**
 * `data` of a `transition` into `To` (of an entity state or a state machine):
 * required with all of `To`'s fields, and absent for a state without fields.
 */
export type StateMoveData<States extends StateDefinitions, To extends StateName<States>> =
  [StateFieldName<States, To>] extends [never] ? { readonly data?: never } : { readonly data: StateData<States, To> }

/**
 * What the callback of an `update` (of an entity state or a state machine)
 * returns for `State`: its fields, and optionally its own `_tag` (from a
 * spread of the current value).
 */
export type StateUpdateResult<States extends StateDefinitions, State extends StateName<States>> =
  StateData<States, State> & { readonly _tag?: State }

/**
 * Rejects an `update` callback (of an entity state or a state machine) when
 * its result has a field `State` does not have. A spread in a callback's
 * result escapes TypeScript's excess property check, and a field of another
 * state would otherwise be written next to this state's fields. `Move` names
 * the way to change state instead.
 */
export type StateExactFields<States extends StateDefinitions, State extends StateName<States>, Next, Move extends string> =
  [Exclude<keyof Next, keyof StateValueOf<States, State>>] extends [never] ? unknown
    : { readonly data: `${State} has no field ${Exclude<keyof Next, keyof StateValueOf<States, State>> & string}: write only this state's fields, or move with ${Move}` }

/**
 * What the compiler prints when a read-only batch column is passed where a
 * {@link WritableColumn} is expected.
 */
export type ReadOnlyColumnFix = "this column is read-only: write a component through the column of a Game.Query.write(...) slot, and move an entity state with transition(...) or setRaw(...)"

/**
 * One read-only column of a query batch (`queries.x.each()`): the value of
 * each of the batch's `count` entities, by index. What a
 * `Game.Query.read(...)` or `optional(...)` slot, a field of a struct
 * component, and `entities` expose.
 *
 * It has no `length` and is not iterable: the storage behind it is longer
 * than the batch, so loop `for (let i = 0; i < count; i++)` and never past
 * `count`. To keep values past the run, push them into an array in that loop,
 * or call `queries.x.rows()`.
 *
 * A helper that only reads takes this type: it accepts read columns, write
 * columns, and (in a unit test) a plain array. A helper that writes takes
 * {@link WritableColumn}.
 *
 * @example
 * ```ts
 * const Health = Descriptor.TransientComponent(0)("Column/Health")
 * const Game = Schema.bind(Schema.fragment({ components: { Health } }), Schema.defineRoot("Column"))
 * // ---cut---
 * const total = (column: Query.ReadonlyColumn<number>, count: number): number => {
 *   let sum = 0
 *   for (let i = 0; i < count; i++) sum += column[i]!
 *   return sum
 * }
 *
 * const Living = Game.Query({ selection: { health: Game.Query.read(Health) } })
 * Game.System("Column/Total", { queries: { living: Living } }, ({ queries }) => {
 *   for (const { count, health } of queries.living.each()) total(health, count)
 * })
 * ```
 */
export interface ReadonlyColumn<out T> {
  readonly [index: number]: T
  /** Type-level only: marks a batch column that must not be written. Never set at runtime. */
  readonly __fixWrite__?: ReadOnlyColumnFix | undefined
}

/**
 * One writable column of a query batch (`queries.x.each()`): what a
 * `Game.Query.write(...)` slot, and each field of a struct component it
 * selects, exposes. Writing `column[i]` is the tracked write of that entity's
 * value.
 *
 * It has no `length` and is not iterable: loop
 * `for (let i = 0; i < count; i++)`, as with {@link ReadonlyColumn}.
 *
 * A helper that writes takes this type: it accepts write columns and (in a
 * unit test) a plain array, and rejects a read-only column with
 * {@link ReadOnlyColumnFix}.
 *
 * @example
 * ```ts
 * const Health = Descriptor.TransientComponent(0)("Column/Health")
 * const Game = Schema.bind(Schema.fragment({ components: { Health } }), Schema.defineRoot("Column"))
 * // ---cut---
 * const decay = (column: Query.WritableColumn<number>, count: number): void => {
 *   for (let i = 0; i < count; i++) column[i] = column[i]! - 1
 * }
 *
 * const Living = Game.Query({ selection: { health: Game.Query.write(Health) } })
 * Game.System("Column/Decay", { queries: { living: Living } }, ({ queries }) => {
 *   for (const { count, health } of queries.living.each()) decay(health, count)
 * })
 * ```
 */
export interface WritableColumn<T> {
  [index: number]: T
  /** Type-level only: a read-only column, which sets this mark, does not fit here. Never set at runtime. */
  readonly __fixWrite__?: undefined
}

/** Read-only Structure-of-Arrays field columns of a struct component in a batch. */
export type StructReadColumns<T> = {
  readonly [K in keyof T]: ReadonlyColumn<ReadonlyValue<T[K]>>
}

/** Writable Structure-of-Arrays field columns of a struct component in a batch. */
export type StructWriteColumns<T> = {
  readonly [K in keyof T]: WritableColumn<ReadonlyValue<T[K]>>
}

/**
 * The type of an entity state batch slot's `set`: the unchecked write, for an
 * entity state declared without `transitions`.
 */
export type UncheckedEntityStateBatchWrite<States extends StateDefinitions, Transitions> =
  { readonly [State in StateName<States>]: ReadonlyArray<StateName<States>> } extends Transitions
    ? (index: number, value: ReadonlyValue<StateValueOf<States, StateName<States>>>) => void
    : { readonly __fixMove__: "this entity state declares `transitions`: move it with transition(index, { from, to, data }), which checks the graph and the current state, or write external data with setRaw(index, raw)" }

/**
 * Write column of an entity state component (`Descriptor.EntityState`) inside
 * a query batch (`query.each()`). Index with `0 <= index < count`: like every
 * column, it has no `length`. Reading is by index or `get(index)`; a write
 * goes through `transition`, `update`, `set`, or `setRaw`, never `slot[i] =`.
 * The four that write throw a defect for an index that is not a row of the
 * batch, naming the component, the index, and the rows. A read outside the
 * rows gives `undefined`, by index and through `get`.
 */
export interface EntityStateBatchSlot<States extends StateDefinitions, Transitions> {
  readonly [index: number]: ReadonlyValue<StateValueOf<States, StateName<States>>>
  /** Type-level only: marks a batch column that must not be written by index. Never set at runtime. */
  readonly __fixWrite__?: ReadOnlyColumnFix | undefined
  get(index: number): ReadonlyValue<StateValueOf<States, StateName<States>>>
  transition<const From extends keyof States & keyof Transitions & string, const To extends StateTargets<Transitions, From> & keyof States & string>(
    index: number,
    move: { readonly from: From; readonly to: To } & StateMoveData<States, To>
  ): Result.Result<void, EntityStateMismatchError<StateName<States>>>
  update<const State extends keyof States & string, Next extends StateUpdateResult<States, State>>(
    index: number,
    change: {
      readonly state: State
      readonly data: (current: ReadonlyValue<StateValueOf<States, State>>) => Next
    } & StateExactFields<States, State, Next, "transition">
  ): Result.Result<void, EntityStateMismatchError<StateName<States>>>
  readonly set: UncheckedEntityStateBatchWrite<States, Transitions>
  setRaw(index: number, raw: StateEncodedOf<States>): Result.Result<void, SchemaIssues>
}

type BatchReadColumn<D extends ComponentDescriptor> =
  D extends import("../../Descriptor.ts").StructDescriptor
    ? StructReadColumns<Descriptor.Value<D>>
    : ReadonlyColumn<ReadonlyValue<Descriptor.Value<D>>>

type BatchWriteColumn<D extends ComponentDescriptor> =
  D extends EntityStateDescriptor<string, infer States, infer Transitions>
    ? EntityStateBatchSlot<States, Transitions extends undefined ? { readonly [State in StateName<States>]: ReadonlyArray<StateName<States>> } : Transitions>
    : D extends import("../../Descriptor.ts").StructDescriptor
    ? StructWriteColumns<Descriptor.Value<D>>
    : WritableColumn<ReadonlyValue<Descriptor.Value<D>>>

type RelationBatchSlot<Access> =
  Access extends Relation.RelationReadAccess<any, infer S extends Schema.Any, infer Root> ? ReadonlyColumn<EntityId<S, Root>>
  : Access extends Relation.BoundRelationReadAccess<any, infer Root> ? ReadonlyColumn<RootEntityId<Root>>
  : Access extends Relation.OptionalRelationReadAccess<any, infer S extends Schema.Any, infer Root> ? ReadonlyColumn<EntityId<S, Root> | undefined>
  : Access extends Relation.BoundOptionalRelationReadAccess<any, infer Root> ? ReadonlyColumn<RootEntityId<Root> | undefined>
  : Access extends Relation.RelatedReadAccess<any, infer S extends Schema.Any, infer Root> ? ReadonlyColumn<ReadonlyArray<EntityId<S, Root>>>
  : Access extends Relation.BoundRelatedReadAccess<any, infer Root> ? ReadonlyColumn<ReadonlyArray<RootEntityId<Root>>>
  : Access extends Relation.OptionalRelatedReadAccess<any, infer S extends Schema.Any, infer Root> ? ReadonlyColumn<ReadonlyArray<EntityId<S, Root>> | undefined>
  : Access extends Relation.BoundOptionalRelatedReadAccess<any, infer Root> ? ReadonlyColumn<ReadonlyArray<RootEntityId<Root>> | undefined>
  : never

/** The column view of one selection entry inside a {@link QueryBatch}. */
export type BatchSlot<Access> =
  Access extends ReadAccess<infer D> ? BatchReadColumn<D>
  : Access extends OptionalReadAccess<infer D> ? BatchReadColumn<D> | undefined
  : Access extends WriteAccess<infer D> ? BatchWriteColumn<D>
  : RelationBatchSlot<Access>

/**
 * Bound form of {@link QueryBatch} for a game with a `RootToken`: identical to
 * `QueryBatch<typeof Game.schema, Q>`, without carrying the full
 * `SchemaDefinition` in printed types.
 */
export type BoundQueryBatch<Q extends Query.Any> = {
  readonly count: number
  readonly entities: ReadonlyColumn<BoundQueryEntity<Q>>
} & {
  readonly [K in keyof Q["selection"]]: BatchSlot<Q["selection"][K]>
}

/**
 * One contiguous columnar batch yielded by `queries.x.each()` and passed to
 * `queries.x.eachById(...)`.
 *
 * Iterate indices `0 <= i < count`. `entities[i]` is the entity's proven id
 * (in strictly ascending entity id order within this batch; separate batches
 * from `each()` are grouped by archetype rather than merged by id across
 * archetypes — use `eachById(...)` when global ascending entity id order
 * matters), and each selection key exposes its contiguous column(s). `count`
 * is the only length: a column has none, because the storage behind it is
 * longer than the batch. Valid only during the run that handed it out.
 */
export type QueryBatch<S extends Schema.Any, Q extends Query.Any> =
  [Query.Root<Q>] extends [RootToken]
    ? BoundQueryBatch<Q>
    : {
        readonly count: number
        readonly entities: ReadonlyColumn<QueryEntity<S, Q>>
      } & {
        readonly [K in keyof Q["selection"]]: BatchSlot<Q["selection"][K]>
      }

declare const queryMatchMarker: unique symbol
declare const queryMatchBrand: unique symbol

/**
 * Named brand carried by {@link QueryMatch}. `[queryMatchMarker]` marks a
 * resolved match (distinct from `batch.entities[i]` and raw ids), while
 * `[queryMatchBrand]` is optional with `| undefined` so matches from two
 * different queries of the same game can be compared with `===` / `!==`
 * without TS2367, while {@link MatchOf} still checks the exact producing query.
 */
export interface QueryMatchBrand<Q extends Query.Any> {
  readonly [queryMatchMarker]: true
  readonly [queryMatchBrand]?: ((query: Q) => Q) | undefined
}

/**
 * Bound form of {@link QueryMatch} for a game with a `RootToken`: identical to
 * `QueryMatch<typeof Game.schema, Q>`, without carrying the full
 * `SchemaDefinition` in printed types.
 */
export type BoundQueryMatch<Q extends Query.Any> =
  BoundQueryEntity<Q> & QueryMatchBrand<Q>

/**
 * One resolved entity from `queries.x.single()`, `singleOptional()`, `get(id)`,
 * `children(...)`, or `descendants(...)`.
 *
 * At runtime it is the numeric `EntityId` (zero allocations). At compile time
 * it is a {@link QueryEntity} (goes directly to `commands`, `lookup`, and
 * `Game.Entity.handle(...)`) branded with `Q`, unlocking `queries.x.read(match, slot)`,
 * `write(...)`, `update(...)`, `transition(...)`, `setRaw(...)`, and `updateRaw(...)`.
 *
 * Valid only during the run that handed it out, and only for the query that
 * handed it out: to use the entity with another query, resolve it there with
 * `queries.other.get(match)`.
 */
export type QueryMatch<S extends Schema.Any, Q extends Query.Any> =
  [Query.Root<Q>] extends [RootToken]
    ? BoundQueryMatch<Q>
    : QueryEntity<S, Q> & QueryMatchBrand<Q>

/**
 * Bound form of {@link MatchOf} for a game with a `RootToken`: skips the
 * `RootToken` check and omits `SchemaDefinition`.
 */
export type BoundMatchOf<Q extends Query.Any, Match> =
  [Match] extends [BoundQueryMatch<Q>] ? Match
  : [Match] extends [{ readonly [queryMatchMarker]: true }]
    ? "this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns"
    : [undefined] extends [Match]
      ? "this match can be undefined: singleOptional() holds undefined when no entity matches, so check `value !== undefined` before using it"
      : "pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead"

/**
 * The `entity` argument of `queries.x.read(...)`, `write(...)`, `update(...)`,
 * `transition(...)`, and `updateRaw(...)`: a {@link QueryMatch} this query
 * handed out, as it is; otherwise the message naming the fix.
 */
export type MatchOf<S extends Schema.Any, Q extends Query.Any, Match> =
  [Match] extends [QueryMatch<S, Q>] ? Match
  : [Match] extends [{ readonly [queryMatchMarker]: true }]
    ? "this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns"
    : [undefined] extends [Match]
      ? "this match can be undefined: singleOptional() holds undefined when no entity matches, so check `value !== undefined` before using it"
      : "pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead"

/** Bound form of {@link ProvenEntityOf} for a game with a `RootToken`. */
export type BoundProvenEntityOf<Q extends Query.Any, Entity> =
  [Entity] extends [BoundQueryEntity<Q>] ? Entity
    : "this entity is not proven to match this query: pass entities[i] of this query's each(), or resolve the entity with queries.x.get(id) and pass the match that returns"

/**
 * The `entity` argument of `queries.x.setRaw(...)`: an entity this query
 * proves (`batch.entities[i]` from `each()` or `eachById(...)`, or a {@link QueryMatch}), as it is; otherwise
 * the message naming the fix.
 */
export type ProvenEntityOf<S extends Schema.Any, Q extends Query.Any, Entity> =
  [Entity] extends [QueryEntity<S, Q>] ? Entity
    : "this entity is not proven to match this query: pass entities[i] of this query's each(), or resolve the entity with queries.x.get(id) and pass the match that returns"

/**
 * Bound form of {@link QueryEntity} for a game with a `RootToken`: identical
 * to `QueryEntity<typeof Game.schema, Q>`, without carrying the full
 * `SchemaDefinition` in printed types.
 */
export type BoundQueryEntity<Q extends Query.Any> =
  RootEntityId<Query.Root<Q>> & EntityProofs<Query.Proven<Q>, Query.Excluded<Q>, Query.ProvenRelations<Q>>

/**
 * The proven entity identity type of a query (`batch.entities[i]`, and every
 * {@link QueryMatch}). At runtime it is the numeric `EntityId`; at compile time
 * it carries the query's component and relation proofs for `commands`.
 */
export type QueryEntity<S extends Schema.Any, Q extends Query.Any> =
  [Query.Root<Q>] extends [RootToken]
    ? BoundQueryEntity<Q>
    : EntityRef<S, Query.Root<Q>, Query.Proven<Q>, Query.Excluded<Q>, Query.ProvenRelations<Q>>

type RelationQueryValue<Access> =
  Access extends Relation.RelationReadAccess<any, infer S extends Schema.Any, infer Root> ? EntityId<S, Root>
  : Access extends Relation.BoundRelationReadAccess<any, infer Root> ? RootEntityId<Root>
  : Access extends Relation.OptionalRelationReadAccess<any, infer S extends Schema.Any, infer Root> ? EntityId<S, Root> | undefined
  : Access extends Relation.BoundOptionalRelationReadAccess<any, infer Root> ? RootEntityId<Root> | undefined
  : Access extends Relation.RelatedReadAccess<any, infer S extends Schema.Any, infer Root> ? ReadonlyArray<EntityId<S, Root>>
  : Access extends Relation.BoundRelatedReadAccess<any, infer Root> ? ReadonlyArray<RootEntityId<Root>>
  : Access extends Relation.OptionalRelatedReadAccess<any, infer S extends Schema.Any, infer Root> ? ReadonlyArray<EntityId<S, Root>> | undefined
  : Access extends Relation.BoundOptionalRelatedReadAccess<any, infer Root> ? ReadonlyArray<RootEntityId<Root>> | undefined
  : never

/**
 * The plain values of one entity of a query: one field per entry of its
 * `selection`, each what that slot holds (`undefined` for an optional slot
 * whose entity lacks the component). What `queries.x.rows()` holds in `values`,
 * and what `queries.x.read(match, slot)` returns.
 */
export type QueryValues<T extends Query.Any> = {
  readonly [K in keyof T["selection"]]:
    T["selection"][K] extends ReadAccess<infer D> ? ReadonlyValue<Descriptor.Value<D>>
    : T["selection"][K] extends OptionalReadAccess<infer D> ? ReadonlyValue<Descriptor.Value<D>> | undefined
    : T["selection"][K] extends WriteAccess<infer D> ? ReadonlyValue<Descriptor.Value<D>>
    : RelationQueryValue<T["selection"][K]>
}

/**
 * Bound form of {@link QueryRow} for a game with a `RootToken`: structurally
 * identical to `QueryRow<typeof Game.schema, Q>`, without carrying the full
 * `SchemaDefinition` in printed types.
 */
export interface BoundQueryRow<Q extends Query.Any> {
  readonly id: RootEntityId<Query.Root<Q>>
  readonly values: QueryValues<Q>
}

/**
 * One entity of a query read into plain values: its id and its
 * {@link QueryValues}. What `queries.x.rows()` returns.
 */
export interface QueryRow<S extends Schema.Any, Q extends Query.Any> {
  readonly id: EntityId<S, Query.Root<Q>>
  readonly values: QueryValues<Q>
}

/** Selection slot names that are writable on query `Q`. */
export type WriteSlotName<Q extends Query.Any> = {
  readonly [K in keyof Q["selection"] & string]:
    Q["selection"][K] extends WriteAccess<any> ? K : never
}[keyof Q["selection"] & string]

/** Selection slot names that are writable non-EntityState components on query `Q`. */
export type RegularWriteSlotName<Q extends Query.Any> = {
  readonly [K in keyof Q["selection"] & string]:
    Q["selection"][K] extends WriteAccess<infer D>
      ? D extends EntityStateDescriptor<any, any, any> ? never : K
      : never
}[keyof Q["selection"] & string]

/** Selection slot names that are writable `EntityState` components on query `Q`. */
export type EntityStateWriteSlotName<Q extends Query.Any> = {
  readonly [K in keyof Q["selection"] & string]:
    Q["selection"][K] extends WriteAccess<infer D>
      ? D extends EntityStateDescriptor<any, any, any> ? K : never
      : never
}[keyof Q["selection"] & string]

/** Value accepted by `queries.x.write(match, slot, value)`. Rejects `EntityState` with `transitions`. */
export type WriteSlotInput<Q extends Query.Any, K extends keyof Q["selection"]> =
  Q["selection"][K] extends WriteAccess<infer D>
    ? D extends EntityStateDescriptor<string, infer States, infer Transitions>
      ? Transitions extends undefined
        ? ReadonlyValue<StateValueOf<States, StateName<States>>>
        : { readonly __fixMove__: "this entity state declares `transitions`: move it with transition(match, slot, { from, to, data }), which checks the graph and the current state, or write external data with setRaw(match, slot, raw)" }
      : ReadonlyValue<Descriptor.Value<D>>
    : never

/** Unwrapped value type of writable slot `K` on query `Q`. */
export type WriteSlotValue<Q extends Query.Any, K extends keyof Q["selection"]> =
  Q["selection"][K] extends WriteAccess<infer D> ? Descriptor.Value<D> : never

/** Descriptor name of writable slot `K` on query `Q`. */
export type WriteSlotDescriptorName<Q extends Query.Any, K extends keyof Q["selection"]> =
  Q["selection"][K] extends WriteAccess<infer D> ? DescriptorName<D> : string

/** State definitions of writable `EntityState` slot `K` on query `Q`. */
export type EntityStateSlotStates<Q extends Query.Any, K extends keyof Q["selection"]> =
  Q["selection"][K] extends WriteAccess<EntityStateDescriptor<string, infer States, any>> ? States : never

/** Transition table of writable `EntityState` slot `K` on query `Q`. */
export type EntityStateSlotTransitions<Q extends Query.Any, K extends keyof Q["selection"]> =
  Q["selection"][K] extends WriteAccess<EntityStateDescriptor<string, infer States, infer Transitions>>
    ? Transitions extends undefined
      ? { readonly [State in StateName<States>]: ReadonlyArray<StateName<States>> }
      : Transitions
    : never

/**
 * Selection slot names that are writable constructed components on query `Q`.
 */
export type ConstructedWriteSlotName<Q extends Query.Any> = {
  readonly [K in keyof Q["selection"] & string]:
    Q["selection"][K] extends WriteAccess<infer D>
      ? D extends import("../../Descriptor.ts").ConstructedDescriptor<"component", string, any, any, any> ? K : never
      : never
}[keyof Q["selection"] & string]

/**
 * Selection slot names that are writable constructed non-EntityState components
 * on query `Q` (valid targets for `updateRaw`).
 */
export type ConstructedRegularWriteSlotName<Q extends Query.Any> = {
  readonly [K in keyof Q["selection"] & string]:
    Q["selection"][K] extends WriteAccess<infer D>
      ? D extends EntityStateDescriptor<any, any, any>
        ? never
        : D extends import("../../Descriptor.ts").ConstructedDescriptor<"component", string, any, any, any> ? K : never
      : never
}[keyof Q["selection"] & string]

/** Raw input type of constructed write slot `K` on query `Q`. */
export type ConstructedWriteRaw<Q extends Query.Any, K extends keyof Q["selection"]> =
  Q["selection"][K] extends WriteAccess<import("../../Descriptor.ts").ConstructedDescriptor<"component", string, any, infer Raw, any>>
    ? Raw
    : never

/** Construction error type of constructed write slot `K` on query `Q`. */
export type ConstructedWriteError<Q extends Query.Any, K extends keyof Q["selection"]> =
  Q["selection"][K] extends WriteAccess<import("../../Descriptor.ts").ConstructedDescriptor<"component", string, any, any, infer Err>>
    ? Err
    : never

/** Rejects reserved batch property names (`count`, `entities`) in a query `selection`. */
export type CheckedSelection<Selection> =
  Extract<keyof Selection, "count" | "entities"> extends never
    ? unknown
    : { readonly [K in Extract<keyof Selection, "count" | "entities">]: { readonly __fixSelection__: `"${K & string}" is reserved on query batches: choose another selection slot name` } }

/**
 * Creates a typed missing-entity error.
 */
export const missingEntityError = (entityId: number): Query.MissingEntityError => ({
  _tag: "MissingEntity",
  entityId
})

/**
 * Creates a typed query-mismatch error.
 */
export const queryMismatchError = (entityId: number): Query.QueryMismatchError => ({
  _tag: "QueryMismatch",
  entityId
})

/**
 * Creates a typed zero-match error.
 */
export const noEntitiesError = (): Query.NoEntitiesError => ({
  _tag: "NoEntities"
})

/**
 * Creates a typed multi-match error.
 */
export const multipleEntitiesError = (count: number): Query.MultipleEntitiesError => ({
  _tag: "MultipleEntities",
  count
})

/**
 * `T` itself, but not a place inference reads from: a list a query omits
 * stays `[]` even when the call sits where a wider query type is expected
 * (`queries: { ... }` in a spec). Unlike `NoInfer`, it prints as `T`.
 */
// `T` appears only as the check type, which inference never reads.
export type Uninferred<T, Bound> = [T] extends [infer U extends Bound] ? U : never

type DescriptorName<D> = D extends { readonly name: infer Name extends string } ? Name : never

/** The names a query requires: its read and write slots, `with`, and plain `added` / `changed` filters. */
type RequiredNames<Selection, With extends ReadonlyArray<unknown>, Filters extends ReadonlyArray<unknown>> =
  | DescriptorName<{ readonly [K in keyof Selection]: Selection[K] extends { readonly mode: "read" | "write"; readonly descriptor: infer D } ? D : never }[keyof Selection]>
  | DescriptorName<With[number]>
  | DescriptorName<Filters[number] extends infer F ? F extends { readonly kind: "added" | "changed"; readonly descriptor: infer D } ? D : never : never>

/**
 * Rejects a `without` naming a component the query also requires: such a
 * query can never match. Use it on the `without` list of a query spec.
 */
export type ExclusionsPossible<Selection, With extends ReadonlyArray<unknown>, Without extends ReadonlyArray<unknown>, Filters extends ReadonlyArray<unknown>> =
  [Extract<DescriptorName<Without[number]>, RequiredNames<Selection, With, Filters>>] extends [never]
    ? unknown
    : {
      readonly __fixQuery__: `${Extract<DescriptorName<Without[number]>, RequiredNames<Selection, With, Filters>>} is both required and excluded (without): this query can never match; remove it from one side`
    }

/**
 * Creates an explicit query specification.
 *
 * Use this inside system specs instead of relying on callback parameter
 * inference. The resulting value drives both runtime execution and the derived
 * query result type.
 *
 * A query spec is purely declarative. It does not access the world by itself;
 * systems receive `QueryHandle`s derived from the spec. In practice this is
 * where you encode the exact shape of one gameplay iteration pass. Game
 * code uses `Game.Query(...)`, which checks the descriptors against the
 * bound game.
 *
 * @example
 * ```ts
 * // Define one reusable iteration contract for a movement system.
 * const Moving = Game.Query({
 *   selection: {
 *     position: Game.Query.write(Position),
 *     velocity: Game.Query.read(Velocity)
 *   },
 *   with: [Position, Velocity],
 *   without: [Frozen]
 * })
 * ```
 */
export const Query = <
  const Selection extends Record<string, SelectionAccess<any, Root>>,
  const With extends ReadonlyArray<ComponentDescriptor> = [],
  const Without extends ReadonlyArray<ComponentDescriptor> = [],
  const Filters extends ReadonlyArray<Filter<ComponentDescriptor>> = [],
  const WithRelations extends ReadonlyArray<Relation.Relation.Any> = [],
  const WithoutRelations extends ReadonlyArray<Relation.Relation.Any> = [],
  const WithRelated extends ReadonlyArray<Relation.Relation.Any> = [],
  const WithoutRelated extends ReadonlyArray<Relation.Relation.Any> = [],
  Root = unknown
>(spec: {
  readonly selection: Selection & CheckedSelection<Selection>
  readonly with?: With
  readonly without?: Without & ExclusionsPossible<Selection, With, Without, Filters>
  readonly filters?: Filters
  readonly withRelations?: WithRelations
  readonly withoutRelations?: WithoutRelations
  readonly withRelated?: WithRelated
  readonly withoutRelated?: WithoutRelated
  // Uninferred: an omitted list is `[]`, never inferred from the spec it is written in (`queries: { ... }`).
}): QuerySpec<Selection, Uninferred<With, ReadonlyArray<ComponentDescriptor>>, Uninferred<Without, ReadonlyArray<ComponentDescriptor>>, Uninferred<Filters, ReadonlyArray<Filter<ComponentDescriptor>>>, Uninferred<WithRelations, ReadonlyArray<Relation.Relation.Any>>, Uninferred<WithoutRelations, ReadonlyArray<Relation.Relation.Any>>, Uninferred<WithRelated, ReadonlyArray<Relation.Relation.Any>>, Uninferred<WithoutRelated, ReadonlyArray<Relation.Relation.Any>>, Root> => ({
  selection: spec.selection,
  with: (spec.with ?? []) as unknown as Uninferred<With, ReadonlyArray<ComponentDescriptor>>,
  without: (spec.without ?? []) as unknown as Uninferred<Without, ReadonlyArray<ComponentDescriptor>>,
  filters: (spec.filters ?? []) as unknown as Uninferred<Filters, ReadonlyArray<Filter<ComponentDescriptor>>>,
  withRelations: (spec.withRelations ?? []) as unknown as Uninferred<WithRelations, ReadonlyArray<Relation.Relation.Any>>,
  withoutRelations: (spec.withoutRelations ?? []) as unknown as Uninferred<WithoutRelations, ReadonlyArray<Relation.Relation.Any>>,
  withRelated: (spec.withRelated ?? []) as unknown as Uninferred<WithRelated, ReadonlyArray<Relation.Relation.Any>>,
  withoutRelated: (spec.withoutRelated ?? []) as unknown as Uninferred<WithoutRelated, ReadonlyArray<Relation.Relation.Any>>,
  __schemaRoot: undefined
})
