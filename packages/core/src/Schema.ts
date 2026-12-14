/**
 * Schema authoring and binding.
 *
 * This module is the bridge between raw descriptor declarations and the bound
 * `Game` API that systems, schedules, queries, commands, and runtimes use. It
 * answers "what world is allowed to exist in this game?" before any runtime
 * value is built.
 *
 * The normal authoring flow is:
 *
 * 1. declare descriptors with `Descriptor.*`
 * 2. group them into reusable `Schema.fragment(...)` values
 * 3. bind one `Game` with `Schema.bind(...)`
 * 4. build a runtime from that bound `Game`
 *
 * There is no plugin or feature object. A reusable slice of a game is a
 * fragment (its descriptors) plus plain functions `(Game, options) => System |
 * Schedule` that build its systems from the bound `Game`, like
 * `RenderSync.system(Game, ...)` and `InputCapture.system(Game, ...)`. List
 * every fragment in one `Schema.bind(...)` call.
 *
 * @module Schema
 * @docGroup core
 *
 * @groupDescription Namespaces
 * Grouped schema helper types for fragments and the bound game API.
 *
 * @groupDescription Interfaces
 * Public schema contracts used before and after binding one root game API.
 *
 * @groupDescription Type Aliases
 * Shared schema registry, merge, validation, and binding helper types.
 *
 * @groupDescription Functions
 * Public helpers for defining roots, creating fragments, and binding `Game`.
 *
 * @example
 * ```ts
 * const vector = z.object({ x: z.number(), y: z.number() })
 * const Position = Descriptor.ConstructedComponent(vector)("Game/Position")
 * const Velocity = Descriptor.ConstructedComponent(vector)("Game/Velocity")
 * const Score = Descriptor.ConstructedResource(z.int().min(0))("Game/Score")
 *
 * const Core = Schema.fragment({
 *   components: { Position, Velocity },
 *   resources: { Score }
 * })
 *
 * const Root = Schema.defineRoot("Game")
 * const Game = Schema.bind(Core, Root)
 * ```
 */
import type * as Command from "./internal/modules/Command.ts"
import type { ConstructedDescriptor, Descriptor, StateDefinitions, StateTransitions } from "./Descriptor.ts"
import type * as Entity from "./internal/modules/Entity.ts"
import type * as EntityScope from "./internal/modules/EntityScope.ts"
import { buildSchema, emptySchema, mergeSchemas } from "./internal/fragments.ts"
import { type exitApplyDeferredMessage, makeGame } from "./internal/game.ts"
import type * as Condition from "./internal/modules/Condition.ts"
import type * as Inspector from "./internal/modules/Inspector.ts"
import type * as Machine from "./internal/modules/Machine.ts"
import type * as QueryModule from "./internal/modules/Query.ts"
import type { Query } from "./internal/modules/Query.ts"
import type * as Relation from "./internal/modules/Relation.ts"
import type * as Requirement from "./Requirement.ts"
import type * as Result from "./Result.ts"
import type * as Debug from "./Debug.ts"
import type * as Runtime from "./internal/modules/Runtime.ts"
import type * as Schedule from "./internal/modules/Schedule.ts"
import type * as Snapshot from "./Snapshot.ts"
import type * as System from "./internal/modules/System.ts"

/**
 * A mapping from schema keys to nominal descriptors.
 */
export type Registry = Record<string, Descriptor.Any>

type Article<Kind extends string> = Kind extends "event" ? "an" : "a"

/**
 * Rejects descriptors of another kind in a fragment's `components`,
 * `resources`, or `events`, naming where each belongs.
 */
type RegistryOfKind<R, Expected extends string> = string extends keyof R
  // Not a record literal: an array (`components: [Position]`) fails the constraint and leaves only its index.
  ? { readonly [K in keyof R]: { readonly __fixSchema__: `${Expected}s takes a record keyed by name, not an array: ${Expected}s: { ${RegistryExample<Expected>} }` } }
  : {
  readonly [K in keyof R]: R[K] extends { readonly kind: Expected }
    ? unknown
    : R[K] extends { readonly kind: infer Actual extends string }
      ? {
        readonly __fixSchema__: Actual extends "service"
          ? `${K & string} is a service, not ${Article<Expected>} ${Expected}: provide services to Game.Runtime.make({ services }) instead of registering them`
          : `${K & string} is ${Article<Actual>} ${Actual}, not ${Article<Expected>} ${Expected}: move it to ${Actual}s: { ... }`
      }
      : unknown
}

type RegistryExample<Kind extends string> = Kind extends "component" ? "Position, Health" : Kind extends "resource" ? "Score" : "Hit"

/**
 * What `Descriptor.Hierarchy(...)` and `Descriptor.Relation(...)` return.
 * Accepted where a relation goes, so passing the pair instead of its
 * `relation` gets a message naming the fix.
 */
type RelationPair = { readonly relation: Relation.Relation.Any; readonly related: unknown }

/** Rejects a relation pair in a fragment's `relations`, naming its `relation`. */
type RelationsOfPairs<R> = {
  readonly [K in keyof R]: R[K] extends Relation.Relation.Any ? unknown
    : { readonly __fixSchema__: `${K & string} is the pair Descriptor.${R[K] extends { readonly relation: Relation.Relation.Hierarchy } ? "Hierarchy" : "Relation"}(...) returns: register its relation, ${K & string}.relation` }
}

/** The relations of a fragment once pairs are rejected. */
type OnlyRelations<R> = R extends Record<string, Relation.Relation.Any> ? R : never

/**
 * A closed schema: the components, resources, events, and relations a world
 * may contain, and the component requirements (`Schema.requires`) every
 * entity of it keeps.
 */
export interface SchemaDefinition<
  out Components extends Registry = {},
  out Resources extends Registry = {},
  out Events extends Registry = {},
  out Relations extends Record<string, Relation.Relation.Any> = {},
  out Requires extends RequirementPair = never
> {
  readonly components: Components
  readonly resources: Resources
  readonly events: Events
  readonly relations: Relations
  /** Component requirements declared with `Schema.requires(...)`. */
  readonly requires: ReadonlyArray<ComponentRequirement<Requires>>
}

