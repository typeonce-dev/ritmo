/**
 * Implementation of the public `Inspector` module. `src/Inspector.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type * as Machine from "./Machine.ts"
import type * as Query from "./Query.ts"
import type * as Relation from "./Relation.ts"
import type * as Requirement from "../../Requirement.ts"
import type { Schema } from "../../Schema.ts"
import * as System from "./System.ts"
import type { Descriptor } from "../../Descriptor.ts"

type AnyQuery = Query.Query.Any<any>

type QueryWriteAccess<Q extends AnyQuery> =
  Extract<Q["selection"][keyof Q["selection"]], { readonly mode: "write" }>

type ReadonlyQuery<Q extends AnyQuery> =
  [QueryWriteAccess<Q>] extends [never] ? Q : "an inspector only reads: select with Game.Query.read (or optional) instead of Game.Query.write"

type ReadonlyQueries<Queries extends Record<string, AnyQuery>> = {
  readonly [K in keyof Queries]: ReadonlyQuery<Queries[K]>
}

/** Access categories allowed in a read-only inspector. */
export interface InspectorAccessInput {
  readonly queries?: Record<string, AnyQuery>
  readonly resources?: Record<string, System.ResourceRead<Descriptor<"resource", string, any>>>
  readonly events?: Record<string, System.EventRead<Descriptor<"event", string, any>>>
  readonly services?: Record<string, System.ServiceRead<Descriptor<"service", string, any>>>
  readonly machines?: Record<string, Machine.MachineRead>
  readonly transitionEvents?: Record<string, Machine.TransitionEventRead>
  readonly removed?: Record<string, System.RemovedRead<Descriptor<"component", string, any>>>
  readonly despawned?: Record<string, System.DespawnedRead>
  readonly relationFailures?: Record<string, System.RelationFailureRead<Relation.Relation.Any>>
  readonly droppedRelations?: Record<string, System.DroppedRelationRead<Relation.Relation.Any>>
}

type DrainsService = "an inspector must not drain a service: declare it with Game.System.service, and drain it in one system"

type ReadonlyServices<Services extends Record<string, System.ServiceRead<Descriptor<"service", string, any>>>> = {
  readonly [K in keyof Services]: Services[K] extends System.ServiceRead<any, true> ? DrainsService : Services[K]
}

/** Rejects unknown or system-only categories, writable query selections, and drained (consumed) services. */
export type ExactInspectorAccess<Access extends InspectorAccessInput> =
  System.ExactAccess<Access> & {
    readonly [Key in Exclude<keyof Access, keyof InspectorAccessInput>]:
      `${Key & string} is not an inspector spec key: an inspector only reads and accepts queries, resources, events, services, machines, transitionEvents, removed, despawned, relationFailures, or droppedRelations`
  } & {
    readonly queries?: Access["queries"] extends Record<string, AnyQuery>
      ? ReadonlyQueries<Access["queries"]>
      : never
    readonly services?: Access["services"] extends Record<string, System.ServiceRead<Descriptor<"service", string, any>>>
      ? ReadonlyServices<Access["services"]>
      : never
  }

/** The capabilities visible to one inspector projection. */
export type InspectorContext<Spec extends System.AnySystemSpec> = Pick<
  System.SystemContext<Spec>,
  | "queries"
  | "resources"
  | "events"
  | "machines"
  | "transitionEvents"
  | "removed"
  | "despawned"
  | "relationFailures"
  | "droppedRelations"
  | "services"
>

/** A built read-only projection tied to one schema and root. */
export interface InspectorDefinition<
  Spec extends System.AnySystemSpec = System.AnySystemSpec,
  out Value = unknown,
  out Root = unknown,
  out Name extends string = string,
  out Needs extends Requirement.Requirement = Requirement.Requirement
> {
  readonly kind: "inspector"
  readonly name: Name
  readonly system: System.SystemDefinition<Spec, never, Root, Name, Needs>
  readonly requirements: ReadonlyArray<Needs>
  readonly read: (context: InspectorContext<Spec>) => Value
  readonly __schemaRoot?: Root | undefined
}