/**
 * One requirement carried in a schema type, by component name:
 * `[requirer, required]`. One pair per required component, so lookups by
 * either end stay exact.
 */
export type RequirementPair = readonly [string, string]

/**
 * One `Schema.requires(...)` declaration: every entity holding `component`
 * also holds each of `required`.
 */
export interface ComponentRequirement<out Pairs extends RequirementPair = RequirementPair> {
  readonly kind: "requires"
  readonly component: Descriptor<"component", string, any>
  readonly required: ReadonlyArray<Descriptor<"component", string, any>>
  readonly __pairs?: (_: never) => Pairs
}

type AnyComponentDescriptor = Descriptor<"component", string, any>

/** One `[from, to]` pair per required name. */
type RequirementPairs<From extends string, To extends string> = To extends string ? readonly [From, To] : never

type PairsOf<R> = R extends ComponentRequirement<infer Pairs> ? Pairs : never

/**
 * Declares that every entity holding `component` also holds each of
 * `required`. List it in a fragment's `requires`.
 *
 * The compiler then rejects every command that would break it:
 * `commands.spawn` / `spawnIn` of a draft missing a required entry,
 * `commands.insert` of `component` on an entity not proven to hold the
 * rest, and `commands.remove` of a required component while a requirer may
 * stay. `Game.System.spawns(component)` also allows spawning what it
 * requires. Nothing is filled in with a default: `commands.spawn` rejects a
 * draft missing any required value.
 *
 * Types cannot see everything (another command applied first in the same
 * `applyDeferred()`, erased specs), so the runtime checks again: a command
 * that would break a requirement is skipped and traced (the
 * `requirement-violated` lint), and `restore` rejects a save whose entity
 * misses a required component.
 *
 * Requirements chain (`A` requires `B`, `B` requires `C`) and may name
 * components of other fragments of the same `Schema.bind`.
 *
 * A saved component cannot require a transient one (`Schema.bind` rejects
 * it): a restore would bring the requirer back without it. A transient
 * requirer may require a transient component.
 *
 * @example
 * ```ts
 * const Gameplay = Schema.fragment({
 *   components: { Player, Position, Velocity },
 *   requires: [Schema.requires(Player, Position, Velocity)]
 * })
 * ```
 */
export const requires = <
  D extends AnyComponentDescriptor,
  const Required extends readonly [AnyComponentDescriptor, ...Array<AnyComponentDescriptor>]
>(
  component: D,
  ...required: Required
): ComponentRequirement<RequirementPairs<D["name"], Required[number]["name"]>> => ({ kind: "requires", component, required })

const schemaRootTypeId = "~ritmo/SchemaRoot" as const

/** A named schema root made by `defineRoot`, passed last to `bind` to brand the game. */
export type RootToken<Name extends string = string> = {
  readonly kind: "SchemaRoot"
  readonly name: Name
  readonly [schemaRootTypeId]: {
    readonly _Name: (_: never) => Name
  }
}

const isRootToken = (value: unknown): value is RootToken =>
  typeof value === "object"
  && value !== null
  && "kind" in value
  && value.kind === "SchemaRoot"

/** The schema `bind` builds from two fragments: their components, resources, events, relations, and requirements together. */
export type MergeSchemaDefinitions<
  A extends Schema.Any,
  B extends Schema.Any
> = SchemaDefinition<
  Schema.Components<A> & Schema.Components<B>,
  Schema.Resources<A> & Schema.Resources<B>,
  Schema.Events<A> & Schema.Events<B>,
  Schema.Relations<A> & Schema.Relations<B>,
  Schema.Requires<A> | Schema.Requires<B>
>

/**
 * Type-level fold for fragment composition.
 */
export type BuildFragments<Fragments extends readonly [Schema.Any, ...Array<Schema.Any>]> =
  Fragments extends readonly [infer Head extends Schema.Any, ...infer Tail extends Array<Schema.Any>]
    ? Tail extends readonly [Schema.Any, ...Array<Schema.Any>]
      ? MergeSchemaDefinitions<Head, BuildFragments<Tail>>
      : Head
    : never

type SchemaKind = "components" | "resources" | "events" | "relations"

type EntryName<Entry> = Entry extends { readonly name: infer Name extends string }
  ? string extends Name ? never : Name
  : never

/**
 * Registry keys known at compile time. Erased registries (`Record<string, ...>`)
 * cannot be checked statically; the runtime merge guard covers them.
 */
type LiteralKeys<R> = {
  readonly [K in keyof R]-?: string extends K ? never : K
}[keyof R]

/**
 * Descriptor names declared more than once inside one registry.
 */
type DuplicateNamesIn<R> = {
  readonly [K in LiteralKeys<R>]: [EntryName<R[K]>] extends [EntryName<R[Exclude<LiteralKeys<R>, K>]>]
    ? EntryName<R[K]>
    : never
}[LiteralKeys<R>]

/**
 * Every identity one schema claims: its registry keys and its descriptor names.
 *
 * Descriptor identity is `(kind, name)`. Types are structural over the same
 * pair, so `ValidateFragments` rejects two descriptors of one kind with
 * the same name: at runtime they would share storage while the compiler
 * treats them as different values.
 */
type SchemaIdentities<S extends Schema.Any> = {
  readonly [Kind in SchemaKind]:
    | `${Kind} key "${LiteralKeys<S[Kind]> & string}"`
    | `${Kind} name "${EntryName<S[Kind][LiteralKeys<S[Kind]>]>}"`
}[SchemaKind]

type SchemaDuplicateNames<S extends Schema.Any> = {
  readonly [Kind in SchemaKind]: `${Kind} name "${DuplicateNamesIn<S[Kind]>}"`
}[SchemaKind]

type FragmentConflicts<
  Fragments extends ReadonlyArray<Schema.Any>,
  Seen = never
> = Fragments extends readonly [infer Head extends Schema.Any, ...infer Tail extends ReadonlyArray<Schema.Any>]
  ? SchemaDuplicateNames<Head> | Extract<SchemaIdentities<Head>, Seen> | FragmentConflicts<Tail, Seen | SchemaIdentities<Head>>
  : never

/**
 * Rejects schema fragments whose registry keys or descriptor names collide.
 *
 * Resolves to `unknown` when the fragments compose cleanly, otherwise to an
 * object type naming every conflicting key or descriptor name.
 */
export type ValidateFragments<Fragments extends ReadonlyArray<Schema.Any>> =
  [FragmentConflicts<Fragments>] extends [never]
    ? unknown
    : {
        readonly __schemaConflicts__: FragmentConflicts<Fragments>
      }

type UnregisteredRequirements<S extends Schema.Any> =
  Exclude<Schema.Requires<S>[0] | Schema.Requires<S>[1], Schema.ComponentDescriptor<S>["name"]>

type TransientComponentName<S extends Schema.Any> = Extract<Schema.ComponentDescriptor<S>, { readonly transient: true }>["name"]

/** One message per saved requirer that requires a transient component. */
type TransientRequirements<S extends Schema.Any, Pairs = Schema.Requires<S>> =
  Pairs extends readonly [infer From extends string, infer To extends string]
    ? To extends TransientComponentName<S>
      ? From extends TransientComponentName<S> ? never
      : `${From} requires ${To}, which is transient and not saved: make ${From} transient too, or declare ${To} with ConstructedComponent(schema)`
    : never
    : never

/**
 * Rejects requirements naming a component the bound schema does not
 * register. Checked at `bind`, so a fragment may require a component another
 * fragment registers. Also rejects a saved component requiring a transient
 * one (a restore would bring the requirer back without it). Erased schemas
 * (`Schema.Any`) are checked by `bind` at runtime instead.
 */
export type ValidateRequires<S extends Schema.Any> =
  string extends Schema.Requires<S>[1]
    ? unknown
    : [UnregisteredRequirements<S>] extends [never]
    ? [TransientRequirements<S>] extends [never]
      ? unknown
      : {
          readonly __schemaRequires__: TransientRequirements<S>
        }
    : {
        readonly __schemaRequires__: `${UnregisteredRequirements<S>} is named in Schema.requires(...) but no fragment registers it: add it to a fragment's components`
      }

/**
 * Creates the root of one game, passed last to `bind`
 * (`Schema.bind(Core, Root)`). Every system, schedule, query, entity id,
 * handle, and runtime of the game carries it, so values of games with
 * different roots do not mix.
 *
 * A root exists before the game, so descriptors can name it: a stored entity
 * handle is `Entity.Handle<typeof Root>`, without widening to `Schema.Any`.
 *
 * Declare one root per game, under a name no other game in the program uses.
 * The name is the root's identity: two `defineRoot("Game")` calls, in one
 * module or in two, make the same type, and games bound under them mix as if
 * they were one game. Share the one `Root` constant instead of declaring it
 * again.
 *
 * @example
 * ```ts
 * const Root = Schema.defineRoot("Game")
 *
 * const Target = Descriptor.TransientComponent<{
 *   handle: Entity.Handle<typeof Root>
 * }>()("Game/Target")
 * ```
 */
export const defineRoot = <const Name extends string>(name: Name): RootToken<Name> => ({
  kind: "SchemaRoot",
  name,
  [schemaRootTypeId]: {
    _Name: (_: never) => undefined as unknown as Name
  }
})

/**
 * Creates a schema fragment.
 *
 * Fragments are the composition unit for game modules: each says "this
 * subsystem contributes these components/resources/events/relations" and
 * nothing more. Binding and runtime assembly happen later.
 *
 * @example
 * ```ts
 * const Combat = Schema.fragment({
 *   components: { Health, Enemy },
 *   events: { Hit, Damage },
 *   requires: [Schema.requires(Enemy, Health)]
 * })
 * ```
 */
export const fragment = <
  const Components extends Registry = {},
  const Resources extends Registry = {},
  const Events extends Registry = {},
  const Relations extends Record<string, Relation.Relation.Any | RelationPair> = {},
  const Requires extends ReadonlyArray<ComponentRequirement> = readonly []
>(definition: {
  readonly components?: Components & RegistryOfKind<Components, "component">
  readonly resources?: Resources & RegistryOfKind<Resources, "resource">
  readonly events?: Events & RegistryOfKind<Events, "event">
  readonly relations?: Relations & RelationsOfPairs<Relations>
  readonly requires?: Requires
} & ValidateFragments<[SchemaDefinition<Components, Resources, Events, OnlyRelations<Relations>>]>): SchemaDefinition<Components, Resources, Events, OnlyRelations<Relations>, PairsOf<Requires[number]>> =>
  mergeSchemas(emptySchema(), {
    components: definition.components ?? {},
    resources: definition.resources ?? {},
    events: definition.events ?? {},
    // A pair in `relations` does not compile (`RelationsOfPairs`), so every value is a relation.
    relations: (definition.relations ?? {}) as Record<string, Relation.Relation.Any>,
    requires: definition.requires ?? []
  }) as SchemaDefinition<Components, Resources, Events, OnlyRelations<Relations>, PairsOf<Requires[number]>>

/**
 * What `bind` takes last: the game's root, made by `defineRoot`. A call
 * without one fails with this message, which names the fix.
 */
type RootArgument<Root> = [Root] extends [RootToken] ? unknown : MissingRoot

/** Names the fix when `bind` is called without a root. No value has this type. */
type MissingRoot = {
  readonly "Schema.bind takes the game's root last: const Root = Schema.defineRoot('Game'), then Schema.bind(...fragments, Root)": true
}