/** Type-level helpers for built inspectors. */
export namespace Inspector {
  /** Any built inspector, whatever it reads; a bound for generic code such as devtools. */
  export type Any = InspectorDefinition<any, any, any, any, any>
  /** What an inspector returns when it runs (`runtime.inspect(inspector)`). */
  export type Value<T extends Any> = T extends InspectorDefinition<any, infer Value, any, any, any> ? Value : never
  /** The requirements (machines, services) the runtime must provide to run an inspector. */
  export type Needs<T extends Any> = T extends InspectorDefinition<any, any, any, any, infer Needs> ? Needs : never
}

/**
 * Whether `T` is a column of a query batch (read, write, or an entity state
 * slot), known by the type-level mark every one carries, `__fixWrite__`.
 * Plain arrays and typed arrays do not have it. A plain record
 * (`Record<string, V>`) has every string as a key, that one included, so it
 * is ruled out first.
 */
type IsBatchColumn<T> = string extends keyof T ? false : "__fixWrite__" extends keyof T ? true : false

/** Whether `T` is a live query value: a batch column, a batch (known by its `entities` column), a match's data, or a cell. */
type IsLiveQueryValue<T> =
  T extends unknown
    ? | IsBatchColumn<T>
      | (T extends { readonly count: number; readonly entities: infer Entities } ? IsBatchColumn<Entities> : false)
      | (T extends { readonly id: any; readonly data: Record<string, { readonly get: () => any } | undefined> } ? true
        : T extends { readonly get: () => any } ? true
        : T extends { readonly transition: (index: number, move: any) => any } ? true
        : false)
    : never

type ContainsLiveQuery<T, Depth extends ReadonlyArray<0> = []> =
  0 extends 1 & T ? false
  : [T] extends [never] ? false
  : true extends IsLiveQueryValue<T> ? true
  : Depth["length"] extends 5 ? false
  : T extends string | number | boolean | bigint | symbol | null | undefined ? false
  : T extends (...args: ReadonlyArray<any>) => any ? false
  : T extends ReadonlyArray<infer Item> ? ContainsLiveQuery<Item, [...Depth, 0]>
  : T extends ReadonlyMap<infer Key, infer Val> ? ContainsLiveQuery<Key, [...Depth, 0]> | ContainsLiveQuery<Val, [...Depth, 0]>
  : T extends ReadonlySet<infer Item> ? ContainsLiveQuery<Item, [...Depth, 0]>
  : T extends object ? { readonly [K in keyof T]: K extends symbol ? false : ContainsLiveQuery<T[K], [...Depth, 0]> }[keyof T]
  : false

/** Rejects returning live query batches, matches, or cells from an inspector: they expire after the read. */
export type CheckedInspectorReturn<Value> =
  true extends ContainsLiveQuery<Value>
    ? { readonly __fixInspector__: "return plain data (such as entity ids or Query.rows(queries.x)) from Game.Inspector, never live query batches, matches, or cells" }
    : unknown

/** Low-level constructor used by the schema-bound `Game.Inspector` interface. */
export const make = <
  S extends Schema.Any,
  const Name extends string,
  const Access extends InspectorAccessInput,
  Value,
  Root = unknown
>(
  name: Name,
  spec: { readonly schema: S } & ExactInspectorAccess<Access>,
  read: (context: InspectorContext<System.SystemSpec<S, Access, Root>>) => Value & CheckedInspectorReturn<Value>
): InspectorDefinition<
  System.SystemSpec<S, Access, Root>,
  Value,
  Root,
  Name,
  System.SystemAccessNeeds<Access>
> => {
  const system = System.System(
    name,
    spec as never,
    () => undefined
  ) as unknown as System.SystemDefinition<
    System.SystemSpec<S, Access, Root>,
    never,
    Root,
    Name,
    System.SystemAccessNeeds<Access>
  >

  return {
    kind: "inspector",
    name,
    system,
    requirements: system.requirements,
    read
  }
}