/**
 * Composes one or more fragments under the game's root and returns one bound
 * `Game` surface. The root (`Schema.defineRoot("Game")`) is passed last.
 *
 * Everything created from the returned object carries the root's brand, so
 * systems, schedules, queries, entity ids, handles, and runtimes of games
 * with different roots cannot be connected. A root exists before the game,
 * so descriptors can name it (stored handles: `Entity.Handle<typeof Root>`).
 *
 * @example
 * ```ts
 * const Core = Schema.fragment({ components: { Position, Velocity } })
 * const Combat = Schema.fragment({ components: { Health, Enemy }, events: { Hit } })
 * // ---cut---
 * const Root = Schema.defineRoot("Game")
 * const Game = Schema.bind(Core, Combat, Root)
 * ```
 *
 * Name the schema's type with an interface before binding the game, so type
 * errors print `GameSchema` instead of every component, resource, and event
 * of the game, and helpers type it as
 * `GameSchema`. Bind the fragments once to merge them, or name a single
 * `Schema.fragment(...)` the same way.
 *
 * @example
 * ```ts
 * const Core = Schema.fragment({ components: { Position, Velocity } })
 * const Combat = Schema.fragment({ components: { Health, Enemy }, events: { Hit } })
 * const Root = Schema.defineRoot("Game")
 * // ---cut---
 * const schema = Schema.bind(Core, Combat, Root).schema
 * type SchemaOf = typeof schema
 * export interface GameSchema extends SchemaOf {}
 * const named: GameSchema = schema
 * export const Game = Schema.bind(named, Root)
 * ```
 */
export function bind<
  S extends Schema.Any,
  const Root
>(schema: S & ValidateFragments<[S]> & ValidateRequires<S>, root: Root & RootArgument<Root>): Schema.Game<S, Root>
/**
 * Composes two or more fragments into one bound game under its root
 * (`Schema.bind(Core, Combat, Root)`); conflicting keys or descriptor names
 * across fragments do not compile.
 */
export function bind<
  const Fragments extends readonly [Schema.Any, ...Array<Schema.Any>],
  const Root
>(...args: [...Fragments, Root & RootArgument<Root>] & ValidateFragments<Fragments> & ValidateRequires<BuildFragments<Fragments>>): Schema.Game<BuildFragments<Fragments>, Root>
/** A call without a root: it fails, and its message names the fix. */
export function bind(schema: MissingRoot): never
export function bind(...args: ReadonlyArray<unknown>) {
  const root = args[args.length - 1]
  if (!isRootToken(root)) {
    throw new Error("Schema.bind takes the game's root last: const Root = Schema.defineRoot('Game'), then Schema.bind(...fragments, Root)")
  }
  return makeGame(buildSchema(args.slice(0, -1) as Array<Schema.Any>), root)
}

type RuntimeServicesOf<Provided extends Runtime.RuntimeServices<Record<string, unknown>>> =
  Provided extends { readonly "~ritmo/RuntimeServices": { readonly _Services: (_: never) => infer Services extends Record<string, unknown> } }
    ? Services
    : never

type RuntimeMachinesOf<Provided extends Runtime.RuntimeMachines<any>> =
  [Provided] extends [Runtime.RuntimeMachines<infer Machines>] ? Machines : {}

type ComponentDescriptor<S extends Schema.Any> = Schema.ComponentDescriptor<S>
type ResourceDescriptor<S extends Schema.Any> = Schema.ResourceDescriptor<S>
type EventDescriptor<S extends Schema.Any> = Schema.EventDescriptor<S>
type RelationDescriptor<S extends Schema.Any> = Schema.RelationDescriptor<S>

type QuerySelectionAccess<S extends Schema.Any, Root> =
  | QueryModule.Access<ComponentDescriptor<S>>
  | Relation.SelectionAccess<Root>

interface BoundSystemAccess<S extends Schema.Any, Root> extends System.SystemAccessInput {
  readonly queries?: Record<string, Query.Any<Root>>
  readonly resources?: Record<string, System.ResourceRead<ResourceDescriptor<S>> | System.ResourceChanged<ResourceDescriptor<S>> | System.ResourceWrite<ResourceDescriptor<S>>>
  readonly events?: Record<string, System.EventRead<EventDescriptor<S>> | System.EventWrite<EventDescriptor<S>>>
  readonly machines?: Record<string, Machine.MachineRead<Schema.BoundStateMachine<Root>> | Machine.MachineUpdate<Schema.BoundStateMachine<Root>>>
  readonly nextMachines?: Record<string, Machine.NextMachineWrite<Schema.BoundStateMachine<Root>>>
  readonly transitionEvents?: Record<string, Machine.TransitionEventRead<Schema.BoundStateMachine<Root>>>
  readonly removed?: Record<string, System.RemovedRead<ComponentDescriptor<S>>>
  readonly relationFailures?: Record<string, System.RelationFailureRead<RelationDescriptor<S>>>
  readonly droppedRelations?: Record<string, System.DroppedRelationRead<RelationDescriptor<S>>>
  readonly when?: ReadonlyArray<Machine.Condition<Root>>
  readonly pauseWhile?: ReadonlyArray<Machine.Condition<Root>>
  readonly transitions?: Record<string, Machine.TransitionRead<Schema.BoundStateMachine<Root>>>
  readonly local?: () => unknown
  readonly commands?: Command.CommandAccess<ComponentDescriptor<S>, ComponentDescriptor<S>, ComponentDescriptor<S>, ComponentDescriptor<S>, EntityScope.EntityScope<string, Root>, RelationDescriptor<S>>
}

export interface BoundCheckAccess<S extends Schema.Any, Root> extends Condition.CheckAccessInput {
  readonly queries?: Record<string, Query.Any<Root>>
  readonly resources?: Record<string, System.ResourceRead<ResourceDescriptor<S>> | System.ResourceChanged<ResourceDescriptor<S>> | System.ResourceWrite<ResourceDescriptor<S>>>
  readonly machines?: Record<string, Machine.MachineRead<Schema.BoundStateMachine<Root>>>
}

interface BoundInspectorAccess<S extends Schema.Any, Root> extends Inspector.InspectorAccessInput {
  readonly queries?: Record<string, Query.Any<Root>>
  readonly resources?: Record<string, System.ResourceRead<ResourceDescriptor<S>>>
  readonly events?: Record<string, System.EventRead<EventDescriptor<S>>>
  readonly machines?: Record<string, Machine.MachineRead<Schema.BoundStateMachine<Root>>>
  readonly transitionEvents?: Record<string, Machine.TransitionEventRead<Schema.BoundStateMachine<Root>>>
  readonly removed?: Record<string, System.RemovedRead<ComponentDescriptor<S>>>
  readonly relationFailures?: Record<string, System.RelationFailureRead<RelationDescriptor<S>>>
  readonly droppedRelations?: Record<string, System.DroppedRelationRead<RelationDescriptor<S>>>
}

type BoundScheduleEntry<S extends Schema.Any, Root> =
  | Schema.BoundSystem<S, Root, any, any>
  | Schedule.ApplyDeferredStep
  | Schedule.ApplyStateTransitionsStep<any, Root>
  | Schedule.ScheduleDefinition<S, any, Root, any, any>

export type BoundTransitionEntry<S extends Schema.Any, Root> =
  Exclude<BoundScheduleEntry<S, Root>, Schedule.ApplyStateTransitionsStep<any, Root>>

/**
 * Rejects `applyDeferred()` in an exit phase (`onExit`, `onTransition`),
 * including inside nested schedules: the phase rolls back as one when a system
 * in it fails, which applied commands could not.
 */
export type NoApplyDeferredInExit<Entries extends ReadonlyArray<unknown>> =
  [Extract<Schedule.EntriesIn<Entries[number]>, Schedule.ApplyDeferredStep>] extends [never]
    ? unknown
    : { readonly __fixTransition__: typeof exitApplyDeferredMessage }

/**
 * Rejects `applyStateTransitions()` inside transition schedules (`onEnter`,
 * `onExit`, `onTransition`), including inside nested schedules.
 */
export type NoApplyStateTransitionsInTransition<Entries extends ReadonlyArray<unknown>> =
  [Extract<Schedule.EntriesIn<Entries[number]>, Schedule.ApplyStateTransitionsStep<any, any>>] extends [never]
    ? unknown
    : { readonly __fixTransition__: "transition schedules cannot contain applyStateTransitions() (including inside a nested schedule)" }

export type BoundTransitionScheduleResult<
  S extends Schema.Any,
  Root,
  M extends Schema.BoundStateMachine<Root>,
  Entries extends ReadonlyArray<BoundTransitionEntry<S, Root>>
> = Machine.TransitionScheduleDefinition<
  S,
  M,
  // The machine itself: a transition schedule on a machine the runtime does not provide could never run.
  Schedule.CompositionExactRequirements<Entries> | M,
  Root,
  Schedule.CompositionFailure<Entries>,
  Schedule.CompositionOrder<Entries>
>

export type BoundTransitionBundleInput<S extends Schema.Any, Root> =
  | Schema.BoundTransitionSchedule<S, Root, any, any, any>
  | Schema.BoundTransitionBundle<S, Root, any, any, any>

export type BoundTransitionBundleResult<
  S extends Schema.Any,
  Root,
  Entries extends ReadonlyArray<BoundTransitionBundleInput<Schema.Any, any>>
> = Schedule.TransitionBundleDefinition<
  S,
  ReadonlyArray<Schedule.FlattenTransitionEntries<Entries>[number]>,
  Schedule.TransitionBundleRequirements<Schedule.FlattenTransitionEntries<Entries>>,
  Root,
  Schedule.TransitionBundleRequirements<Schedule.FlattenTransitionEntries<Entries>>,
  Schedule.TransitionBundleFailure<Schedule.FlattenTransitionEntries<Entries>>,
  Schedule.CompositionOrder<Entries>
>

/**
 * Type-level helpers for schema-driven programming.
 */
export namespace Schema {
  /**
   * Any complete schema definition.
   */
  export type Any = SchemaDefinition<Registry, Registry, Registry, Record<string, Relation.Relation.Any>, RequirementPair>

  /** The component descriptors a schema registers, keyed as in `Schema.fragment({ components })`. */
  export type Components<T extends Any> = T["components"]
  /** The resource descriptors a schema registers, keyed as in `Schema.fragment({ resources })`. */
  export type Resources<T extends Any> = T["resources"]
  /** The event descriptors a schema registers, keyed as in `Schema.fragment({ events })`. */
  export type Events<T extends Any> = T["events"]
  /** The relations a schema registers, keyed as in `Schema.fragment({ relations })`. */
  export type Relations<T extends Any> = T["relations"]
  /** The component requirements of a schema, as `[requirer, required]` name pairs (`Schema.requires`). */
  export type Requires<T extends Any> = T extends SchemaDefinition<any, any, any, any, infer Pairs> ? Pairs : never

  /** The value of the component registered under key `K`. */
  export type ComponentValue<T extends Any, K extends keyof Components<T>> = Descriptor.Value<Components<T>[K]>
  /** The value of the resource registered under key `K`. */
  export type ResourceValue<T extends Any, K extends keyof Resources<T>> = Descriptor.Value<Resources<T>[K]>
  /** The payload of the event registered under key `K`. */
  export type EventValue<T extends Any, K extends keyof Events<T>> = Descriptor.Value<Events<T>[K]>

  /** Union of the component descriptors registered in a schema. */
  export type ComponentDescriptor<S extends Any> = Extract<Components<S>[keyof Components<S>], Descriptor<"component", string, any>>
  /** Union of the resource descriptors registered in a schema. */
  export type ResourceDescriptor<S extends Any> = Extract<Resources<S>[keyof Resources<S>], Descriptor<"resource", string, any>>
  /** Union of the event descriptors registered in a schema. */
  export type EventDescriptor<S extends Any> = Extract<Events<S>[keyof Events<S>], Descriptor<"event", string, any>>
  /** Union of the relations registered in a schema. */
  export type RelationDescriptor<S extends Any> = Extract<Relations<S>[keyof Relations<S>], Relation.Relation.Any>

  /**
   * A schema-bound system definition branded to one bound schema root.
   */
  export type BoundSystem<
    S extends Any,
    Root,
    Spec extends System.AnySystemSpec = System.AnySystemSpec,
    E = never,
    Name extends string = string,
    Needs extends Requirement.Requirement = Requirement.Requirement
  > = System.SystemDefinition<Spec & { readonly schema: S }, E, Root, Name, Needs>

  /** A schema-bound read-only world projection. */
  export type BoundInspector<
    S extends Any,
    Root,
    Spec extends System.AnySystemSpec = System.AnySystemSpec,
    Value = unknown,
    Name extends string = string,
    Needs extends Requirement.Requirement = Requirement.Requirement
  > = Inspector.InspectorDefinition<Spec & { readonly schema: S }, Value, Root, Name, Needs>

  /**
   * A schema-bound schedule definition branded to one bound schema root.
   */
  export type BoundSchedule<
    S extends Any,
    Root,
    Needs extends Requirement.Requirement = Requirement.Requirement,
    Failure extends System.SystemFailure = never
  > = Schedule.ScheduleDefinition<S, Needs, Root, Needs, Failure, Schedule.ScheduleOrder>

  /**
   * A schema-bound finite-state machine.
   */
  export type BoundStateMachine<
    Root,
    Name extends string = string,
    States extends StateDefinitions = StateDefinitions,
    Parent = unknown,
    Transitions = StateTransitions<States>
  > = Machine.StateMachineDefinition<Name, States, Root, Parent, Transitions>

  /**
   * A schema-bound transition schedule (`Game.Schedule.onEnter` / `onExit` /
   * `onTransition`), run by `applyStateTransitions(...)`.
   */
  export type BoundTransitionSchedule<
    S extends Any,
    Root,
    M extends BoundStateMachine<Root> = BoundStateMachine<Root>,
    Needs extends Requirement.Requirement = Requirement.Requirement,
    Failure extends System.SystemFailure = never,
    Order extends Schedule.AnyScheduleOrder = Schedule.AnyScheduleOrder
  > = Machine.TransitionScheduleDefinition<S, M, Needs, Root, Failure, Order>

  /** A schema-bound bundle of transition schedules (`Game.Schedule.transitions(...)`). */
  export type BoundTransitionBundle<
    S extends Any,
    Root,
    Entries extends ReadonlyArray<BoundTransitionSchedule<S, Root, any, any, any>> = ReadonlyArray<BoundTransitionSchedule<S, Root, any, any, any>>,
    Needs extends Requirement.Requirement = Requirement.Requirement,
    Failure extends System.SystemFailure = never,
    Order extends Schedule.AnyScheduleOrder = Schedule.AnyScheduleOrder
  > = Schedule.TransitionBundleDefinition<S, Entries, Needs, Root, Needs, Failure, Order>

  /**
   * A schema-bound runtime branded to one bound schema root.
   */
  export type BoundRuntime<
    S extends Any,
    Root,
    Services extends Record<string, unknown>,
    Resources extends object = {},
    Machines extends Record<string, unknown> = {}
  > = Runtime.Runtime<S, Services, Resources, Root, Machines>

  /**
   * One fully bound public authoring surface.
   */
  export interface Game<in out S extends Any, in out Root> {
    readonly schema: S
    /** Declares a reusable, requirement-checked read-only world projection. */
    readonly Inspector: <
      const Name extends string,
      const Access extends BoundInspectorAccess<S, Root>,
      Value
    >(
      name: Name,
      spec: Inspector.ExactInspectorAccess<Access>,
      read: (context: Inspector.InspectorContext<System.SystemSpec<S, Access, Root>>) => Value & Inspector.CheckedInspectorReturn<Value>
    ) => BoundInspector<S, Root, System.SystemSpec<S, Access, Root>, Value, Name, System.SystemAccessNeeds<Access>>
    readonly Entity: {
      /**
       * Converts an entity id or an entity from a query into a durable handle, optionally
       * with an intent component that later resolution must prove.
       */
      handle: <const Target, const D extends ComponentDescriptor<S> | undefined = undefined>(
        target: Entity.HandleTargetArg<Root, Target>,
        intent?: D
      ) => Entity.Handle<Root, D>
      /**
       * The entity id a handle names, to compare with ids (`Game.Entity.id(a)
       * === entity`) instead of storing the id beside the handle. Like the
       * handle, it proves nothing about liveness. To resolve a handle, pass
       * the handle itself to `queries.x.get(handle)`, which also checks its
       * intent component. Two handles of the same entity are `===`.
       */
      id: <const Target>(handle: Entity.HandleArg<Root, ComponentDescriptor<S>, Target>) => Entity.EntityId<Root>
    }
    readonly Query: {
      /**
       * Builds a query for a system's `queries`: named `selection` slots
       * (`read`, `write`, `optional`, relation reads), `with` / `without`
       * components, change `filters`, and relation filters.
       */
      <
        const Selection extends Record<string, QuerySelectionAccess<S, Root>>,
        const With extends ReadonlyArray<ComponentDescriptor<S>> = [],
        const Without extends ReadonlyArray<ComponentDescriptor<S>> = [],
        const Filters extends ReadonlyArray<QueryModule.Filter<ComponentDescriptor<S>>> = [],
        const WithRelations extends ReadonlyArray<RelationDescriptor<S>> = [],
        const WithoutRelations extends ReadonlyArray<RelationDescriptor<S>> = [],
        const WithRelated extends ReadonlyArray<RelationDescriptor<S>> = [],
        const WithoutRelated extends ReadonlyArray<RelationDescriptor<S>> = []
      >(spec: {
        readonly selection: Selection & QueryModule.CheckedSelection<Selection>
        readonly with?: With
        readonly without?: Without & QueryModule.ExclusionsPossible<Selection, With, Without, Filters>
        readonly filters?: Filters
        readonly withRelations?: WithRelations
        readonly withoutRelations?: WithoutRelations
        readonly withRelated?: WithRelated
        readonly withoutRelated?: WithoutRelated
        // Uninferred: an omitted list is `[]`, never inferred from the spec it is written in (`queries: { ... }`).
      }): QueryModule.QuerySpec<Selection, QueryModule.Uninferred<With, ReadonlyArray<ComponentDescriptor<S>>>, QueryModule.Uninferred<Without, ReadonlyArray<ComponentDescriptor<S>>>, QueryModule.Uninferred<Filters, ReadonlyArray<QueryModule.Filter<ComponentDescriptor<S>>>>, QueryModule.Uninferred<WithRelations, ReadonlyArray<Relation.Relation.Any>>, QueryModule.Uninferred<WithoutRelations, ReadonlyArray<Relation.Relation.Any>>, QueryModule.Uninferred<WithRelated, ReadonlyArray<Relation.Relation.Any>>, QueryModule.Uninferred<WithoutRelated, ReadonlyArray<Relation.Relation.Any>>, Root>
      /** A required read-only slot: matched entities have the component. */
      read: <D extends ComponentDescriptor<S>>(descriptor: D) => QueryModule.ReadAccess<D>
      /** A required writable slot; immutable components cannot be written (replace them with `commands.insert`). */
      write: <D extends ComponentDescriptor<S>>(descriptor: D & QueryModule.Writable<D>) => QueryModule.WriteAccess<D>
      /** A read-only slot that does not constrain matching: it reads `undefined` when the entity lacks the component. To match only holders, use `with: [X]`. */
      optional: <D extends ComponentDescriptor<S>>(descriptor: D) => QueryModule.OptionalReadAccess<D>
      /** A `filters` entry: entities whose component was added since this system's previous run. */
      added: <D extends ComponentDescriptor<S>>(descriptor: D) => QueryModule.AddedFilter<D>
      /** A `filters` entry: entities whose component was added, or changed to a different value, since this system's previous run. */
      changed: <D extends ComponentDescriptor<S>>(descriptor: D) => QueryModule.ChangedFilter<D>
      /** A `filters` entry passing when at least one of its `added` / `changed` filters does (filters listed side by side must all pass). */
      anyOf: <
        const Filters extends readonly [
          QueryModule.LifecycleFilter<ComponentDescriptor<S>>,
          QueryModule.LifecycleFilter<ComponentDescriptor<S>>,
          ...ReadonlyArray<QueryModule.LifecycleFilter<ComponentDescriptor<S>>>
        ]
      >(...filters: Filters) => QueryModule.AnyOfFilter<Filters[number]["descriptor"]>
      /** The entity's target in the relation; matches only entities that have one. See `Relation.read`. */
      readRelation: <R extends RelationDescriptor<S>>(descriptor: R) => Relation.RelationReadAccess<R, Root>
      /** Like `readRelation`, but entities without a target still match: their slot is `undefined`. */
      optionalRelation: <R extends RelationDescriptor<S>>(descriptor: R) => Relation.OptionalRelationReadAccess<R, Root>
      /** The ids of the entities related to this one (`ChildOf` gives the children); matches only entities with at least one. */
      readRelated: <R extends RelationDescriptor<S>>(descriptor: R) => Relation.RelatedReadAccess<R, Root>
      /** Like `readRelated`, but entities with none still match: their slot is `undefined`. */
      optionalRelated: <R extends RelationDescriptor<S>>(descriptor: R) => Relation.OptionalRelatedReadAccess<R, Root>
    }
    readonly Command: {
      /**
       * Starts an entity draft from `[Descriptor, value]` entries, each
       * checked against its own component, and `entryRaw` results.
       */
      spawn: <const Entries extends ReadonlyArray<Command.SpawnEntry<S> | Command.UncheckedEntry> = readonly []>(
        ...entries: Command.ExactEntries<S, Entries>
      ) => Command.DraftFor<Entries, {}, Root>
      /**
       * Adds entries to a draft (a value not yet spawned). Use
       * `commands.insert` for an entity that already exists.
       */
      extend: <P extends Entity.ComponentProof, const Entries extends ReadonlyArray<Command.SpawnEntry<S> | Command.UncheckedEntry>, Relates = never>(
        draft: Entity.EntityDraft<P, Root, Relates>,
        ...entries: Command.ExactEntries<S, Entries>
      ) => Command.DraftFor<Entries, P, Root, Relates>
      /** Decodes raw input through a constructed descriptor's schema; check the result before spawning. See `Command.entryRaw`. */
      entryRaw: <D extends Extract<ComponentDescriptor<S>, ConstructedDescriptor<"component", string, any, any, any>>>(
        descriptor: D,
        raw: Descriptor.Raw<D>
      ) => Result.Result<Command.Entry<D>, Descriptor.ConstructionError<D>>
      /**
       * Stages a relation on a draft, created with the spawn. Spawning the
       * draft needs the relation in `Game.System.relates(...)`, like
       * `commands.relate`.
       */
      relate: <P extends Entity.ComponentProof, R extends RelationDescriptor<S>, const Target, Relates = never>(
        draft: Entity.EntityDraft<P, Root, Relates>,
        relation: R,
        target: Entity.IdArg<Root, Target>
      ) => Entity.EntityDraft<P, Root, Relates | R>
    }
    readonly System: {
      /**
       * Defines a system: `spec` declares everything it may touch, and `run`
       * receives exactly that. Return `Result.failure(error)` for an expected
       * failure (its writes roll back); see the `System` module.
       */
      <
        const Name extends string,
        const Access extends BoundSystemAccess<S, Root>,
        R extends Result.Result<unknown, unknown> | void | { readonly __fixSystem__: System.SystemReturnFix; readonly __never__: never } = void
      >(
        name: Name,
        spec: System.ExactAccess<Access>,
        run: System.SystemBody<System.SystemSpec<S, Access, Root>, R>
      ): BoundSystem<S, Root, System.SystemSpec<S, Access, Root>, System.DeclaredFailure<Access, R>, Name, System.SystemAccessNeeds<Access>>
      /** A read-only resource slot (`resources`). Use `changedResource` to skip work when it did not change. */
      readResource: <D extends ResourceDescriptor<S>>(descriptor: D) => System.ResourceRead<D>
      /** A writable resource slot (`resources`); writes roll back when the system fails. */
      writeResource: <D extends ResourceDescriptor<S>>(descriptor: D) => System.ResourceWrite<D>
      /** A read-only resource slot that also reports `changed()` since this system's previous run (`resources`). */
      changedResource: <D extends ResourceDescriptor<S>>(descriptor: D) => System.ResourceChanged<D>
      /** An event stream slot (`events`): each run sees the events published since its previous run, once. */
      readEvent: <D extends EventDescriptor<S>>(descriptor: D) => System.EventRead<D>
      /** An event emit slot (`events`): published when the run succeeds, dropped when it fails. */
      writeEvent: <D extends EventDescriptor<S>>(descriptor: D) => System.EventWrite<D>
      /**
       * Requires every writer of this event or resource to run earlier in the
       * same `runtime.tick(...)` call; checked at compile time by `tick`.
       * Accepts `readEvent(...)`, `readResource(...)`, or a query.
       */
      thisTick: <Read extends System.EventRead<EventDescriptor<S>> | System.ResourceRead<ResourceDescriptor<S>> | System.ResourceChanged<ResourceDescriptor<S>> | Query.Any<Root>>(
        read: Read
      ) => Read & System.ThisTick
      service: typeof System.service
      consumeService: typeof System.consumeService
      /** The committed value of a machine (`machines`); queued values stay hidden until `applyStateTransitions(...)`. */
      machine: <M extends BoundStateMachine<Root>>(machine: M) => Machine.MachineRead<M>
      /**
       * Reads a machine and changes the fields of its current state at once
       * (`machines`, `machines.x.update(...)`): the state name changes only at
       * the commit; the current state's fields change immediately. Use
       * `nextState` to move to another state.
       */
      updateMachine: <M extends BoundStateMachine<Root>>(machine: M) => Machine.MachineUpdate<M>
      /** Queues a machine's next value (`nextMachines`), committed at the next `applyStateTransitions(...)`. */
      nextState: <M extends BoundStateMachine<Root>>(machine: M) => Machine.NextMachineWrite<M>
      /**
       * The `{ from, to }` of the transition being applied (`transitions`),
       * for systems in that machine's `onEnter` / `onExit` / `onTransition`
       * schedules. Use `Machine.readTransitionEvent` anywhere else.
       */
      readTransition: <M extends BoundStateMachine<Root>>(machine: M) => Machine.TransitionRead<M>
      /** The failed `relate` / `reorderChildren` commands of a relation since this system's previous run (`relationFailures`). */
      readRelationFailures: <R extends RelationDescriptor<S>>(relation: R) => System.RelationFailureRead<R>
      /**
       * The edges of a relation dropped because their target despawned, since
       * this system's previous run (`droppedRelations`): react when a stored
       * target is gone. Use `readRelationFailures` for a failed `relate`.
       */
      readDroppedRelations: <R extends RelationDescriptor<S>>(relation: R) => System.DroppedRelationRead<R>
    }
    readonly Schedule: {
      /**
       * Builds one schedule from systems, marker steps, and nested schedules.
       * Nested schedules are flattened in place.
       */
      <const Entries extends ReadonlyArray<BoundScheduleEntry<S, Root>>>(
        ...entries: Entries & Schedule.ValidateUniqueScheduleSystems<Entries>
      ): Schedule.AnonymousScheduleBuildFor<S, Entries, Root>
      /**
       * Builds a schedule whose systems run only while every condition
       * passes (in addition to their own `when`). Nested schedules are
       * gated too; marker steps still run, and so do the transition schedules
       * an `applyStateTransitions(bundle)` in the group runs. Gated systems drop the events
       * published while gated; use `pauseWhile` (with the conditions that
       * pause) to keep them. For one system, use `when` in its spec.
       */
      when: <
        const Conditions extends readonly [Machine.Condition<Root>, ...Array<Machine.Condition<Root>>],
        const Entries extends ReadonlyArray<BoundScheduleEntry<S, Root>>
      >(
        conditions: Conditions,
        ...entries: Entries & Schedule.ValidateUniqueScheduleSystems<Entries>
      ) => Schedule.ConditionalScheduleBuildFor<S, Conditions, Entries, Root>
      /**
       * Builds a schedule whose systems are paused while any condition
       * holds (`pauseWhile([frozen])`), the opposite of `when`, which runs
       * them while every condition holds. Unlike a system `when` skips, a
       * paused system keeps its place in the event streams it reads and sees
       * everything published meanwhile once it runs again. For freezes whose
       * events stay valid (hit-stop, pause). For one system, use
       * `pauseWhile` in its spec.
       */
      pauseWhile: <
        const Conditions extends readonly [Machine.Condition<Root>, ...Array<Machine.Condition<Root>>],
        const Entries extends ReadonlyArray<BoundScheduleEntry<S, Root>>
      >(
        conditions: Conditions,
        ...entries: Entries & Schedule.ValidateUniqueScheduleSystems<Entries>
      ) => Schedule.ConditionalScheduleBuildFor<S, Conditions, Entries, Root>
      applyDeferred: typeof Schedule.applyDeferred
      /**
       * The marker that applies queued commands (as `applyDeferred()` does),
       * then commits every queued `nextState`, running the bundle's
       * `onExit` / `onTransition` / `onEnter` schedules for each transition.
       * Without a bundle, states change and no transition schedule runs.
       */
      applyStateTransitions: <Bundle extends BoundTransitionBundle<S, Root, any, any, any> | undefined = undefined>(
        bundle?: Bundle
      ) => Schedule.ApplyStateTransitionsStep<Bundle, Root>
    }
    readonly Runtime: {
      /**
       * Builds a runtime. Always returns a `Result`: a `Success` (read
       * `.value`) when nothing provided can fail, and a `Result` to check
       * when a provided resource goes through a constructed descriptor.
       */
      make: <
        const ProvidedServices extends Runtime.RuntimeServices<Record<string, unknown>>,
        const Resources extends Runtime.RuntimeResources<S> = {},
        const ProvidedMachines extends Runtime.RuntimeMachines<any> = Runtime.RuntimeMachines,
        const Enabled extends Debug.Enabled | undefined = undefined
      >(options: {
        readonly services: ProvidedServices
        readonly resources?: Resources & Runtime.ExactResources<S, Resources>
        readonly machines?: ProvidedMachines
        /** Attaches a `debug` handle to the runtime (`Debug.enable({ hostClock })`); see the `Debug` module. */
        readonly debug?: Enabled
        /** The game's save migrations (`Snapshot.migrations`): `Snapshot.restore` upgrades older saves with them. */
        readonly saves?: Snapshot.Migrations
      }) => Runtime.MakeRuntimeResult<S, RuntimeServicesOf<ProvidedServices>, Resources, Root, RuntimeMachinesOf<ProvidedMachines>, Enabled>
      service: typeof Runtime.service
      services: typeof Runtime.services
      machine: typeof Runtime.machine
      machines: typeof Runtime.machines
    }
  }
}
