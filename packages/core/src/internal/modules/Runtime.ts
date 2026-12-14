/**
 * Implementation of the public `Runtime` module. `src/Runtime.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type * as Command from "./Command.ts"
import type * as Debug from "../../Debug.ts"
import type * as DescriptorModule from "../../Descriptor.ts"
import type { Descriptor } from "../../Descriptor.ts"
import type * as Entity from "./Entity.ts"
import type * as Inspector from "./Inspector.ts"
import * as Cells from "../cells.ts"
import { applyCommandBatchFast, CommandBuffer, commandView, makeFastCommands } from "../commands.ts"
import type { FastCommandQueue } from "../commands.ts"
import { sameValue } from "../equal.ts"
import { constructionOf } from "../schema.ts"
import type { ExtraFields } from "../exact.ts"
import { emptyStates } from "../states.ts"
import { makeQueryEngine } from "../queries.ts"
import { requirementIndex } from "../requirements.ts"
import * as Streams from "../streams.ts"
import * as HostReadersInternal from "../hostReaders.ts"
import { allocateEntity as world_allocateEntity, isRunActive as world_isRunActive, makeWorld } from "../world.ts"
import { advanceFrame as world_advanceFrame, advanceTick as world_advanceTick, assignEntityScope as world_assignEntityScope, beginPhase as world_beginPhase, beginRun as world_beginRun, beginTransaction as world_beginTransaction, clearPhase as world_clearPhase, commitTransaction as world_commitTransaction, despawnedLagged as world_despawnedLagged, despawnedSince as world_despawnedSince, destroyEntity as world_destroyEntity, destroyEntityScope as world_destroyEntityScope, endRun as world_endRun, enterStep as world_enterStep, entityIdOf as world_entityIdOf, exitStep as world_exitStep, forEachHeld as world_forEachHeld, has as world_has, insertComponents as world_insertComponents, isLive as world_isLive, ordinalOf as world_ordinalOf, registerDespawnedReader as world_registerDespawnedReader, registerRemovedReader as world_registerRemovedReader, relatedSourceIds as world_relatedSourceIds, relatedSourcesMap as world_relatedSourcesMap, relationTarget as world_relationTarget, removeComponents as world_removeComponents, removedLagged as world_removedLagged, removedSince as world_removedSince, reorderChildren as world_reorderChildren, rollbackPhase as world_rollbackPhase, rollbackTransaction as world_rollbackTransaction, spawnEntity as world_spawnEntity, tryRelate as world_tryRelate, unregisterLifecycleReader as world_unregisterLifecycleReader, unrelate as world_unrelate } from "../world.ts"
import type * as Machine from "./Machine.ts"
import type * as Query from "./Query.ts"
import type { QueryBatch, QueryMatch, QueryRow, ReadonlyValue } from "./Query.ts"
import type * as Relation from "./Relation.ts"
import * as RelationErrors from "../relations.ts"
import type * as Requirement from "../../Requirement.ts"
import * as Result from "../../Result.ts"
import * as Schedule from "./Schedule.ts"
import * as OrderInternal from "../order.ts"
import type * as EntityScopeModule from "./EntityScope.ts"
import type * as Snapshot from "../../Snapshot.ts"
import { attachDebugSymbol, type DebugCapability } from "../debugSymbol.ts"
import type { DebugSessionPreWorld, RuntimeDebugController } from "../debugRuntime.ts"
import { runtimeInternalsSymbol, type EventSlot, type PendingMachine, type ReaderState, type Reverts, type RuntimeCheckpointHook, type RuntimeInternals, type SystemSlot } from "../runtimeSymbol.ts"
import type { ExecutableScheduleDefinition } from "./Schedule.ts"
import type { Registry, Schema } from "../../Schema.ts"
import type {
  DespawnedReadView,
  EventReadView,
  ResourceChangedView,
  EventWriteView,
  LookupApi,
  QueryIteration,
  QueryLookups,
  RelationFailureReadView,
  DroppedRelationReadView,
  RemovedReadView,
  TransitionEventReadView,
  MachineReadView,
  MachineUpdateView,
  NextMachineWriteView,
  SystemContext,
  SystemDefinition,
  SystemFailure,
  TransitionReadView
} from "./System.ts"

/**
 * Runtime provisioning and schedule execution.
 *
 * `Runtime` owns ECS state and host-provided services, but not the outer game
 * loop. Host code decides when to call `tick(...)`.
 *
 * The runtime keeps dynamic behavior explicit:
 *
 * - schedule requirements are checked at the call boundary
 * - deferred changes advance only at explicit schedule markers
 * - typed lookup failures stay value-level instead of throwing
 *
 * @example
 * ```ts
 * const runtime = Game.Runtime.make({
 *   services: Game.Runtime.services(
 *     Game.Runtime.service(Logger, { log: console.log })
 *   ),
 *   resources: { Time: Clock.start(step) }
 * })
 *
 * if (runtime.ok) runtime.value.tick(update)
 * ```
 */

/**
 * String-literal type id used to brand descriptor-based runtime service maps.
 */
export type RuntimeServicesTypeId = "~ritmo/RuntimeServices"

/**
 * Runtime value for the service-map type id.
 */
const runtimeServicesTypeId: RuntimeServicesTypeId = "~ritmo/RuntimeServices"

/**
 * String-literal type id used to brand machine initialization maps.
 */
export type RuntimeMachinesTypeId = "~ritmo/RuntimeMachines"

/**
 * Runtime value for the machine-map type id.
 */
const runtimeMachinesTypeId: RuntimeMachinesTypeId = "~ritmo/RuntimeMachines"
const runtimeMachinesEntries = Symbol("RuntimeMachinesEntries")

/**
 * Initial resource values accepted by `Game.Runtime.make(...)`, keyed by
 * schema key. Resources owned by a constructed descriptor take the raw input
 * of their constructor and are validated when the runtime is made.
 */
export type RuntimeResources<S extends Schema.Any> = Partial<{
  readonly [K in keyof Schema.Resources<S>]: InitialValue<S, K>
}>

/** What `Game.Runtime.make` takes for one resource: the raw input of a constructed descriptor, or the value. */
type InitialValue<S extends Schema.Any, K extends keyof Schema.Resources<S>> =
  Schema.Resources<S>[K] extends DescriptorModule.ConstructedDescriptor<"resource", string, any, infer Raw, any>
    ? Raw
    : Schema.ResourceValue<S, K>

/** The fields of a provided resource value that the resource does not have. */
type ExtraResourceFields<S extends Schema.Any, Provided, K extends keyof Provided & keyof Schema.Resources<S>> =
  ExtraFields<InitialValue<S, K>, Provided[K]>

/**
 * Rejects keys of `Provided` that are not resource keys of the schema, and
 * fields of a provided value that its resource does not have, naming each
 * one. A misspelled key next to known ones would otherwise compile and be
 * dropped, and a stray field would be stored and then fail to restore from
 * a save against a strict schema (the value is inferred, so TypeScript's own
 * excess property check never reaches it).
 */
export type ExactResources<S extends Schema.Any, Provided> = {
  readonly [K in Exclude<keyof Provided, keyof Schema.Resources<S>>]: {
    readonly __fixResources__: `${K & string} is not a resource key of this schema: use a key of the fragment's resources: { ... }`
  }
} & {
  readonly [K in keyof Provided & keyof Schema.Resources<S> as [ExtraResourceFields<S, Provided, K>] extends [never] ? never : K]:
    `${Schema.Resources<S>[K]["name"]} has no field ${ExtraResourceFields<S, Provided, K> & string}: pass only its own fields`
}

type ConstructedKeys<S extends Schema.Any, Provided> = {
  readonly [K in keyof Provided]: K extends keyof Schema.Resources<S>
    ? Schema.Resources<S>[K] extends DescriptorModule.ConstructedDescriptor<"resource", string, any, any, any> ? K : never
    : never
}[keyof Provided]

/**
 * The provided resources after validation, carried by the runtime type for
 * requirement checks.
 */
export type ProvidedResources<S extends Schema.Any, Provided> = Simplify<{
  readonly [K in keyof Provided]: K extends keyof Schema.Resources<S> ? Schema.ResourceValue<S, K> : never
}>

/**
 * Validation failures for constructed resources, keyed by schema key.
 */
export type RuntimeConstructionError<S extends Schema.Any, Provided> = Simplify<{
  readonly resources: Partial<{
    readonly [K in ConstructedKeys<S, Provided>]:
      Schema.Resources<S>[K & keyof Schema.Resources<S>] extends DescriptorModule.ConstructedDescriptor<"resource", string, any, any, infer Error>
        ? Error
        : never
  }>
}>

/**
 * A runtime plus the `debug` handle when it was made with
 * `debug: Debug.enable({ hostClock })` (optional when the option may be
 * `undefined`).
 */
export type WithDebug<R, Enabled, S extends Schema.Any, Root> =
  [Enabled] extends [undefined] ? R
  : [Enabled] extends [Debug.Enabled] ? R & Debug.Member<S, Root>
  : R & Partial<Debug.Member<S, Root>>

/**
 * What `make` returns: a `Result`. It is a `Success` when nothing
 * provided can fail, so `.value` is the runtime; when a provided resource
 * goes through a constructor, it may be a `Failure` (narrow on `.ok`).
 */
export type MakeRuntimeResult<
  S extends Schema.Any,
  Services extends Record<string, unknown>,
  Provided,
  Root,
  Machines extends Record<string, unknown>,
  Enabled = undefined
> = [ConstructedKeys<S, Provided>] extends [never]
  ? Result.Success<WithDebug<Runtime<S, Services, ProvidedResources<S, Provided>, Root, Machines>, Enabled, S, Root>>
  : Result.Result<
      WithDebug<Runtime<S, Services, ProvidedResources<S, Provided>, Root, Machines>, Enabled, S, Root>,
      RuntimeConstructionError<S, Provided>
    >

/** The state name of a machine value; `undefined` for a sub-state without one. */
const stateOf = (value: unknown): string | undefined => (value as { readonly _tag: string } | undefined)?._tag

/**
 * One machine-backed runtime state provision.
 */
export interface MachineProvision<M extends Machine.StateMachine.Any = Machine.StateMachine.Any> {
  readonly machine: M
  readonly initial: ReadonlyValue<Machine.StateOf<M>>
}

/**
 * Folds a tuple of machine provisions into the normalized runtime machine map.
 */
type MachineEntriesToRecord<
  Entries extends ReadonlyArray<MachineProvision>,
  Acc extends Record<string, unknown> = {}
> = Entries extends readonly [infer Head, ...infer Tail]
  ? Head extends MachineProvision<infer M>
    ? Tail extends ReadonlyArray<MachineProvision>
      ? MachineEntriesToRecord<Tail, Simplify<Omit<Acc, M["name"]> & {
          readonly [K in M["name"]]: Machine.StateOf<M>
        }>>
      : never
    : never
  : Simplify<Acc>

/**
 * Branded machine initialization environment produced by `Runtime.machines(...)`.
 */
export type RuntimeMachines<Machines extends Record<string, unknown> = {}> = Readonly<Machines> & {
  readonly [runtimeMachinesTypeId]: {
    /** What a hand-written object in its place lacks: the message names the fix. Type-level only. */
    readonly __fixMachines__: "machines are started with Game.Runtime.machines(Game.Runtime.machine(Machine, initial)), or left out when there are none"
    readonly _Machines: (_: never) => Machines
  }
  readonly [runtimeMachinesEntries]: ReadonlyArray<MachineProvision>
}

/**
 * One descriptor-backed runtime service provision.
 *
 * `Runtime.service(...)` creates these entries with contextual typing for the
 * implementation object, so callback parameters are inferred from the service
 * descriptor instead of requiring repeated annotations at the call site.
 */
export interface ServiceProvision<D extends Descriptor<"service", string, any> = Descriptor<"service", string, any>> {
  readonly descriptor: D
  readonly implementation: Descriptor.Value<D>
}

/**
 * Folds a tuple of service entries into the normalized runtime service record.
 *
 * Later entries for the same descriptor name replace earlier ones, matching
 * normal object assignment semantics at runtime.
 */
type ServiceEntriesToRecord<
  Entries extends ReadonlyArray<ServiceProvision>,
  Acc extends Record<string, unknown> = {}
> = Entries extends readonly [infer Head, ...infer Tail]
  ? Head extends ServiceProvision<infer D>
    ? Tail extends ReadonlyArray<ServiceProvision>
      ? ServiceEntriesToRecord<Tail, Simplify<Omit<Acc, Descriptor.Name<D>> & {
          readonly [K in Descriptor.Name<D>]: Descriptor.Value<D>
        }>>
      : never
    : never
  : Simplify<Acc>

/**
 * Branded service environment produced by `Runtime.services(...)`.
 *
 * The brand ensures callers provide services through descriptors rather than
 * raw string keys, which prevents runtime mismatches between descriptor names
 * and manually repeated object properties.
 *
 * To pass services through your own function (one `makeRuntime` shared by
 * the host, the tests, and the lint target), bound its parameter by
 * `RuntimeServices`, never `RuntimeServices<any>`: every service set
 * satisfies the bound, `const` keeps the exact one, and a system that needs
 * a service the caller did not provide still fails to compile at `tick`.
 *
 * @example
 * ```ts
 * import type { RuntimeServices } from "@typeonce/ritmo/Runtime"
 *
 * export const makeRuntime = <const Services extends RuntimeServices>(services: Services) =>
 *   Game.Runtime.make({ services, resources: { Score: 0 } })
 *
 * const Input = Descriptor.Service<Keyboard.Actions<typeof bindings>>()("Game/Input")
 * makeRuntime(Game.Runtime.services(Game.Runtime.service(Input, Keyboard.scripted(bindings, []))))
 * ```
 */
export type RuntimeServices<Services extends Record<string, unknown> = {}> =
  0 extends 1 & Services
    ? { readonly __fixRuntimeServices__: "bound the parameter by RuntimeServices (with no <any>), never RuntimeServices<any>: `<const Services extends RuntimeServices>(services: Services) => ...` keeps every missing-service check" }
    : Readonly<Services> & {
        readonly [runtimeServicesTypeId]: {
          /** What a hand-written object in its place lacks: the message names the fix. Type-level only. */
          readonly __fixServices__: "services are built with Game.Runtime.services(Game.Runtime.service(Descriptor, implementation)), or Game.Runtime.services() when there are none"
          readonly _Services: (_: never) => Services
        }
      }

type RuntimeServicesOf<Provided extends RuntimeServices<Record<string, unknown>>> =
  Provided extends { readonly [runtimeServicesTypeId]: { readonly _Services: (_: never) => infer Services extends Record<string, unknown> } }
    ? Services
    : never

type RuntimeMachinesOf<Provided extends RuntimeMachines<any>> =
  [Provided] extends [RuntimeMachines<infer Machines>] ? Machines : {}

/**
 * Flattens an inferred object type for clearer diagnostics.
 */
type Simplify<A> = {
  readonly [K in keyof A]: A[K]
}

type RegistryKeysForDescriptor<
  Values extends Registry,
  D extends Descriptor.Any
> = {
  readonly [K in keyof Values]:
    Values[K]["name"] extends D["name"]
      ? [Values[K]] extends [D]
        ? [D] extends [Values[K]] ? K : never
        : never
      : never
}[keyof Values]

type ProvisionedDescriptorValue<
  Values extends Registry,
  Provided extends object,
  D extends Descriptor.Any
> = Provided[Extract<RegistryKeysForDescriptor<Values, D>, keyof Provided>]

/** One requirement the runtime does not provide, or provides with another type than its descriptor's. */
type RequirementError<Kind extends "resource" | "service" | "machine", Name extends string, Missing extends boolean> =
  `${Missing extends true ? "missing" : "incompatible"} ${Kind} ${Name}`

type DescriptorProvisionError<
  Kind extends "resource",
  Values extends Registry,
  Provided extends object,
  D extends Descriptor.Any
> = [Extract<RegistryKeysForDescriptor<Values, D>, keyof Provided>] extends [never]
  ? RequirementError<Kind, Descriptor.Name<D>, true>
  : [ProvisionedDescriptorValue<Values, Provided, D>] extends [Descriptor.Value<D>]
    ? never
    : RequirementError<Kind, Descriptor.Name<D>, false>

type RequirementErrorFor<
  Need extends Requirement.Requirement,
  S extends Schema.Any,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends object
> = Need extends Descriptor<"service", infer Name, infer Value>
  ? Name extends keyof Services
    ? [Services[Name]] extends [Value] ? never : RequirementError<"service", Name, false>
    : RequirementError<"service", Name, true>
  : Need extends Descriptor<"resource", string, any>
    ? DescriptorProvisionError<"resource", Schema.Resources<S>, Resources, Need>
  : Need extends Machine.StateMachineDefinition<infer Name, infer States, any>
    ? Name extends keyof Machines
      ? [Machines[Name]] extends [DescriptorModule.StateValueOf<States, keyof States & string>] ? never : RequirementError<"machine", Name, false>
      : RequirementError<"machine", Name, true>
  : never

/** The last member of a union, in the compiler's order. */
type LastMember<U> =
  ((U extends unknown ? (_: () => U) => void : never) extends (_: infer All) => void ? All : never) extends () => infer Last ? Last : never

/** Joins a union of strings into one, `Separator` between each. */
type Join<U extends string, Separator extends string, Joined extends string = ""> = [U] extends [never]
  ? Joined
  : LastMember<U> extends infer Last extends string
    ? Join<Exclude<U, Last>, Separator, Joined extends "" ? Last : `${Last}${Separator}${Joined}`>
    : Joined

type JoinParts<A extends string, B extends string, Separator extends string> =
  A extends "" ? B : B extends "" ? A : `${A}${Separator}${B}`

/** The requirements of one kind with one problem, as `resource Game/Score`. */
type RequirementItems<Errors extends string, Problem extends string, Kind extends string> =
  Errors extends `${Problem} ${Kind} ${infer Name}` ? `${Kind} ${Name}` : never

/** The requirements with one problem, resources first, then services, then machines. */
type RequirementList<Errors extends string, Problem extends string> = JoinParts<
  JoinParts<Join<RequirementItems<Errors, Problem, "resource">, ", ">, Join<RequirementItems<Errors, Problem, "service">, ", ">, ", ">,
  Join<RequirementItems<Errors, Problem, "machine">, ", ">,
  ", "
>

/** Where `Game.Runtime.make` takes each kind of missing requirement. */
type RequirementFixes<Errors extends string> = JoinParts<
  JoinParts<
    [RequirementItems<Errors, "missing", "resource">] extends [never] ? "" : "resources: { Key: value }",
    [RequirementItems<Errors, "missing", "service">] extends [never] ? "" : "services: Game.Runtime.services(Game.Runtime.service(Descriptor, implementation))",
    ", "
  >,
  [RequirementItems<Errors, "missing", "machine">] extends [never] ? "" : "machines: Game.Runtime.machines(Game.Runtime.machine(Machine, initial))",
  ", "
>

/**
 * Every missing or mistyped requirement and its fix, in one string.
 */
type RequirementsMessage<Errors extends string> = JoinParts<
  RequirementList<Errors, "missing"> extends infer List extends string
    ? List extends "" ? "" : `the runtime is missing ${List}: add to Game.Runtime.make({ ${RequirementFixes<Errors>} })`
    : never,
  RequirementList<Errors, "incompatible"> extends infer List extends string
    ? List extends "" ? "" : `the runtime provides ${List} with another type than its descriptor: provide the type the descriptor declares`
    : never,
  "; "
>

/**
 * What a call missing requirements lacks: one property named by the message.
 * The compiler prints a missing property's name whole, where it would cut a
 * long type or union, so every requirement stays readable.
 */
type MissingRequirements<Errors extends string> = {
  readonly [Message in RequirementsMessage<Errors>]: true
}

type RequirementErrorsFor<
  Needs extends Requirement.Requirement,
  S extends Schema.Any,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends object
> = Needs extends Requirement.Requirement
  ? RequirementErrorFor<Needs, S, Services, Resources, Machines>
  : never

type RequirementErrorsOfSchedule<
  Selected extends ExecutableScheduleDefinition<any, any, any, any, any>,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends object
> = Selected extends ExecutableScheduleDefinition<infer S, any, any, any, any>
  ? RequirementErrorsFor<Requirement.Of<Selected>, S, Services, Resources, Machines>
  : never

/**
 * The check `runtime.tick(...)` applies to its schedules, for a package that
 * takes a schedule to run on a runtime (`Netcode.rollback`'s `simulate`):
 * `unknown` when the runtime provides every service, resource, and machine
 * the schedules need; otherwise a member whose one property is named by a
 * message listing each missing one and where to provide it, so the call does
 * not compile.
 */
export type ValidateScheduleArray<
  Schedules extends ReadonlyArray<ExecutableScheduleDefinition<any, any, any, any, any>>,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends object
> = RequirementErrorsOfSchedule<Schedules[number], Services, Resources, Machines> extends infer Errors extends string
  ? [Errors] extends [never]
    ? unknown
    : MissingRequirements<Errors>
  : unknown

type ValidateScheduleArgs<
  Schedules extends ReadonlyArray<ExecutableScheduleDefinition<any, any, any, any, any>>,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends object
> = RequirementErrorsOfSchedule<NoInfer<Schedules[number]>, Services, Resources, Machines> extends infer ReqErrors extends string
  ? [ReqErrors] extends [never]
    ? Schedule.TickOrderErrors<NoInfer<Schedules>> extends infer OrderErrors extends string
      ? [OrderErrors] extends [never]
        ? Schedules
        : Schedules & {
            /** `Game.System.thisTick` reads whose writers do not all run earlier in this call. */
            readonly __fixTickOrder__: OrderErrors
          }
      : Schedules
    : Schedules & MissingRequirements<ReqErrors>
  : Schedules

type RequirementErrorsOfInspector<
  Selected extends Inspector.Inspector.Any,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends object
> = Selected extends Inspector.InspectorDefinition<infer Spec, any, any, any, infer Needs>
  ? RequirementErrorsFor<Needs, Spec["schema"], Services, Resources, Machines>
  : never

/**
 * Resolves to `unknown` when the runtime provides every resource, service,
 * and machine the inspector reads, otherwise to an object naming each
 * missing or incompatible one. `runtime.inspect(...)` uses it; tools that
 * run inspectors on a runtime they receive (devtools invariants) reuse it.
 */
export type ValidateInspector<
  Selected extends Inspector.Inspector.Any,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends object
> = RequirementErrorsOfInspector<Selected, Services, Resources, Machines> extends infer Errors extends string
  ? [Errors] extends [never]
    ? unknown
    : MissingRequirements<Errors>
  : unknown

/** One runtime requirement that is not currently provisioned. */
export interface MissingRuntimeRequirement {
  readonly kind: Requirement.RequirementValue["kind"]
  readonly name: string
}

/**
 * Returned by `tryTick` when a `Game.System.thisTick` read has a writer that
 * runs after it in the schedule. Nothing ran.
 */
export interface TickOrderViolation {
  readonly kind: "TickOrderViolation"
  readonly issues: ReadonlyArray<Schedule.OrderIssue>
}

/** Explicit failure returned by the dynamic schedule execution path. */
export interface MissingRuntimeRequirements {
  readonly kind: "MissingRuntimeRequirements"
  readonly requirements: ReadonlyArray<MissingRuntimeRequirement>
}

/**
 * The caller-facing initialization shape for one descriptor registry.
 *
 * Initialization is keyed by schema property names, not descriptor names. This
 * is the same key space exposed by `Schema.Resources<S>`.
 */
type InitialRegistryValues<R extends Registry> = Partial<{
  readonly [K in keyof R]: Descriptor.Value<R[K]>
}>

const collectConstructedRegistryValues = <R extends Registry>(
  registry: R,
  provided: Partial<{ readonly [K in keyof R]: unknown }> | undefined
): Result.Result<InitialRegistryValues<R>, Partial<{ readonly [K in keyof R]: unknown }>> => {
  if (!provided) {
    return Result.success({})
  }

  const validated = {} as Partial<Record<keyof R, unknown>>
  const errors = {} as Partial<Record<keyof R, unknown>>

  for (const [schemaKey, descriptor] of Object.entries(registry) as Array<[keyof R, R[keyof R]]>) {
    const next = provided[schemaKey]
    if (next === undefined) {
      continue
    }

    const constructor = constructionOf(descriptor)
    if (!constructor) {
      validated[schemaKey] = next
      continue
    }

    const result = constructor.decode(next)
    if (!result.ok) {
      errors[schemaKey] = result.error
      continue
    }

    validated[schemaKey] = result.value
  }

  if (Object.keys(errors).length > 0) {
    return Result.failure(errors)
  }

  return Result.success(validated as InitialRegistryValues<R>)
}

/**
 * A loop-agnostic execution runtime.
 *
 * The runtime owns world state and services, but not the outer game loop:
 * call `tick(...)` from whatever host drives the game.
 */
export interface Runtime<
  S extends Schema.Any,
  Services extends Record<string, unknown>,
  Resources extends object = {},
  Root = unknown,
  Machines extends Record<string, unknown> = {}
> {
  /**
   * The closed schema this runtime was built for.
   */
  readonly schema: S
  /**
   * The host-provided service environment. Systems read it on every access,
   * so a devtools tool that wraps a service here (`Replay.recorder`) reaches
   * systems that already ran.
   */
  readonly services: Services
  /**
   * The validated resources provided when the runtime was made.
   */
  readonly resourceValues: Resources
  /**
   * The machine values provided when the runtime was made.
   */
  readonly machineValues: Machines
  /**
   * Hidden schema-root brand used by schema-bound APIs.
   */
  readonly __schemaRoot?: Root | undefined
  /**
   * Runs schedules in order.
   *
   * Every resource, service, and machine the schedules need is checked against
   * what the runtime was made with; missing ones are compile errors.
   *
   * Deferred commands and machine transitions are applied only at explicit
   * `applyDeferred()` / `applyStateTransitions(...)` steps. Nothing is flushed
   * when a schedule ends: queued work stays queued, across schedules and
   * ticks, until a later marker applies it. Reads need no marker: change
   * detection, events, transition events, and relation failures are per
   * system, each run seeing what was published since its previous run.
   * Changes are visible to `added`/`changed` filters until a reader runs;
   * removed/despawned records, events, transition events, and relation
   * failures are kept until every system that reads them has run.
   *
   * The first expected system failure stops the tick and is returned; that
   * system's ECS writes are rolled back and earlier systems stay committed.
   *
   * Calling `tick` or `tryTick` while one is running (from a system, a
   * service, or a trace or host listener) throws.
   *
   * To tick at a fixed rate from a frame loop, use `FixedLoop.start`
   * instead of an accumulator of your own.
   */
  readonly tick: {
    <const Schedules extends ReadonlyArray<ExecutableScheduleDefinition<S, any, Root, any, any>>>(
      ...schedules: ValidateScheduleArgs<Schedules, Services, Resources, Machines>
    ): Result.Result<void, Schedule.FailureOf<Schedules[number]>>
  }
  /**
   * Runs a schedule whose exact requirements are not statically known: for
   * tools that hold schedules with erased types, such as devtools sessions.
   * Games use `tick(...)`, which rejects missing requirements at compile time.
   *
   * Requirements are checked against current provisioning first and missing
   * ones are returned as data, then `Game.System.thisTick` reads are checked
   * against the schedule's order (`TickOrderViolation`). Like `tick`, it
   * throws while a `tick` or `tryTick` is running.
   */
  readonly tryTick: <const Selected extends ExecutableScheduleDefinition<S, any, any, any, any>>(
    schedule: Selected
  ) => Result.Result<void, MissingRuntimeRequirements | TickOrderViolation | Schedule.FailureOf<Selected>>
  /**
   * Evaluates one read-only projection without running a schedule. Like a
   * system, the inspector sees `added`/`changed` matches, removed and
   * despawned records, and events published since its own previous
   * evaluation, once.
   *
   * Inspect between ticks: calling it while a schedule is running throws
   * (read the world from a system instead). Return plain data: query matches
   * are valid during the read only, so a match in the result throws when used.
   */
  readonly inspect: {
    <const Selected extends Inspector.InspectorDefinition<any, any, Root, any, any>>(
      inspector: Selected & ValidateInspector<Selected, Services, Resources, Machines>
    ): Inspector.Inspector.Value<Selected>
  }
  /**
   * Publishes one event from outside any system: the host's way in (a menu
   * request, a network message, a test's scripted input). It is published at
   * once, stamped with a fresh tick, so every reader sees it on its next run
   * whichever schedule it belongs to, once, like an event a system emitted.
   * A reader that has not run yet sees it on its first run, however many
   * ticks of other schedules come first (up to `Runtime.streamCapacity`
   * entries), so a request sent before the first fixed step is not lost.
   * Accepts any event descriptor of the schema. Calling it while a schedule is
   * running is a defect and throws: inside a tick, emit from a system.
   */
  readonly send: <D extends Schema.EventDescriptor<S>>(descriptor: D, value: ReadonlyValue<Descriptor.Value<D>>) => void
  /**
   * A new host reader of `descriptor`'s events, an event of the runtime's
   * schema: the host's way out of a tick (sounds, particles, rumble, a HUD
   * flash). It holds every event a system publishes from the next tick on,
   * however many ticks run before the host reads (a `FixedLoop` frame of
   * several steps), until the host takes them; see {@link EventReader}.
   * Events the host sent with `send` are not handed back. Make one reader
   * per place that acts on the event, once, next to the runtime; take from
   * it after ticking (from `FixedLoop`'s `render`). A reader that is no
   * longer read is closed, or it keeps the last {@link eventWindow} ticks.
   *
   * Under a netcode session, read `session.events(...)` instead: a rollback
   * rewinds the runtime and runs ticks again, which this reader reports on
   * every rollback (`"rewind"`), while the session's reader hands out each
   * tick once, as it finally ran. On a debug runtime, the devtools lints
   * count an event as read only when a system reads it or it is declared
   * as read by the host (`hostReads` in a lint target or devtools
   * session).
   *
   * Throws for an event outside the schema, like `send`.
   *
   * @example
   * ```ts
   * declare const playSound: (amount: number) => void
   * // ---cut---
   * const hits = runtime.events(Hit)
   * // In the frame loop's render, after the frame's steps ran:
   * for (const { value } of hits.take()) playSound(value.amount)
   * const lost = hits.lost() // EventsLost when the reader fell behind, a restore, or a rewind; never silent
   * ```
   */
  readonly events: <D extends Schema.EventDescriptor<S>>(descriptor: D) => EventReader<ReadonlyValue<Descriptor.Value<D>>>
}

/**
 * One event the simulation published, and the tick that published it: for
 * `runtime.events(...)`, how many ticks the runtime had begun (the first
 * tick is 1; the count never goes back, even across a restore or a rewind);
 * for a netcode session's `session.events(...)`, the session's tick.
 */
export interface EventRecord<Value> {
  readonly tick: number
  readonly value: Value
}

/**
 * Events of ticks `from` up to `to` (excluded) that a host reader cannot
 * rely on, and why (`reason`). The reasons of `runtime.events(...)`:
 *
 * - `"unread"`: dropped before the reader took them: it was not read for
 *   more than {@link eventWindow} ticks, or one tick published more than
 *   {@link streamCapacity} events.
 * - `"restore"`: `runtime.restore` replaced the world while these events
 *   were unread; they are dropped, like every event of the replaced world.
 * - `"rewind"`: `runtime.rewind` undid these ticks after the reader saw
 *   them: what it handed out of them did not happen in the world as it is
 *   now, unread ones are dropped, and the ticks that run again publish
 *   their events again, under new ticks. Stop or ignore what the undone
 *   ones started if it matters.
 *
 * A netcode session's reader has reasons of its own (see `EventStreams`).
 */
export interface EventsLost<Reason extends string = "unread" | "restore" | "rewind"> {
  readonly _tag: "EventsLost"
  readonly from: number
  readonly to: number
  readonly reason: Reason
}

/** How many ticks of events a host reader that is not read keeps (`runtime.events(...)`, and a netcode session's confirmed events); older ones are lost, reported with `reason: "unread"`. */
export const eventWindow: number = HostReadersInternal.window

/**
 * One host reader of one event of the simulation, made by
 * `runtime.events(descriptor)`. Each read hands out what is new since this
 * reader's previous read, once, oldest tick first; two readers of the same
 * event each get every event. Records are read-only: they are the world's
 * values, not copies. Read it between ticks: calling it while a schedule is
 * running throws.
 *
 * - A restore drops what was unread, reported by `lost()` (`"restore"`).
 * - A rewind undoes the ticks after its checkpoint: `lost()` reports the
 *   ones this reader saw (`"rewind"`), and the ticks that run again are
 *   handed out again.
 * - `close()` lets go of what it holds: it is read no more, and costs the
 *   runtime nothing.
 */
export interface EventReader<Value> {
  /** Every event published since the previous `take()` (since the reader was made, at first), each handed out once. */
  readonly take: () => ReadonlyArray<EventRecord<Value>>
  /**
   * Events lost since the previous report: `undefined` when none. One
   * report per call: when several reasons are pending, a `"rewind"` one
   * comes first, then `"restore"`, then `"unread"`, one on each call.
   */
  readonly lost: () => EventsLost | undefined
  /** Stops this reader: it holds nothing, and `take()` hands out nothing from now on. Closing again does nothing. */
  readonly close: () => void
}

/**
 * Most entries one event, transition-event, relation-failure,
 * dropped-relation, removed, or despawned stream keeps for readers that have not run yet. Past it the
 * oldest entries are dropped, and readers that missed them see
 * `lagged() === true` (or a `missed` read in the debug trace).
 */
export const streamCapacity = 65_536

const makeValidatedRuntime = <
  S extends Schema.Any,
  Services extends Record<string, unknown>,
  Resources extends object,
  Root,
  Machines extends Record<string, unknown>
>(options: {
  readonly schema: S
  readonly services: RuntimeServices<Record<string, unknown>>
  readonly resources: Partial<Record<string, unknown>>
  readonly machines: RuntimeMachines<any> | undefined
  readonly machineDefinitions: ReadonlyArray<Machine.StateMachine.Any>
  readonly scopeDefinitions: ReadonlyArray<EntityScopeModule.EntityScope.Any>
  readonly debug: Debug.Enabled | undefined
  readonly saves: Snapshot.Migrations | undefined
}): Runtime<S, Services, Resources, Root, Machines> => {
  const debugSession: DebugSessionPreWorld | undefined =
    (options.debug as DebugCapability | undefined)?.[attachDebugSymbol]?.(undefined)
  let debug: RuntimeDebugController<S, Root> | undefined
  let cp: RuntimeCheckpointHook | undefined
  const watchWrite = debugSession?.watchWrite

  const world = makeWorld(options.schema, streamCapacity, debugSession?.worldDebugConfig, watchWrite)
  const queries = makeQueryEngine(world)

  /**
   * Indexed flat-array resource storage (with unboxed numbers in Float64Array)
   * and per-slot change ticks. Eliminates `Map` lookups and HeapNumber boxes on
   * hot resource reads and writes.
   */
  const resourceEntries = Object.entries(options.schema.resources) as Array<[string, Descriptor<"resource", string, any>]>
  const resourceDescriptors = resourceEntries.map(([, descriptor]) => descriptor)
  const resourceSlotByKey = new Map<symbol, number>()
  const resourceStore = Cells.makeSlotStore(resourceDescriptors.length)
  for (let slot = 0; slot < resourceEntries.length; slot++) {
    const [schemaKey, descriptor] = resourceEntries[slot]!
    resourceSlotByKey.set(descriptor.key, slot)
    const initial = options.resources[schemaKey]
    if (initial !== undefined) {
      if (debugSession !== undefined) debugSession.freeze(initial)
      Cells.writeSlotDirect(resourceStore, slot, initial)
    }
  }
  /** The values the runtime was made with: what `restore` gives every resource the save does not hold, and every transient one. */
  const initialResourceValues = resourceStore.values.slice()
  const initialResourceNumbers = resourceStore.numbers.slice()
  const initialResourcePresent = resourceStore.present.slice()
  const watchedResourceSlots = new Uint8Array(resourceDescriptors.length)
  let anyWatchedResource = false
  const resourceChangedAt = new Float64Array(resourceDescriptors.length)
  const hasResourceKey = (key: symbol): boolean => {
    const slot = resourceSlotByKey.get(key)
    return slot !== undefined && resourceStore.present[slot] !== 0
  }

  /**
   * Indexed machine storage for committed values, plus Maps for queued next
   * values and previous values.
   */
  const machineEntries = (options.machines ?? machines())[runtimeMachinesEntries]
  const machineSlotByKey = new Map<symbol, number>()
  const machineBySlot: Array<Machine.StateMachine.Any> = []
  const registerMachineSlot = (machine: Machine.StateMachine.Any): number => {
    let slot = machineSlotByKey.get(machine.key)
    if (slot === undefined) {
      slot = machineBySlot.length
      machineSlotByKey.set(machine.key, slot)
      machineBySlot.push(machine)
    }
    return slot
  }
  for (const machine of options.machineDefinitions) registerMachineSlot(machine)
  for (const provision of machineEntries) registerMachineSlot(provision.machine)
  let machineCurrent: Array<unknown> = new Array<unknown>(machineBySlot.length)
  let machineSavedIn = new Int32Array(machineBySlot.length)
  let committedMachineOriginals: Array<unknown> = new Array<unknown>(machineBySlot.length)
  let machineDirty = new Int32Array(machineBySlot.length)
  let machineDirtyCount = 0
  const ensureMachineSlot = (machine: Machine.StateMachine.Any): number => {
    const existing = machineSlotByKey.get(machine.key)
    if (existing !== undefined) return existing
    const slot = machineBySlot.length
    machineSlotByKey.set(machine.key, slot)
    machineBySlot.push(machine)
    machineCurrent.push(undefined)
    committedMachineOriginals.push(undefined)
    const nextSaved = new Int32Array(machineBySlot.length)
    nextSaved.set(machineSavedIn)
    machineSavedIn = nextSaved
    const nextDirty = new Int32Array(machineBySlot.length)
    nextDirty.set(machineDirty)
    machineDirty = nextDirty
    return slot
  }
  const getMachine = (key: symbol): unknown => {
    const slot = machineSlotByKey.get(key)
    return slot === undefined ? undefined : machineCurrent[slot]
  }
  const hasMachine = (key: symbol): boolean => {
    const slot = machineSlotByKey.get(key)
    return slot !== undefined && machineCurrent[slot] !== undefined
  }
  const setMachine = (key: symbol, value: unknown): void => {
    const slot = machineSlotByKey.get(key)
    if (slot !== undefined) machineCurrent[slot] = value
  }
  const deleteMachine = (key: symbol): void => {
    const slot = machineSlotByKey.get(key)
    if (slot !== undefined) machineCurrent[slot] = undefined
  }

  /** Next values by machine. `from` is set by `transition`: the state the move must still start from at the marker. */
  const pendingMachines = new Map<symbol, PendingMachine>()
  /** Requests dropped because their sub-state stopped existing: skipped by the marker that queued them. */
  const discardedPending = new WeakSet()
  const previousMachines = new Map<symbol, unknown>()
  /** The shared value of each state without fields, by machine key. */
  const emptyMachineStates = new Map<symbol, ReadonlyMap<string, { readonly _tag: string }>>()
  /** `value`, or the one shared value of its state when that state has no fields. */
  const sharedValue = (machine: Machine.StateMachine.Any, value: unknown): unknown => {
    let empty = emptyMachineStates.get(machine.key)
    if (empty === undefined) {
      empty = emptyStates(machine.states)
      emptyMachineStates.set(machine.key, empty)
    }
    return empty.get(stateOf(value)!) ?? value
  }
  /**
   * Machine keys changed by transitions applied during the current schedule
   * run. Each run clears it only when it is not empty: V8 allocates a new
   * table on every clear().
   */
  let changedMachines = new Set<symbol>()
  /**
   * Active transition payloads for schedules running inside a transition phase.
   */
  const activeTransitions = new Map<symbol, Machine.TransitionSnapshot>()

  /**
   * Event, transition-event, relation-failure, and dropped-relation logs. Entries are stamped
   * with the change tick at which they were published; each reader sees the
   * entries published after its previous completed run. Entries are kept for
   * the current and previous frame, and beyond that until every system that
   * reads them has run, up to `streamCapacity` entries per stream. Events the
   * host sent wait for the first reader of their stream to run.
   */
  const events = Streams.make<unknown>(streamCapacity)
  const transitionEvents = Streams.make<Machine.TransitionSnapshot>(streamCapacity)
  const relationFailures = Streams.make<Relation.Relation.MutationFailure<Relation.Relation.Any, Root>>(streamCapacity)
  const droppedRelations = Streams.make<Relation.Relation.Dropped<Relation.Relation.Any, Root>>(streamCapacity)

  /**
   * Commands queued by systems and not yet applied, stored in a flat SoA
   * buffer and swapped with `applyingCommands` on `applyDeferred()` to avoid
   * per-command closures and array copies.
   */
  let pendingCommands = new CommandBuffer<S>()
  let applyingCommands = new CommandBuffer<S>()

  let frameCount = 0

  const providedServices = { ...(options.services as unknown as Record<string, unknown>) } as unknown as Services
  const providedMachines = (options.machines ?? machines()) as unknown as Machines
  const machineDefinitionOrder = new Map(
    options.machineDefinitions.map((machine, index) => [machine.key, index] as const)
  )

  /** Machines the runtime was given an initial value for. */
  const providedMachineKeys = new Set<symbol>()
  for (const provision of machineEntries) {
    const initial = sharedValue(provision.machine, provision.initial)
    if (debugSession !== undefined) debugSession.freeze(initial)
    setMachine(provision.machine.key, initial)
    providedMachineKeys.add(provision.machine.key)
  }

  /**
   * Sub-states by parent machine key, in definition order, and the value
   * each enters whenever its parent enters the state it exists in (its
   * runtime-provided value). A sub-state has no current value while its
   * parent is elsewhere, and never one when the runtime does not provide it.
   */
  const subStates = new Map<symbol, Array<Machine.StateMachine.Any>>()
  const subStateEntry = new Map<symbol, unknown>()
  for (const machine of options.machineDefinitions) {
    if (machine.within === undefined) continue
    const siblings = subStates.get(machine.within.machine.key)
    if (siblings === undefined) subStates.set(machine.within.machine.key, [machine])
    else siblings.push(machine)
    if (!hasMachine(machine.key)) continue
    subStateEntry.set(machine.key, getMachine(machine.key))
  }
  // Definition order puts a parent before its sub-states, so a sub-state of
  // an inactive sub-state is cleared too.
  for (const machine of options.machineDefinitions) {
    if (machine.within !== undefined && stateOf(getMachine(machine.within.machine.key)) !== machine.within.state) {
      deleteMachine(machine.key)
    }
  }
  /** The committed values the runtime was made with: what `restore` gives every machine the save does not hold. */
  const initialMachines = new Map<symbol, unknown>()
  for (let slot = 0; slot < machineBySlot.length; slot++) {
    const value = machineCurrent[slot]
    if (value !== undefined) initialMachines.set(machineBySlot[slot]!.key, value)
  }

  /**
   * Scope despawn triggers by machine key, in scope definition order
   * (`Game.EntityScope(name, { despawnOnExit, despawnOnEnter })`).
   */
  const scopeTriggers = new Map<symbol, Array<{ readonly trigger: EntityScopeModule.Trigger; readonly scope: EntityScopeModule.EntityScope.Any }>>()
  for (const scope of options.scopeDefinitions) {
    for (const trigger of scope.despawnOn) {
      const triggers = scopeTriggers.get(trigger.machine.key)
      if (triggers === undefined) scopeTriggers.set(trigger.machine.key, [{ trigger, scope }])
      else triggers.push({ trigger, scope })
    }
  }

  const appendRelationFailure = (
    relation: Relation.Relation.Any,
    operation: Relation.Relation.MutationOperation,
    sourceId: number,
    targetId: number,
    error: Relation.Relation.MutationError
  ): void => {
    if (debug !== undefined && debug.isTracing()) {
      debug.recordEffect({ kind: "relationFailure", entity: sourceId, relation: relation.name, error: error._tag })
    }
    relationFailures.append(relation.key, world.tick, [
      RelationErrors.mutationFailure(
        relation,
        operation,
        world_entityIdOf(sourceId),
        world_entityIdOf(targetId),
        error
      )
    ])
  }

  // Every edge a target's despawn removes, however the despawn was queued:
  // one record per edge, read by `Game.System.readDroppedRelations`.
  world.droppedEdge = (sourceId, relation, targetId) => {
    if (debug !== undefined && debug.isTracing()) {
      debug.recordEffect({ kind: "relationDropped", entity: sourceId, relation: relation.name, target: targetId })
    }
    droppedRelations.append(relation.key, world.tick, [{
      relation,
      source: world_entityIdOf(sourceId),
      target: world_entityIdOf(targetId)
    }])
  }

  /**
   * `Schema.requires`, checked when commands are applied. Types reject a
   * breaking command when they can see it; this catches the rest: a query
   * proof gone stale within one flush (another system's command applied in
   * between), erased types, and raw ids. A breaking command is skipped
   * whole, traced, and reported by the `requirement-violated` lint.
   */
  const requirements = requirementIndex(options.schema)
  const holds = (id: number) => {
    const live = world_isLive(world, id)
    return (descriptor: Descriptor<"component", string, any>): boolean =>
      live && world_has(world, id, world_ordinalOf(world, descriptor))
  }
  /** The first requirement `components` break, as `[requirer, missing]`. */
  const missingIn = (
    components: ReadonlyArray<Entity.StagedComponent>,
    alsoHeld: (descriptor: Descriptor<"component", string, any>) => boolean
  ): readonly [string, string] | undefined => {
    for (const [descriptor] of components) {
      for (const required of requirements.requires.get(descriptor.name) ?? []) {
        if (!alsoHeld(required) && !components.some(([staged]) => staged.name === required.name)) {
          return [descriptor.name, required.name]
        }
      }
    }
    return undefined
  }

  /**
   * World adapter used by deferred commands.
   */
  const commandWorld: Command.InternalWorld = {
    spawnEntity(id, components) {
      if (!requirements.empty) {
        const missing = missingIn(components, () => false)
        if (missing !== undefined) {
          debug?.violateRequirement("spawn", id, missing)
          return false
        }
      }
      if (debug !== undefined) {
        for (let i = 0; i < components.length; i++) debug.noteCommand("spawns", components[i]![0].name)
        debug.watchAppliedValues(components)
      }
      world_spawnEntity(world, id, components)
      return true
    },
    destroyEntity(id) {
      if (debug !== undefined) {
        if (world_isLive(world, id)) world_forEachHeld(world, id, (ordinal) => debug!.noteCommand("despawns", world.descriptors[ordinal]!.name))
      }
      world_destroyEntity(world, id)
    },
    assignEntityScope(id, scope) {
      world_assignEntityScope(world, id, scope.key)
    },
    destroyEntityScope(scope) {
      if (debug !== undefined) debug.noteCommand("despawnsScope", scope.name)
      world_destroyEntityScope(world, scope.key)
    },
    removeComponents(id, descriptors) {
      if (!requirements.empty && world_isLive(world, id)) {
        const held = holds(id)
        for (const descriptor of descriptors) {
          for (const requirer of requirements.requiredBy.get(descriptor.name) ?? []) {
            if (held(requirer) && !descriptors.some((removed) => removed.name === requirer.name)) {
              debug?.violateRequirement("remove", id, [requirer.name, descriptor.name])
              return
            }
          }
        }
      }
      if (debug !== undefined) {
        for (let i = 0; i < descriptors.length; i++) debug.noteCommand("removes", descriptors[i]!.name)
      }
      world_removeComponents(world, id, descriptors)
    },
    insertComponents(id, entries) {
      if (!requirements.empty && world_isLive(world, id)) {
        const missing = missingIn(entries, holds(id))
        if (missing !== undefined) {
          debug?.violateRequirement("insert", id, missing)
          return
        }
      }
      if (debug !== undefined) {
        for (let i = 0; i < entries.length; i++) debug.noteCommand("inserts", entries[i]![0].name)
        if (world_isLive(world, id)) debug.watchAppliedValues(entries)
      }
      world_insertComponents(world, id, entries)
    },
    reportStaleTarget(command, id) {
      debug?.reportStaleTarget(command, id)
    },
    tryRelate(id, relation, target) {
      if (debug !== undefined) {
        debug.noteRelationMutation(relation)
        debug.noteCommand("relates", relation.name)
      }
      const result = world_tryRelate(world, id, relation, target)
      if (!result.ok) {
        appendRelationFailure(relation, "relate", id, target, result.error)
      }
      return result
    },
    unrelate(id, relation) {
      if (debug !== undefined) debug.noteCommand("relates", relation.name)
      world_unrelate(world, id, relation)
    },
    reorderChildren(id, relation, children) {
      if (debug !== undefined) {
        debug.noteRelationMutation(relation)
        debug.noteCommand("relates", relation.name)
      }
      const result = world_reorderChildren(world, id, relation, children.map((child) => child))
      if (!result.ok) {
        const targetId = result.error._tag === "MissingChildEntity"
          || result.error._tag === "DuplicateChild"
          || result.error._tag === "ChildNotRelatedToParent"
          ? result.error.childId
          : id
        appendRelationFailure(relation, "reorderChildren", id, targetId, result.error)
      }
      return result
    }
  }

  const entityId = (id: number): Entity.EntityId<Root> => world_entityIdOf(id)

  /**
   * Change-detection state of one system (or inspector): `since` is the tick
   * of its previous completed run, which `added`/`changed` filters and
   * removed/despawned reads compare against.
   *
   * Stream reads (events, transition events, relation failures) use their own
   * cursor, because a system skipped by its run conditions discards the
   * messages published meanwhile but keeps its change-detection position.
   */
  const relatedTarget = (
    target: Entity.EntityId<Root>,
    relation: Relation.Relation.Any
  ): Result.Result<Entity.EntityId<Root>, Relation.Relation.LookupError> => {
    if (!world_isLive(world, target)) {
      return Result.failure(RelationErrors.missingEntityError(target))
    }
    const targetId = world_relationTarget(world, relation, target)
    if (targetId === undefined) {
      return Result.failure(RelationErrors.missingRelationError(target, relation.name))
    }
    return Result.success(entityId(targetId))
  }

  const makeLookup = (): LookupApi<Root, any> => {
    // Ids only: `Entity.IdArg` only narrows compile-time error messages.
    const lookup = {
    related: relatedTarget,
    relatedSources(target: Entity.EntityId<Root>, relation: Relation.Relation.Any) {
      if (!world_isLive(world, target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      return Result.success(world_relatedSourceIds(world, relation, target).map(entityId))
    },
    ancestors(target: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy) {
      if (!world_isLive(world, target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      const ancestors: Array<Entity.EntityId<Root>> = []
      let current = world_relationTarget(world, relation, target)
      while (current !== undefined) {
        ancestors.push(entityId(current))
        current = world_relationTarget(world, relation, current)
      }
      return Result.success(ancestors)
    },
    descendants(target: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy, options?: { readonly order?: "breadth" | "depth" }) {
      if (!world_isLive(world, target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      const sourcesMap = world_relatedSourcesMap(world, relation)
      if (sourcesMap === undefined) return Result.success([])
      const rootChildren = sourcesMap.get(target)
      if (rootChildren === undefined || rootChildren.length === 0) return Result.success([])
      const descendants: Array<Entity.EntityId<Root>> = []
      if (options?.order === "breadth") {
        const pending = rootChildren.slice()
        for (let index = 0; index < pending.length; index++) {
          const nextId = pending[index]!
          descendants.push(nextId as Entity.EntityId<Root>)
          // A loop, not `push(...children)`: a spread passes each child as an argument, which overflows the stack past ~100k.
          const children = sourcesMap.get(nextId)
          if (children !== undefined) {
            for (let child = 0; child < children.length; child++) pending.push(children[child]!)
          }
        }
      } else {
        const pending: Array<number> = new Array(rootChildren.length)
        for (let i = 0, j = rootChildren.length - 1; j >= 0; i++, j--) pending[i] = rootChildren[j]!
        while (pending.length > 0) {
          const nextId = pending.pop()!
          descendants.push(nextId as Entity.EntityId<Root>)
          const children = sourcesMap.get(nextId)
          if (children !== undefined) {
            for (let index = children.length - 1; index >= 0; index--) {
              pending.push(children[index]!)
            }
          }
        }
      }
      return Result.success(descendants)
    },
    root(target: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy) {
      if (!world_isLive(world, target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      let current: number = target
      let parentId = world_relationTarget(world, relation, current)
      while (parentId !== undefined) {
        current = parentId
        parentId = world_relationTarget(world, relation, current)
      }
      return Result.success(entityId(current))
    }
  }
    return lookup as unknown as LookupApi<Root, any>
  }

  class QueryHandle<Q extends Query.Query.Any<Root>> {
    readonly query: Q
    readonly reader: ReaderState
    readonly lookup: LookupApi<Root, any>
    readonly bound: ReturnType<typeof queries.bindQuery>
    readonly queried: { accessed: boolean }

    constructor(
      query: Q,
      reader: ReaderState,
      lookup: LookupApi<Root, any>,
      queried: { accessed: boolean }
    ) {
      this.query = query
      this.bound = queries.bindQuery(query)
      this.reader = reader
      this.lookup = lookup
      this.queried = queried
    }

    each(): ReadonlyArray<QueryBatch<Q>> {
      this.queried.accessed = true
      return this.bound.each(this.reader.since, this.reader.reverts) as unknown as ReadonlyArray<QueryBatch<Q>>
    }

    eachById(visit: (batch: QueryBatch<Q>, index: number, stop: () => void) => void): void {
      this.queried.accessed = true
      this.bound.eachById(
        this.reader.since,
        this.reader.reverts,
        visit as unknown as (batch: Record<string, unknown>, index: number, stop: () => void) => void
      )
    }

    count(): number {
      return this.bound.count(this.reader.since, this.reader.reverts)
    }

    read(target: Entity.EntityId<Query.Query.Root<Q>>, slot: string) {
      return this.bound.read(target, slot)
    }

    write(target: Entity.EntityId<Query.Query.Root<Q>>, slot: string, value: unknown) {
      this.bound.write(target, slot, value)
    }

    update(target: Entity.EntityId<Query.Query.Root<Q>>, slot: string, fnOrChange: unknown) {
      return this.bound.update(target, slot, fnOrChange)
    }

    transition(
      target: Entity.EntityId<Query.Query.Root<Q>>,
      slot: string,
      move: { readonly from: string; readonly to: string; readonly data?: object }
    ) {
      return this.bound.transition(target, slot, move)
    }

    setRaw(target: Entity.EntityId<Query.Query.Root<Q>>, slot: string, raw: unknown) {
      return this.bound.setRaw(target, slot, raw)
    }

    updateRaw(target: Entity.EntityId<Query.Query.Root<Q>>, slot: string, fn: (current: unknown) => unknown) {
      return this.bound.updateRaw(target, slot, fn)
    }

    get(target: Entity.EntityId<Query.Query.Root<Q>> | Entity.Handle<Root, any>) {
      this.queried.accessed = true
      return this.bound.get(target, this.reader.since, this.reader.reverts) as unknown as Result.Result<QueryMatch<Q>, Query.Query.LookupError>
    }

    private matching(ids: ReadonlyArray<Entity.EntityId<Root>>): Array<QueryMatch<Q>> {
      const matches: Array<QueryMatch<Q>> = []
      for (let i = 0; i < ids.length; i++) {
        const resolved = this.bound.get(ids[i]!, this.reader.since, this.reader.reverts)
        if (resolved.ok) matches.push(resolved.value as unknown as QueryMatch<Q>)
      }
      return matches
    }

    children(target: Entity.EntityId<Query.Query.Root<Q>>, relation: Relation.Relation.Any) {
      this.queried.accessed = true
      if (!world_isLive(world, target)) return Result.failure(RelationErrors.missingEntityError(target))
      return Result.success(this.matching(world_relatedSourceIds(world, relation, target).map(entityId)))
    }

    descendants(target: Entity.EntityId<Query.Query.Root<Q>>, relation: Relation.Relation.Hierarchy, options?: { readonly order?: "depth" | "breadth" }) {
      this.queried.accessed = true
      const ids = this.lookup.descendants(target, relation as never, options)
      return ids.ok ? Result.success(this.matching(ids.value)) : ids
    }

    single() {
      this.queried.accessed = true
      return this.bound.single(this.reader.since, this.reader.reverts) as unknown as Result.Result<QueryMatch<Q>, Query.Query.SingleError>
    }

    singleOptional() {
      this.queried.accessed = true
      return this.bound.singleOptional(this.reader.since, this.reader.reverts) as unknown as Result.Result<QueryMatch<Q> | undefined, Query.Query.MultipleEntitiesError>
    }

    rows(): Array<QueryRow<Q>> {
      return queries.rows(this.query, this.reader.since, this.reader.reverts) as unknown as Array<QueryRow<Q>>
    }
  }

  const makeQueryHandle = <Q extends Query.Query.Any<Root>>(
    query: Q,
    reader: ReaderState,
    lookup: LookupApi<Root, any>,
    queried: { accessed: boolean }
  ): QueryIteration<Q> & QueryLookups<Q, any> =>
    new QueryHandle(query, reader, lookup, queried) as unknown as QueryIteration<Q> & QueryLookups<Q, any>

  /**
   * Journal for the running system's queued machine writes and emitted events.
   * Resource and committed-machine writes use flat indexed journals
   * (`resourceStore` and `machineDirty`); component writes are journaled by the
   * world.
   */
  const absentValue = Symbol("ritmo/absent-value")
  const machineOriginals = new Map<symbol, { value: unknown; skipIfSame: boolean } | typeof absentValue>()
  const eventSlots = new Map<symbol, EventSlot>()
  const dirtyEventSlots: Array<EventSlot> = []
  let dirtyEventCount = 0
  const eventSlotOf = (key: symbol): EventSlot => {
    let slot = eventSlots.get(key)
    if (slot === undefined) {
      slot = { key, batch: undefined }
      eventSlots.set(key, slot)
    }
    return slot
  }

  /**
   * The open phase, or `undefined`. A transition's exit phase (the exit
   * schedules of the sub-states it ends and of the state it leaves, then its
   * `onTransition` schedules) commits or rolls back as one: when one of its
   * systems fails, the writes, events, queued next states, queued commands,
   * and stream positions of the systems that ran before it are undone too, so
   * the retry at a later marker starts from the same state.
   */
  interface Phase {
    readonly tick: number
    readonly commands: number
    readonly origins: number
    readonly resources: Map<number, readonly [present: number, value: unknown]>
    readonly resourceChangedAt: Map<number, number>
    readonly machines: Map<symbol, { value: unknown; skipIfSame: boolean } | typeof absentValue>
    readonly committedMachines: Map<number, unknown>
    readonly readers: Map<ReaderState, readonly [since: number, lastRun: number, streamSince: number, streamLastRun: number, reverts: Reverts | undefined]>
  }
  let phase: Phase | undefined

  /** Keeps a reader's position from before the phase, the first time the phase moves it. */
  const journalReader = (reader: ReaderState): void => {
    if (phase !== undefined && !phase.readers.has(reader)) {
      phase.readers.set(reader, [reader.since, reader.lastRun, reader.streamSince, reader.streamLastRun, reader.reverts])
    }
  }

  const journalMachine = (key: symbol): void => {
    if (!machineOriginals.has(key)) {
      machineOriginals.set(key, pendingMachines.get(key) ?? absentValue)
    }
  }

  // A compiled system without queries or commands cannot access component
  // pages. Resource, stream and machine journals are still independent.
  const beginSystemTransaction = (components = true): void => {
    if (components) world_beginTransaction(world)
    resourceStore.txId += 1
    resourceStore.dirtyCount = 0
    machineDirtyCount = 0
  }

  const commitSystemTransaction = (components = true): void => {
    if (components) world_commitTransaction(world)
    const rDirty = resourceStore.dirtyCount
    if (rDirty > 0) {
      const dirty = resourceStore.dirty
      if (phase !== undefined) {
        const pRes = phase.resources
        for (let i = 0; i < rDirty; i++) {
          const slot = dirty[i]!
          if (!pRes.has(slot)) {
            pRes.set(slot, [resourceStore.originalPresent[slot]!, Cells.readOriginalSlotValue(resourceStore, slot)])
          }
        }
      }
      if (anyWatchedResource) {
        const nowTick = world.tick
        for (let i = 0; i < rDirty; i++) {
          const slot = dirty[i]!
          if (watchedResourceSlots[slot] === 0) continue
          const hadBefore = resourceStore.originalPresent[slot] !== 0
          const before = hadBefore ? Cells.readOriginalSlotValue(resourceStore, slot) : undefined
          if (!hadBefore || !sameValue(before, Cells.readSlotValue(resourceStore, slot))) {
            if (phase !== undefined && !phase.resourceChangedAt.has(slot)) phase.resourceChangedAt.set(slot, resourceChangedAt[slot]!)
            resourceChangedAt[slot] = nowTick
          }
        }
      }
      resourceStore.dirtyCount = 0
    }
    if (machineDirtyCount > 0) {
      if (phase !== undefined) {
        const pMac = phase.committedMachines
        for (let i = 0; i < machineDirtyCount; i++) {
          const slot = machineDirty[i]!
          if (!pMac.has(slot)) pMac.set(slot, committedMachineOriginals[slot])
        }
      }
      machineDirtyCount = 0
    }
    if (machineOriginals.size > 0) {
      if (phase !== undefined) {
        for (const [key, before] of machineOriginals) {
          if (!phase.machines.has(key)) phase.machines.set(key, before)
        }
      }
      machineOriginals.clear()
    }
    if (dirtyEventCount > 0) {
      const published = world_advanceTick(world)
      for (let i = 0; i < dirtyEventCount; i++) {
        const slot = dirtyEventSlots[i]!
        events.append(slot.key, published, slot.batch!)
        slot.batch = undefined
      }
      dirtyEventCount = 0
    }
  }

  const rollbackSystemTransaction = (components = true): void => {
    if (components) world_rollbackTransaction(world)
    const rDirty = resourceStore.dirtyCount
    if (rDirty > 0) {
      const dirty = resourceStore.dirty
      for (let i = 0; i < rDirty; i++) {
        const slot = dirty[i]!
        resourceStore.savedIn[slot] = 0
        resourceStore.numericTx[slot] = 0
        if (resourceStore.originalPresent[slot] === 0) {
          resourceStore.present[slot] = 0
          resourceStore.values[slot] = undefined
        } else {
          Cells.writeSlotDirect(resourceStore, slot, Cells.readOriginalSlotValue(resourceStore, slot))
        }
      }
      resourceStore.dirtyCount = 0
    }
    if (machineDirtyCount > 0) {
      for (let i = 0; i < machineDirtyCount; i++) {
        const slot = machineDirty[i]!
        machineSavedIn[slot] = 0
        machineCurrent[slot] = committedMachineOriginals[slot]
      }
      machineDirtyCount = 0
    }
    if (machineOriginals.size > 0) {
      for (const [key, value] of machineOriginals) {
        if (value === absentValue) {
          pendingMachines.delete(key)
        } else {
          pendingMachines.set(key, value)
        }
      }
      machineOriginals.clear()
    }
    if (dirtyEventCount > 0) {
      for (let i = 0; i < dirtyEventCount; i++) {
        dirtyEventSlots[i]!.batch = undefined
      }
      dirtyEventCount = 0
    }
  }

  /**
   * Runs `run` as one phase: on failure, or a thrown defect, everything the
   * systems in it committed is undone.
   */
  const runAsPhase = (run: () => Result.Result<void, SystemFailure>): Result.Result<void, SystemFailure> => {
    const opened: Phase = {
      tick: world.tick,
      commands: pendingCommands.length,
      origins: debug?.onPhaseBegin() ?? 0,
      resources: new Map(),
      resourceChangedAt: new Map(),
      machines: new Map(),
      committedMachines: new Map(),
      readers: new Map()
    }
    phase = opened
    world_beginPhase(world)
    let result: Result.Result<void, SystemFailure> | undefined
    try {
      result = run()
    } finally {
      phase = undefined
      if (result?.ok === true) {
        world_clearPhase(world)
      } else {
        world_rollbackPhase(world)
        if (debug !== undefined) debug.onPhaseRollback(opened, opened.origins)
        for (const [slot, [present, value]] of opened.resources) {
          if (present === 0) {
            resourceStore.present[slot] = 0
            resourceStore.numericTx[slot] = 0
            resourceStore.values[slot] = undefined
          } else {
            Cells.writeSlotDirect(resourceStore, slot, value)
          }
        }
        for (const [key, value] of opened.machines) {
          if (value === absentValue) pendingMachines.delete(key)
          else pendingMachines.set(key, value)
        }
        for (const [slot, value] of opened.committedMachines) {
          machineCurrent[slot] = value
        }
        for (const [slot, tickVal] of opened.resourceChangedAt) {
          resourceChangedAt[slot] = tickVal
        }
        for (const [reader, [since, lastRun, streamSince, streamLastRun, reverts]] of opened.readers) {
          reader.since = since
          reader.lastRun = lastRun
          reader.streamSince = streamSince
          reader.streamLastRun = streamLastRun
          reader.reverts = reverts
        }
        events.retract(opened.tick)
        pendingCommands.truncate(opened.commands)
      }
    }
    return result
  }

  const makeResourceReadView = (descriptor: Descriptor<"resource", string, any>) => {
    const slot = resourceSlotByKey.get(descriptor.key)!
    return Cells.slotRead(resourceStore, slot)
  }

  const makeResourceWriteView = (descriptor: Descriptor<"resource", string, any>) => {
    const slot = resourceSlotByKey.get(descriptor.key)!
    return Cells.slotWrite(
      resourceStore,
      slot,
      watchWrite !== undefined && world.freezeValue !== undefined
        ? { subject: descriptor.name, watch: watchWrite, freeze: world.freezeValue }
        : undefined,
      constructionOf(descriptor)
    )
  }

  const makeResourceChangedView = (descriptor: Descriptor<"resource", string, any>, reader: ReaderState): ResourceChangedView<unknown> => {
    const slot = resourceSlotByKey.get(descriptor.key)!
    watchedResourceSlots[slot] = 1
    anyWatchedResource = true
    const read = Cells.slotRead(resourceStore, slot)
    return {
      get: () => read.get(),
      // `since` is the previous completed run; 0 before the first one.
      changed: () => reader.since === 0 || resourceChangedAt[slot]! > reader.since || reader.reverts?.resources.has(slot) === true
    }
  }

  const makeEventReadView = <T>(descriptorKey: symbol, reader: ReaderState): EventReadView<T> => ({
    all() {
      return events.since(descriptorKey, reader.streamSince) as ReadonlyArray<ReadonlyValue<T>>
    },
    lagged() {
      return events.lagged(descriptorKey, reader.streamSince, reader.registeredAt)
    }
  })

  const makeEventWriteView = <T>(descriptorKey: symbol): EventWriteView<T> => {
    const slot = eventSlotOf(descriptorKey)
    return {
      emit(value) {
        if (debug !== undefined) debug.freeze(value)
        const batch = slot.batch
        if (batch !== undefined) {
          batch.push(value)
        } else {
          slot.batch = [value]
          dirtyEventSlots[dirtyEventCount++] = slot
        }
      }
    }
  }

  const makeTransitionEventReadView = <M extends Machine.StateMachine.Any>(
    stateMachine: M,
    reader: ReaderState
  ): TransitionEventReadView<M> => ({
    all() {
      return transitionEvents.since(stateMachine.key, reader.streamSince)
    },
    lagged() {
      return transitionEvents.lagged(stateMachine.key, reader.streamSince, reader.registeredAt)
    }
  })

  const makeRemovedReadView = (descriptor: Descriptor<"component", string, any>, reader: ReaderState): RemovedReadView<Root> => {
    const ordinal = world_ordinalOf(world, descriptor)
    return {
      all() {
        const logged = world_removedSince(world, ordinal, reader.since)
        const reverted = reader.reverts?.removed.get(ordinal)
        if (reverted === undefined) return logged.map(entityId)
        // A rewind's removals count only for what is still without the component.
        const ids = [...logged]
        const seen = new Set(logged)
        for (const id of [...reverted].sort((left, right) => left - right)) {
          if (seen.has(id) || world_has(world, id, ordinal)) continue
          seen.add(id)
          ids.push(id)
        }
        return ids.map(entityId)
      },
      lagged() {
        return world_removedLagged(world, ordinal, reader.since, reader.registeredAt)
      }
    }
  }

  const makeDespawnedReadView = (reader: ReaderState): DespawnedReadView<Root> => ({
    all() {
      const logged = world_despawnedSince(world, reader.since)
      const reverted = reader.reverts?.despawned
      if (reverted === undefined) return logged.map(entityId)
      // A rewind's despawns count only for entities that are still gone.
      const ids = [...logged]
      const seen = new Set(logged)
      for (const id of [...reverted].sort((left, right) => left - right)) {
        if (seen.has(id) || world_isLive(world, id)) continue
        seen.add(id)
        ids.push(id)
      }
      return ids.map(entityId)
    },
    lagged() {
      return world_despawnedLagged(world, reader.since, reader.registeredAt)
    }
  })

  const makeRelationFailureReadView = <R extends Relation.Relation.Any>(
    relation: R,
    reader: ReaderState
  ): RelationFailureReadView<R, Root> => ({
    all() {
      return relationFailures.since(relation.key, reader.streamSince) as unknown as ReadonlyArray<Relation.Relation.MutationFailure<R, Root>>
    },
    lagged() {
      return relationFailures.lagged(relation.key, reader.streamSince, reader.registeredAt)
    }
  })

  const makeDroppedRelationReadView = <R extends Relation.Relation.Any>(
    relation: R,
    reader: ReaderState
  ): DroppedRelationReadView<R, Root> => ({
    all() {
      return droppedRelations.since(relation.key, reader.streamSince) as unknown as ReadonlyArray<Relation.Relation.Dropped<R, Root>>
    },
    lagged() {
      return droppedRelations.lagged(relation.key, reader.streamSince, reader.registeredAt)
    }
  })

  const makeMachineReadView = <M extends Machine.StateMachine.Any>(stateMachine: M): MachineReadView<M> => {
    const slot = ensureMachineSlot(stateMachine)
    return {
      get: () => machineCurrent[slot] as ReadonlyValue<Machine.CurrentValue<M>>,
      is: (state) => {
        const value = machineCurrent[slot]
        return value !== undefined && (value as { readonly _tag: string })._tag === state
      }
    }
  }

  const makeMachineUpdateView = <M extends Machine.StateMachine.Any>(stateMachine: M): MachineUpdateView<M> => {
    const slot = ensureMachineSlot(stateMachine)
    return {
      get: () => machineCurrent[slot] as ReadonlyValue<Machine.CurrentValue<M>>,
      is: (state) => {
        const value = machineCurrent[slot]
        return value !== undefined && (value as { readonly _tag: string })._tag === state
      },
      update(change: { readonly state: string; readonly data: (current: never) => object }) {
        const current = machineCurrent[slot] as { readonly _tag: string } | undefined
        if (current === undefined) return subStateInactive(stateMachine)
        if (current._tag !== change.state) {
          return Result.failure({ _tag: "MachineStateMismatch", machine: stateMachine.name, expected: change.state, actual: current._tag })
        }
        const next = Object.assign({ _tag: current._tag }, change.data(current as never))
        if (debug !== undefined) debug.freeze(next)
        const tx = resourceStore.txId
        if (machineSavedIn[slot] !== tx) {
          machineSavedIn[slot] = tx
          committedMachineOriginals[slot] = current
          machineDirty[machineDirtyCount++] = slot
        }
        machineCurrent[slot] = next
        return succeeded
      }
    } as MachineUpdateView<M>
  }

  /** The failure of a write to a sub-state while its parent is in another state. */
  const subStateInactive = (stateMachine: Machine.StateMachine.Any): Result.Result<never, Machine.SubStateInactiveError> =>
    Result.failure({
      _tag: "SubStateInactive",
      machine: stateMachine.name,
      parent: stateMachine.within!.machine.name,
      requires: stateMachine.within!.state
    })

  /**
   * Queues a next value; a sub-state whose parent is in another state queues
   * nothing and fails. With `from` (a `transition`), the marker commits the
   * value only while the machine is still in that state.
   */
  const queueMachine = <M extends Machine.StateMachine.Any>(stateMachine: M, value: unknown, skipIfSame: boolean, from?: string): Machine.SetResult<M> => {
    const within = stateMachine.within
    if (within !== undefined && !hasMachine(stateMachine.key)) {
      return subStateInactive(stateMachine) as Machine.SetResult<M>
    }
    journalMachine(stateMachine.key)
    value = sharedValue(stateMachine, value)
    const previous = pendingMachines.get(stateMachine.key)
    const first = previous === undefined ? undefined : previous.first ?? previous
    if (debug !== undefined) {
      const by = debug.onNextStateQueued(stateMachine, previous, value)
      pendingMachines.set(stateMachine.key, { value, skipIfSame, by, ...(from === undefined ? {} : { from }), ...(first === undefined ? {} : { first }) })
    } else {
      pendingMachines.set(stateMachine.key, { value, skipIfSame, ...(from === undefined ? {} : { from }), ...(first === undefined ? {} : { first }) })
    }
    return (within === undefined ? undefined : succeeded) as Machine.SetResult<M>
  }

  const makeNextMachineWriteView = <M extends Machine.StateMachine.Any>(stateMachine: M): NextMachineWriteView<M> => {
    const slot = ensureMachineSlot(stateMachine)
    return {
      getPending: () => pendingMachines.get(stateMachine.key)?.value as ReadonlyValue<Machine.StateOf<M>> | undefined,
      // Typed as a message, not a function, for a machine that declares
      // `transitions` (`UncheckedMachineWrite`): game code cannot call these.
      set: ((value: unknown) => queueMachine(stateMachine, value, false)) as unknown as NextMachineWriteView<M>["set"],
      setIfChanged: ((value: unknown) => queueMachine(stateMachine, value, true)) as unknown as NextMachineWriteView<M>["setIfChanged"],
      transition(move: { readonly from: string; readonly to: string; readonly data?: object }) {
        const current = machineCurrent[slot] as { readonly _tag: string } | undefined
        if (current === undefined) return subStateInactive(stateMachine) as Machine.CompareAndSetResult<M>
        if (current._tag !== move.from) {
          return Result.failure({ _tag: "MachineStateMismatch", machine: stateMachine.name, expected: move.from, actual: current._tag })
        }
        queueMachine(stateMachine, move.data === undefined ? { _tag: move.to } : { _tag: move.to, ...move.data }, false, move.from)
        return succeeded
      },
      cancelPending() {
        journalMachine(stateMachine.key)
        pendingMachines.delete(stateMachine.key)
      }
    }
  }

  const makeTransitionReadView = <M extends Machine.StateMachine.Any>(stateMachine: M): TransitionReadView<M> => ({
    get: () => activeTransitions.get(stateMachine.key)
  })

  type CompiledCondition =
    | { readonly kind: "alwaysTrue"; readonly raw: Machine.Condition }
    | { readonly kind: "alwaysFalse"; readonly raw: Machine.Condition }
    | { readonly kind: "inState"; readonly slot: number; readonly state: string; readonly raw: Machine.Condition }
    | { readonly kind: "stateChanged"; readonly key: symbol; readonly raw: Machine.Condition }
    | { readonly kind: "not"; readonly inner: CompiledCondition; readonly raw: Machine.Condition }
    | { readonly kind: "and"; readonly items: ReadonlyArray<CompiledCondition>; readonly raw: Machine.Condition }
    | { readonly kind: "or"; readonly items: ReadonlyArray<CompiledCondition>; readonly raw: Machine.Condition }
    | { readonly kind: "check"; readonly projection: Inspector.InspectorDefinition<any, boolean>; readonly raw: Machine.Condition }

  const compileCondition = (condition: Machine.Condition): CompiledCondition => {
    switch (condition.kind) {
      case "inState":
        return { kind: "inState", slot: ensureMachineSlot(condition.machine), state: condition.state, raw: condition }
      case "stateChanged":
        return { kind: "stateChanged", key: condition.machine.key, raw: condition }
      case "not": {
        const inner = compileCondition(condition.condition)
        if (inner.kind === "alwaysTrue") return { kind: "alwaysFalse", raw: condition }
        if (inner.kind === "alwaysFalse") return { kind: "alwaysTrue", raw: condition }
        return { kind: "not", inner, raw: condition }
      }
      case "and": {
        if (condition.conditions.length === 0) return { kind: "alwaysTrue", raw: condition }
        const items: Array<CompiledCondition> = []
        for (const c of condition.conditions) {
          const compiled = compileCondition(c)
          if (compiled.kind === "alwaysFalse") return { kind: "alwaysFalse", raw: condition }
          if (compiled.kind !== "alwaysTrue") items.push(compiled)
        }
        if (items.length === 0) return { kind: "alwaysTrue", raw: condition }
        return { kind: "and", items, raw: condition }
      }
      case "or": {
        if (condition.conditions.length === 0) return { kind: "alwaysFalse", raw: condition }
        const items: Array<CompiledCondition> = []
        for (const c of condition.conditions) {
          const compiled = compileCondition(c)
          if (compiled.kind === "alwaysTrue") return { kind: "alwaysTrue", raw: condition }
          if (compiled.kind !== "alwaysFalse") items.push(compiled)
        }
        if (items.length === 0) return { kind: "alwaysFalse", raw: condition }
        return { kind: "or", items, raw: condition }
      }
      case "check":
        return { kind: "check", projection: condition.projection as Inspector.InspectorDefinition<any, boolean>, raw: condition }
    }
  }

  const evaluateCompiledCondition = (condition: CompiledCondition): boolean => {
    switch (condition.kind) {
      case "alwaysTrue":
        return true
      case "alwaysFalse":
        return false
      case "inState": {
        const v = machineCurrent[condition.slot]
        return v !== undefined && (v as { readonly _tag: string })._tag === condition.state
      }
      case "stateChanged":
        return changedMachines.has(condition.key)
      case "not":
        return !evaluateCompiledCondition(condition.inner)
      case "and": {
        const items = condition.items
        for (let i = 0; i < items.length; i++) {
          if (!evaluateCompiledCondition(items[i]!)) return false
        }
        return true
      }
      case "or": {
        const items = condition.items
        for (let i = 0; i < items.length; i++) {
          if (evaluateCompiledCondition(items[i]!)) return true
        }
        return false
      }
      case "check": {
        // Read-only and cursor-free by construction: evaluating it never
        // advances the world tick or any reader position.
        const { context } = slotOf(condition.projection.system, false)
        world_beginRun(world)
        try {
          return condition.projection.read(context as never) === true
        } finally {
          world_endRun(world)
        }
      }
    }
  }

  const evaluateCondition = (condition: Machine.Condition): boolean =>
    evaluateCompiledCondition(compileCondition(condition))

  const mapRecord = <A, B>(record: Record<string, A>, f: (value: A) => B): Record<string, B> => {
    const result: Record<string, B> = {}
    for (const key in record) {
      result[key] = f(record[key]!)
    }
    return result
  }

  /**
   * A system's services, read from the runtime's service map on every access
   * rather than captured when the context is built (on the system's first
   * run): a tool that swaps a service later, like the devtools replay
   * recorder wrapping a `snapshot()` source, reaches systems that already ran.
   */
  const liveServices = (spec: Record<string, { readonly descriptor: Descriptor.Any }>): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    const map = providedServices as Record<string, unknown>
    for (const key in spec) {
      const name = spec[key]!.descriptor.name
      Object.defineProperty(result, key, { get: () => map[name], enumerable: true })
    }
    return result
  }

  /**
   * Derives the runtime system context from the explicit system spec.
   *
   * The spec is the source of truth: the runtime materializes exactly the
   * views the implementation is allowed to see. Views read live storage, so
   * one context is built per system and reused for every run.
   */
  const makeContext = (
    system: SystemDefinition<any, any, any>,
    reader: ReaderState,
    queue: FastCommandQueue<S, Root>,
    queried: { accessed: boolean }
  ): SystemContext<any> => {
    const spec = system.spec
    const lookup = makeLookup()
    const paused = (spec.pauseWhile as ReadonlyArray<unknown>).length > 0
    /** On a debug runtime, records reads after a loss and calls of `lagged()`, for the `stream-loss-unread` lint. */
    const watch = <V extends { all(): unknown; lagged(): boolean }>(view: V, stream: string): V =>
      debug !== undefined ? debug.watchStreamLoss(view, system.name, stream, paused) : view
    const queryValues = Object.values(spec.queries as Record<string, Query.Query.Any<Root>>)
    for (let i = 0; i < queryValues.length; i++) queries.trackFilters(queryValues[i]!)
    const context = {
      local: (spec.local as (() => unknown) | undefined)?.(),
      // A filtered query hands out the same object; its type hides the lookups.
      queries: mapRecord(spec.queries as Record<string, Query.Query.Any<Root>>, (query) =>
        makeQueryHandle(query, reader, lookup, queried) as never),
      lookup,
      resources: mapRecord(spec.resources as Record<string, any>, (access) =>
        access.mode === "read"
          ? makeResourceReadView(access.descriptor)
          : access.mode === "changed"
            ? makeResourceChangedView(access.descriptor, reader)
            : makeResourceWriteView(access.descriptor)),
      events: mapRecord(spec.events as Record<string, any>, (access) =>
        access.mode === "read"
          ? watch(makeEventReadView(access.descriptor.key, reader), `events ${access.descriptor.name}`)
          : makeEventWriteView(access.descriptor.key)),
      machines: mapRecord(spec.machines as Record<string, any>, (access) =>
        access.mode === "update" ? makeMachineUpdateView(access.machine) : makeMachineReadView(access.machine)),
      nextMachines: mapRecord(spec.nextMachines as Record<string, any>, (access) => makeNextMachineWriteView(access.machine)),
      transitionEvents: mapRecord(spec.transitionEvents as Record<string, any>, (access) => watch(makeTransitionEventReadView(access.machine, reader), `transition events ${access.machine.name}`)),
      transitions: mapRecord(spec.transitions as Record<string, any>, (access) => makeTransitionReadView(access.machine)),
      removed: mapRecord(spec.removed as Record<string, any>, (access) => watch(makeRemovedReadView(access.descriptor, reader), `removed ${access.descriptor.name}`)),
      despawned: mapRecord(spec.despawned as Record<string, any>, () => watch(makeDespawnedReadView(reader), "despawned")),
      relationFailures: mapRecord(spec.relationFailures as Record<string, any>, (access) => watch(makeRelationFailureReadView(access.relation, reader), `relation failures ${access.relation.name}`)),
      droppedRelations: mapRecord(spec.droppedRelations as Record<string, any>, (access) => watch(makeDroppedRelationReadView(access.relation, reader), `dropped relations ${access.relation.name}`)),
      services: liveServices(spec.services as Record<string, { readonly descriptor: Descriptor.Any }>),
      commands: undefined as unknown
    }
    if (spec.commands !== undefined) {
      let commandSerial = 0
      let commands: ReturnType<typeof commandView<S, Root>>
      Object.defineProperty(context, "commands", {
        enumerable: true,
        get() {
          const serial = world.invocation.serial
          if (serial === 0) throw new Error("Use commands only in the system invocation that supplied them")
          if (commandSerial !== serial) {
            commandSerial = serial
            commands = commandView(queue, serial, world.invocation, (s) => world_isRunActive(world, s))
          }
          return commands
        }
      })
    }
    return context as SystemContext<any>
  }

  const slots = new WeakMap<SystemDefinition<any, any, any>, SystemSlot<S, Root>>()
  /** Bumped whenever `forgetSlot` drops a system slot, invalidating compiled schedule caches. */
  let slotEpoch = 0
  /** Every reader, for what a rewind changed for those outside the rewound schedule. */
  const allReaders = new Set<ReaderState>()
  /** Slots of systems with `local` state, rebuilt on `restore`. */
  const localSlots: Array<{ readonly slot: SystemSlot<S, Root>; readonly make: () => unknown }> = []

  /**
   * Systems hold stream and removed/despawned entries until they have read
   * them; inspectors are evaluated on demand, so they do not (and report
   * `lagged` instead).
   */
  const registerStreamReader = (system: SystemDefinition<any, any, any>, reader: ReaderState): void => {
    if (debug !== undefined) debug.registerStreamReader(system, reader)
    const spec = system.spec
    for (const access of Object.values(spec.events as Record<string, { readonly mode: string; readonly descriptor: Descriptor.Any }>)) {
      if (access.mode === "read") events.register(access.descriptor.key, reader)
    }
    for (const access of Object.values(spec.transitionEvents as Record<string, { readonly machine: Machine.StateMachine.Any }>)) {
      transitionEvents.register(access.machine.key, reader)
    }
    for (const access of Object.values(spec.relationFailures as Record<string, { readonly relation: Relation.Relation.Any }>)) {
      relationFailures.register(access.relation.key, reader)
    }
    for (const access of Object.values(spec.droppedRelations as Record<string, { readonly relation: Relation.Relation.Any }>)) {
      droppedRelations.register(access.relation.key, reader)
    }
    // Removed/despawned reads use the change-detection cursor, so a system
    // skipped by its run conditions keeps them, like `added`/`changed`.
    for (const access of Object.values(spec.removed as Record<string, { readonly descriptor: Descriptor<"component", string, any> }>)) {
      world_registerRemovedReader(world, world_ordinalOf(world, access.descriptor), reader)
    }
    if (Object.keys(spec.despawned).length > 0) world_registerDespawnedReader(world, reader)
  }

  /** Gated copies (`Schedule.when`) share the state of the system they copy. */
  const stateKey = (system: SystemDefinition<any, any, any>): SystemDefinition<any, any, any> => system.base ?? system

  const slotOf = (system: SystemDefinition<any, any, any>, holdsStreams: boolean): SystemSlot<S, Root> => {
    const key = stateKey(system)
    let slot = slots.get(key)
    if (!slot) {
      const reader: ReaderState = { since: 0, lastRun: 0, streamSince: 0, streamLastRun: 0, registeredAt: world.tick, reverts: undefined, rewindMark: 0 }
      const queried = { accessed: false }
      const queryValues = Object.values(system.spec.queries as Record<string, Query.Query.Any<Root>>)
      const isValidQueryTarget: (id: number) => boolean =
        queryValues.length === 0
          ? () => false
          : queryValues.length === 1
            ? (() => {
                const match0 = queries.bindMatcher(queryValues[0]!)
                return (id: number) => queried.accessed && match0(id)
              })()
            : (() => {
                const matchers = queryValues.map((q) => queries.bindMatcher(q))
                return (id: number) => {
                  if (!queried.accessed) return false
                  for (let i = 0; i < matchers.length; i++) {
                    if (matchers[i]!(id)) return true
                  }
                  return false
                }
              })()
      const commands = makeFastCommands<S, Root>(() => world_allocateEntity(world), isValidQueryTarget, debug?.freeze)
      slot = { context: makeContext(system, reader, commands, queried), commands, reader, queried }
      slots.set(key, slot)
      allReaders.add(reader)
      if (holdsStreams) registerStreamReader(system, slot.reader)
      const make = system.spec.local as (() => unknown) | undefined
      if (make !== undefined) localSlots.push({ slot, make })
    }
    return slot
  }

  /** Drops a system's slot, so its next run makes a fresh one, as on its first run. */
  const forgetSlot = (system: SystemDefinition<any, any, any>, reader: ReaderState): void => {
    slots.delete(system)
    slotEpoch += 1
    allReaders.delete(reader)
    debug?.unregisterStreamReader(reader)
    events.unregister(reader)
    transitionEvents.unregister(reader)
    relationFailures.unregister(reader)
    droppedRelations.unregister(reader)
    world_unregisterLifecycleReader(world, reader)
  }

  const succeeded = Result.success(undefined)

  const applyDeferred = (marker: Debug.DeferredEvent["marker"] = "applyDeferred"): void => {
    world_advanceTick(world)
    const count = pendingCommands.length
    if (count === 0) return
    // Swap buffers so `pendingCommands` is empty during execution with zero allocations.
    const batch = pendingCommands
    pendingCommands = applyingCommands
    applyingCommands = batch
    if (debug === undefined) {
      try {
        applyCommandBatchFast(
          commandWorld,
          world,
          batch,
          count,
          !requirements.empty,
          requirements.empty ? undefined : (components) => missingIn(components, () => false) === undefined
        )
      } finally {
        batch.clear()
      }
      return
    }
    debug.applyDeferredDebug(batch, count, marker)
  }

  const runTransitionSchedule = (
    schedule: Machine.StateMachine.AnyTransitionSchedule<S, Root>,
    snapshot: Machine.TransitionSnapshot
  ): Result.Result<void, SystemFailure> => {
    if (schedule.steps.some((step) => !Schedule.isSystemStep(step) && step.kind === "applyStateTransitions")) {
      throw new Error("Transition schedules cannot contain applyStateTransitions() steps")
    }
    activeTransitions.set(schedule.transition.machine.key, snapshot)
    try {
      return debug !== undefined
        ? debug.traceTransitionSchedule(schedule, () => runSteps(schedule))
        : runSteps(schedule)
    } finally {
      activeTransitions.delete(schedule.transition.machine.key)
    }
  }

  /**
   * Despawns the scopes whose trigger matches a committed transition: leaving
   * `snapshot.from` or entering `snapshot.to`. It runs right after the
   * commit, so `onExit` systems still saw the members and entities spawned by
   * `onEnter` survive. Members are the entities in the scope at that moment:
   * commands queued by `onExit` systems and not yet applied are not.
   */
  const despawnTriggeredScopes = (machineKey: symbol, snapshot: Machine.TransitionSnapshot): void => {
    const triggers = scopeTriggers.get(machineKey)
    if (triggers === undefined) return
    if (debug === undefined) {
      for (const { trigger, scope } of triggers) {
        const matches = trigger.phase === "exit" ? trigger.state === snapshot.from : trigger.state === snapshot.to
        if (!matches) continue
        commandWorld.destroyEntityScope(scope)
      }
      return
    }
    const applied: Array<Debug.AppliedCommand> = []
    for (const { trigger, scope } of triggers) {
      const matches = trigger.phase === "exit" ? trigger.state === snapshot.from : trigger.state === snapshot.to
      if (!matches) continue
      const origin = `${trigger.phase === "exit" ? "onExit" : "onEnter"}(${trigger.machine.name}=${String(trigger.state)})`
      debug.despawnScopeWithTrace(origin, scope, applied)
    }
    debug.emitDeferredScopeCommands(applied)
  }

  // A whole batch of identical setIfChanged requests has no observable
  // transitions. Only reference equality is safe to test ahead of order:
  // structural comparison could call user-defined property getters.
  let unchangedRequests = true
  const checkRequest = (request: PendingMachine, key: symbol): void => {
    if (!request.skipIfSame || request.from !== undefined || discardedPending.has(request)
      || !Object.is(getMachine(key), request.value)) unchangedRequests = false
  }

  /**
   * Applies queued commands, then queued machine transitions, running the
   * matching exit, transition, and enter schedules from the bundle.
   */
  const applyStateTransitions = (
    bundle?: Schedule.TransitionBundleDefinition<S, ReadonlyArray<Machine.StateMachine.AnyTransitionSchedule<S, Root>>, any, Root, any, any>
  ): Result.Result<void, SystemFailure> => {
    applyDeferred("applyStateTransitions")
    if (changedMachines.size > 0) changedMachines.clear()
    // Most frames request no transition: skip building and sorting the queue.
    if (pendingMachines.size === 0) return succeeded
    if (debug === undefined || !debug.isTracing()) {
      unchangedRequests = true
      pendingMachines.forEach(checkRequest)
      if (unchangedRequests) {
        pendingMachines.clear()
        return succeeded
      }
    }
    const scheduledTransitions = Array.from(pendingMachines.entries())
      .sort(([leftKey], [rightKey]) =>
        (machineDefinitionOrder.get(leftKey) ?? Number.MAX_SAFE_INTEGER)
        - (machineDefinitionOrder.get(rightKey) ?? Number.MAX_SAFE_INTEGER)
      )

    const schedules = bundle?.entries ?? []
    for (const [machineKey, scheduled] of scheduledTransitions) {
      if (discardedPending.has(scheduled)) {
        // Discarded earlier in this marker: its parent left the state it exists in.
        continue
      }
      // A transition schedule earlier in this marker may have cancelled this
      // request (`cancelPending`): it is not applied.
      const queued = pendingMachines.get(machineKey)
      if (queued === undefined) continue
      // It may also have queued a newer value for this machine. One queued
      // over this request (a plain `set`) waits for the next marker; one
      // queued after a `cancelPending()` started a new run of requests, and
      // the first of that run takes the cancelled request's place here.
      const pending = (queued.first ?? queued) === (scheduled.first ?? scheduled) ? scheduled : queued.first ?? queued
      if (queued === pending) pendingMachines.delete(machineKey)
      /** Keeps this request queued after a failure, unless a newer one replaced it. */
      const requeue = () => {
        if (!pendingMachines.has(machineKey)) pendingMachines.set(machineKey, pending)
      }
      const current = getMachine(machineKey)
      if (current === undefined) {
        continue
      }
      if (pending.from !== undefined && stateOf(current) !== pending.from) {
        if (debug !== undefined && debug.isTracing()) debug.traceTransition(machineKey, { from: stateOf(current)!, to: stateOf(pending.value)! }, "stale")
        continue
      }
      if (pending.skipIfSame && sameValue(current, pending.value)) {
        if (debug !== undefined && debug.isTracing()) debug.traceTransition(machineKey, { from: stateOf(current)!, to: stateOf(current)! }, "unchanged")
        continue
      }

      const snapshot: Machine.TransitionSnapshot = {
        from: stateOf(current)!,
        to: stateOf(pending.value)!
      }

      // Sub-states that exist in the state being left exit first, deepest
      // first: their exit schedules run before the parent's, while they
      // still have their values, and they lose them at the parent's commit.
      // The exit phase is one transaction: a failure undoes all of it, and
      // the transition stays queued for a later attempt.
      const leaving = activeSubStatesIn(machineKey, snapshot.from)
      const exited = runAsPhase(() => {
        for (const sub of leaving) {
          const state = stateOf(getMachine(sub.key))
          const result = runPhase(sub.key, "exit", state, { from: state, to: undefined } as unknown as Machine.TransitionSnapshot, schedules)
          if (!result.ok) return result
        }
        const left = runPhase(machineKey, "exit", snapshot.from, snapshot, schedules)
        if (!left.ok) return left
        for (const schedule of schedules) {
          const transition = schedule.transition
          if (
            transition.phase === "transition"
            && transition.machine.key === machineKey
            && transition.from === snapshot.from
            && transition.to === snapshot.to
          ) {
            const result = runTransitionSchedule(schedule, snapshot)
            if (!result.ok) return result
          }
        }
        return succeeded
      })
      if (!exited.ok) {
        requeue()
        if (debug !== undefined && debug.isTracing()) debug.traceTransition(machineKey, snapshot, "failed")
        return exited
      }

      for (const sub of leaving) commitMachine(sub.key, getMachine(sub.key), undefined)
      commitMachine(machineKey, current, pending.value)
      // Sub-states that exist in the entered state enter their value together
      // with the parent, parents first, before any onEnter schedule runs: a
      // failing onEnter cannot leave them without a value, and their scope
      // triggers fire before what the onEnter schedules spawn.
      const entered = commitSubStates(machineKey, snapshot.to)

      // Each enter schedule runs even when one before it failed: the state is
      // committed, and a failing setup must not skip the rest of it. The
      // marker then stops with the first failure.
      const enteredState = runEnters(machineKey, snapshot.to, snapshot, schedules)
      const enteredSubStates = runSubStateEnters(entered, schedules)
      if (!enteredState.ok) return enteredState
      if (!enteredSubStates.ok) return enteredSubStates
    }
    return succeeded
  }

  /**
   * Commits one machine's value (`undefined` for a sub-state that stops
   * existing): records the change and its transition event, traces it, and
   * despawns the scopes it triggers.
   */
  const commitMachine = (machineKey: symbol, from: unknown, to: unknown): void => {
    const snapshot = { from: stateOf(from), to: stateOf(to) } as unknown as Machine.TransitionSnapshot
    if (from !== undefined) previousMachines.set(machineKey, from)
    if (to === undefined) {
      deleteMachine(machineKey)
      const discarded = pendingMachines.get(machineKey)
      if (discarded !== undefined) discardedPending.add(discarded)
      pendingMachines.delete(machineKey)
    } else {
      setMachine(machineKey, to)
    }
    changedMachines.add(machineKey)
    transitionEvents.append(machineKey, world_advanceTick(world), [snapshot])
    if (debug !== undefined && debug.isTracing()) debug.traceTransition(machineKey, snapshot, "applied")
    despawnTriggeredScopes(machineKey, snapshot)
  }

  type TransitionSchedules = ReadonlyArray<Machine.StateMachine.AnyTransitionSchedule<S, Root>>

  /** Runs every schedule of `phase` for `machineKey` in `state`, in bundle order, stopping at the first failure. */
  const runPhase = (
    machineKey: symbol,
    phase: "enter" | "exit",
    state: string | undefined,
    snapshot: Machine.TransitionSnapshot,
    schedules: TransitionSchedules
  ): Result.Result<void, SystemFailure> => {
    for (const schedule of schedules) {
      const transition = schedule.transition
      if (transition.phase === phase && transition.machine.key === machineKey && transition.state === state) {
        const result = runTransitionSchedule(schedule, snapshot)
        if (!result.ok) return result
      }
    }
    return succeeded
  }

  /** The sub-states with a value that exist in `state` of `parentKey`, and theirs, deepest first. */
  const activeSubStatesIn = (parentKey: symbol, state: string): Array<Machine.StateMachine.Any> => {
    const result: Array<Machine.StateMachine.Any> = []
    for (const sub of subStates.get(parentKey) ?? []) {
      const value = getMachine(sub.key)
      if (sub.within!.state !== state || value === undefined) continue
      result.push(...activeSubStatesIn(sub.key, stateOf(value)!), sub)
    }
    return result
  }

  /**
   * Gives the sub-states of `parentKey` that exist in `state` their entry
   * value, and theirs, parents first. Returns what it entered, in that order.
   */
  const commitSubStates = (parentKey: symbol, state: string): Array<readonly [symbol, unknown]> => {
    const entered: Array<readonly [symbol, unknown]> = []
    for (const sub of subStates.get(parentKey) ?? []) {
      if (sub.within!.state !== state || hasMachine(sub.key) || !subStateEntry.has(sub.key)) continue
      const value = subStateEntry.get(sub.key)
      commitMachine(sub.key, undefined, value)
      entered.push([sub.key, value], ...commitSubStates(sub.key, stateOf(value)!))
    }
    return entered
  }

  /**
   * Runs every onEnter schedule of `machineKey` in `state`, in bundle order,
   * each even when one before it failed. Returns the first failure, traced
   * once as `enterFailed`.
   */
  const runEnters = (
    machineKey: symbol,
    state: string | undefined,
    snapshot: Machine.TransitionSnapshot,
    schedules: TransitionSchedules
  ): Result.Result<void, SystemFailure> => {
    let first: Result.Result<void, SystemFailure> = succeeded
    for (const schedule of schedules) {
      const transition = schedule.transition
      if (transition.phase === "enter" && transition.machine.key === machineKey && transition.state === state) {
        const result = runTransitionSchedule(schedule, snapshot)
        if (!result.ok && first.ok) {
          first = result
          if (debug !== undefined && debug.isTracing()) debug.traceTransition(machineKey, snapshot, "enterFailed")
        }
      }
    }
    return first
  }

  /** Runs the onEnter schedules of sub-states entered by {@link commitSubStates}, in that order, all of them; returns the first failure. */
  const runSubStateEnters = (entered: ReadonlyArray<readonly [symbol, unknown]>, schedules: TransitionSchedules): Result.Result<void, SystemFailure> => {
    let first: Result.Result<void, SystemFailure> = succeeded
    for (const [key, value] of entered) {
      const snapshot = { from: undefined, to: stateOf(value) } as unknown as Machine.TransitionSnapshot
      const result = runEnters(key, stateOf(value), snapshot, schedules)
      if (!result.ok && first.ok) first = result
    }
    return first
  }

  type CompiledSystemStep = {
    readonly kind: 0
    readonly system: SystemDefinition<any, any, any>
    readonly when: ReadonlyArray<CompiledCondition>
    readonly pauseWhile: ReadonlyArray<CompiledCondition>
    readonly hasWhen: boolean
    readonly hasPauseWhile: boolean
    readonly whenAlwaysFalse: boolean
    readonly hasCommands: boolean
    readonly needsInvocation: boolean
    readonly hasStreams: boolean
    readonly hasNonComponentWrites: boolean
    slot: SystemSlot<S, Root> | undefined
    slotEpoch: number
  }

  type CompiledStep =
    | CompiledSystemStep
    | { readonly kind: 1 }
    | { readonly kind: 2; readonly bundle: unknown }

  const compiledSchedules = new WeakMap<object, ReadonlyArray<CompiledStep>>()
  let lastScheduleKey: object | undefined
  let lastScheduleCompiled: ReadonlyArray<CompiledStep> | undefined

  const systemHasStreams = (system: SystemDefinition<any, any, any>): boolean => {
    const spec = system.spec
    for (const access of Object.values(spec.events as Record<string, { readonly mode: string }>)) {
      if (access.mode === "read") return true
    }
    if (Object.keys(spec.transitionEvents).length > 0) return true
    if (Object.keys(spec.relationFailures).length > 0) return true
    if (Object.keys(spec.droppedRelations).length > 0) return true
    return false
  }

  const systemHasNonComponentWrites = (system: SystemDefinition<any, any, any>): boolean => {
    const spec = system.spec
    for (const access of Object.values(spec.resources as Record<string, { readonly mode: string }>)) {
      if (access.mode === "write") return true
    }
    for (const access of Object.values(spec.machines as Record<string, { readonly mode: string }>)) {
      if (access.mode === "update") return true
    }
    if (Object.keys(spec.nextMachines).length > 0) return true
    for (const access of Object.values(spec.events as Record<string, { readonly mode: string }>)) {
      if (access.mode === "write") return true
    }
    return false
  }

  const compileSchedule = (schedule: { readonly steps: ReadonlyArray<Schedule.ScheduleStep> }): ReadonlyArray<CompiledStep> => {
    if (schedule === lastScheduleKey) return lastScheduleCompiled!
    const existing = compiledSchedules.get(schedule)
    if (existing !== undefined) {
      lastScheduleKey = schedule
      lastScheduleCompiled = existing
      return existing
    }
    const steps = schedule.steps
    const compiled = new Array<CompiledStep>(steps.length)
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!
      if (Schedule.isSystemStep(step)) {
        const system = step as SystemDefinition<any, any, any>
        const rawWhen = system.spec.when as ReadonlyArray<Machine.Condition>
        const rawPause = system.spec.pauseWhile as ReadonlyArray<Machine.Condition>
        const compiledWhen: Array<CompiledCondition> = []
        let whenAlwaysFalse = false
        for (let w = 0; w < rawWhen.length; w++) {
          const c = compileCondition(rawWhen[w]!)
          if (c.kind === "alwaysFalse") {
            whenAlwaysFalse = true
            break
          }
          if (c.kind !== "alwaysTrue") compiledWhen.push(c)
        }
        const compiledPause: Array<CompiledCondition> = []
        for (let p = 0; p < rawPause.length; p++) {
          const c = compileCondition(rawPause[p]!)
          if (c.kind !== "alwaysFalse") compiledPause.push(c)
        }
        compiled[i] = {
          kind: 0,
          system,
          when: compiledWhen,
          pauseWhile: compiledPause,
          hasWhen: compiledWhen.length > 0,
          hasPauseWhile: compiledPause.length > 0,
          whenAlwaysFalse,
          hasCommands: system.spec.commands !== undefined,
          needsInvocation: system.spec.commands !== undefined || Object.keys(system.spec.queries).length > 0,
          hasStreams: systemHasStreams(system),
          hasNonComponentWrites: systemHasNonComponentWrites(system),
          slot: undefined,
          slotEpoch: -1
        }
      } else if (step.kind === "applyDeferred") {
        compiled[i] = { kind: 1 }
      } else {
        compiled[i] = { kind: 2, bundle: step.bundle }
      }
    }
    compiledSchedules.set(schedule, compiled)
    lastScheduleKey = schedule
    lastScheduleCompiled = compiled
    return compiled
  }

  const resolveCompiledSlot = (step: CompiledSystemStep): SystemSlot<S, Root> => {
    let slot = step.slot
    if (slot === undefined || step.slotEpoch !== slotEpoch) {
      slot = slotOf(step.system, true)
      step.slot = slot
      step.slotEpoch = slotEpoch
    }
    return slot
  }

  const shouldSkipCompiled = (step: CompiledSystemStep): boolean => {
    if (step.whenAlwaysFalse) {
      if (step.hasStreams) {
        const slot = resolveCompiledSlot(step)
        if (phase !== undefined) journalReader(slot.reader)
        slot.reader.streamLastRun = world.tick
      }
      return true
    }
    if (step.hasWhen) {
      const when = step.when
      for (let w = 0; w < when.length; w++) {
        if (!evaluateCompiledCondition(when[w]!)) {
          const slot = resolveCompiledSlot(step)
          if (phase !== undefined) journalReader(slot.reader)
          slot.reader.streamLastRun = world.tick
          return true
        }
      }
    }
    if (step.hasPauseWhile) {
      const pauseWhile = step.pauseWhile
      for (let p = 0; p < pauseWhile.length; p++) {
        if (evaluateCompiledCondition(pauseWhile[p]!)) {
          resolveCompiledSlot(step)
          return true
        }
      }
    }
    return false
  }

  /** Executes one compiled system step; kept small so V8 preserves inlining budget for system bodies. */
  const runCompiledSystem = (step: CompiledSystemStep): Result.Result<void, SystemFailure> => {
    const slot = step.slot !== undefined && step.slotEpoch === slotEpoch ? step.slot : resolveCompiledSlot(step)
    const reader = slot.reader
    if (step.hasCommands) slot.queried.accessed = false
    if (phase !== undefined) journalReader(reader)
    reader.since = reader.lastRun
    reader.streamSince = reader.streamLastRun
    const thisRun = world_enterStep(world, step.needsInvocation)
    const nonComp = step.hasNonComponentWrites
    if (nonComp) {
      resourceStore.txId += 1
      resourceStore.dirtyCount = 0
      machineDirtyCount = 0
    }
    let outcome: Result.Result<unknown, unknown>
    try {
      outcome = step.system.run(slot.context) ?? succeeded
      if (step.hasCommands && (world.exhausted !== undefined)) outcome = Result.failure({ _tag: "EntityIdExhausted" })
    } catch (defect) {
      if (!(world.exhausted !== undefined && world.exhausted === defect)) {
        if (step.needsInvocation) world_endRun(world)
        if (nonComp) rollbackSystemTransaction(step.needsInvocation)
        else if (step.needsInvocation) world_rollbackTransaction(world)
        if (step.hasCommands) slot.commands.discard()
        throw defect
      }
      outcome = Result.failure({ _tag: "EntityIdExhausted" })
    }
    if (!outcome.ok) {
      if (step.needsInvocation) world_endRun(world)
      if (nonComp) rollbackSystemTransaction(step.needsInvocation)
      else if (step.needsInvocation) world_rollbackTransaction(world)
      if (step.hasCommands) slot.commands.discard()
      return Result.failure({ kind: "SystemFailure", system: step.system.name, error: outcome.error })
    }
    world_exitStep(world, step.needsInvocation)
    if (nonComp) {
      if (
        phase === undefined
        && !anyWatchedResource
        && machineDirtyCount === 0
        && machineOriginals.size === 0
        && dirtyEventCount === 0
      ) {
        resourceStore.dirtyCount = 0
      } else {
        commitSystemTransaction(false)
      }
    }
    reader.lastRun = thisRun
    reader.streamLastRun = thisRun
    reader.reverts = undefined
    if (step.hasCommands) {
      if (slot.commands.buffer.length > 0) slot.commands.buffer.drainInto(pendingCommands)
      slot.commands.resetSpawns()
    }
    return succeeded
  }

  let lastCompiledSchedule: { readonly steps: ReadonlyArray<Schedule.ScheduleStep> } | undefined
  let lastCompiledSteps: ReadonlyArray<CompiledStep> | undefined

  /** Fast non-debug schedule runner using precompiled steps and cached system slots. */
  const runCompiled = (schedule: { readonly steps: ReadonlyArray<Schedule.ScheduleStep> }): Result.Result<void, SystemFailure> => {
    let compiled = lastCompiledSchedule === schedule ? lastCompiledSteps : undefined
    if (compiled === undefined) {
      compiled = compileSchedule(schedule)
      lastCompiledSchedule = schedule
      lastCompiledSteps = compiled
    }
    const len = compiled.length
    for (let index = 0; index < len; index++) {
      const step = compiled[index]!
      if (step.kind === 0) {
        if ((step.whenAlwaysFalse || step.hasWhen || step.hasPauseWhile) && shouldSkipCompiled(step)) continue
        const result = runCompiledSystem(step)
        if (!result.ok) return result
        continue
      }
      if (step.kind === 1) {
        if (pendingCommands.length === 0) world_advanceTick(world)
        else applyDeferred()
      } else {
        const result = applyStateTransitions(step.bundle as never)
        if (!result.ok) return result
      }
    }
    return succeeded
  }

  /**
   * Executes schedule steps in authored order.
   *
   * Nothing is applied implicitly: queued commands and next states stay
   * pending, across schedule runs if needed, until a marker step applies
   * them. Stream reads (events, relation failures) are per reader, not
   * marker-driven.
   */
  function runSteps(schedule: { readonly steps: ReadonlyArray<Schedule.ScheduleStep> }): Result.Result<void, SystemFailure> {
    if (debug === undefined) return runCompiled(schedule)
    return debug.runSteps(schedule)
  }

  let ticking = false
  let inTick = false

  const openFrameDefect = (call: string): Error =>
    new Error(`${call} was called while a stepped frame is open (debug.beginFrame): run its remaining steps first (with devtools, call finish() on the stepped frame)`)

  const assertBetweenTicks = (call: string, message: string): void => {
    if (debug !== undefined && debug.isFrameOpen()) throw openFrameDefect(call)
    if (inTick) throw new Error(message)
  }

  /**
   * Runs one schedule. A failing system stops the schedule; systems that
   * already succeeded stay committed, and their pending work stays pending.
   */
  const runScheduleUnsafe = (schedule: ExecutableScheduleDefinition<S, any, any, any, any>): Result.Result<void, SystemFailure> => {
    if (changedMachines.size > 0) changedMachines.clear()
    return debug !== undefined
      ? debug.traceNamedSchedule(schedule, () => runSteps(schedule))
      : runSteps(schedule)
  }

  const eventsByKey = new Set((Object.values(options.schema.events) as ReadonlyArray<Descriptor.Any>).map((descriptor) => descriptor.key))

  const send = (descriptor: Descriptor<"event", string, any>, value: unknown): void => {
    assertBetweenTicks(`runtime.send(${descriptor.name})`, `runtime.send(${descriptor.name}) was called while a schedule is running: emit from a system instead`)
    if (!eventsByKey.has(descriptor.key)) throw new Error(`runtime.send: ${descriptor.name} is not an event of this runtime's schema`)
    if (debug !== undefined) debug.freeze(value)
    const published = world_advanceTick(world)
    events.append(descriptor.key, published, [value], true)
    // Bound host traffic even when it sends repeatedly without ticking.
    events.trim(0)
    if (debug !== undefined) debug.onSend(descriptor.name, published, value)
  }

  /** `runtime.events(...)` readers: copied from the event streams between ticks, before the streams trim. */
  const hostReaders = HostReadersInternal.make({
    streams: events,
    currentTick: () => world.tick,
    frame: () => frameCount,
    between: (call) => {
      assertBetweenTicks(call, `${call} was called while a schedule is running: read the events from a system instead`)
    }
  })

  let hasHostReaders = false
  const hostEventReader = (descriptor: Descriptor<"event", string, any>): EventReader<unknown> => {
    if (!eventsByKey.has(descriptor.key)) throw new Error(`runtime.events: ${descriptor.name} is not an event of this runtime's schema`)
    hasHostReaders = true
    return hostReaders.make(descriptor.key, descriptor.name)
  }

  const advanceFrame = (): void => {
    if (hasHostReaders && hostReaders.active()) hostReaders.pull()
    frameCount += 1
    const boundary = world_advanceFrame(world)
    if (debug !== undefined) debug.onFrame()
    if (events.hasLogs()) events.trim(boundary)
    if (transitionEvents.hasLogs()) transitionEvents.trim(boundary)
    if (relationFailures.hasLogs()) relationFailures.trim(boundary)
    if (droppedRelations.hasLogs()) droppedRelations.trim(boundary)
  }

  const tickUnsafe = (schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>): Result.Result<void, SystemFailure> => {
    if (debug !== undefined && debug.isFrameOpen()) throw openFrameDefect("runtime.tick")
    if (ticking) throw new Error("runtime.tick cannot run inside another tick")
    if (debug === undefined && schedules.length === 1) {
      ticking = true
      inTick = true
      try {
        advanceFrame()
        if (changedMachines.size > 0) changedMachines.clear()
        return runCompiled(schedules[0]!)
      } finally {
        ticking = false
        inTick = false
      }
    }
    if (debug !== undefined) debug.reportUnread("next-tick")
    ticking = true
    inTick = true
    try {
      advanceFrame()
      if (debug === undefined || !debug.hasHostListeners()) {
        let res: Result.Result<void, SystemFailure> = succeeded
        for (let i = 0; i < schedules.length; i++) {
          res = runScheduleUnsafe(schedules[i]!)
          if (!res.ok) break
        }
        return debug !== undefined ? debug.watchResult(res, schedules) : res
      }
      return debug.watchResult(debug.observedTick(schedules, () => {
        for (const schedule of schedules) {
          const result = runScheduleUnsafe(schedule)
          if (!result.ok) return result
        }
        return succeeded
      }), schedules)
    } finally {
      ticking = false
      inTick = false
    }
  }

  const hasRequirement = (requirement: Requirement.RequirementValue): boolean => {
    switch (requirement.kind) {
      case "service":
        return Object.prototype.hasOwnProperty.call(providedServices, requirement.name)
      case "resource":
        return hasResourceKey(requirement.key)
      case "stateMachine":
        // An inactive sub-state has no value but is provided.
        return providedMachineKeys.has(requirement.key) || hasMachine(requirement.key)
    }
  }

  let verifiedSchedules = new WeakSet()

  const tryRunSchedule = <const Selected extends ExecutableScheduleDefinition<S, any, any, any, any>>(
    schedule: Selected
  ): Result.Result<void, MissingRuntimeRequirements | TickOrderViolation | Schedule.FailureOf<Selected>> => {
    if (debug !== undefined && debug.isFrameOpen()) throw openFrameDefect("runtime.tryTick")
    if (ticking) throw new Error("runtime.tryTick cannot run inside another tick")
    if (debug !== undefined) debug.reportUnread("next-tick")
    if (!verifiedSchedules.has(schedule)) {
      const missing = schedule.requirements
        .filter((requirement) => !hasRequirement(requirement))
        .map(({ kind, name }) => ({ kind, name }))

      if (missing.length > 0) {
        const failure = Result.failure({ kind: "MissingRuntimeRequirements" as const, requirements: missing })
        return debug !== undefined ? debug.watchResult(failure, [schedule]) : failure
      }

      const issues = OrderInternal.tickOrderIssues(schedule.steps)
      if (issues.length > 0) {
        const failure = Result.failure({ kind: "TickOrderViolation" as const, issues })
        return debug !== undefined ? debug.watchResult(failure, [schedule]) : failure
      }
      verifiedSchedules.add(schedule)
    }

    ticking = true
    inTick = true
    try {
      advanceFrame()
      if (debug === undefined) {
        if (changedMachines.size > 0) changedMachines.clear()
        return runCompiled(schedule) as Result.Result<void, Schedule.FailureOf<Selected>>
      }
      return debug.watchResult(debug.observedTick([schedule], () => runScheduleUnsafe(schedule)), [schedule]) as Result.Result<void, Schedule.FailureOf<Selected>>
    } finally {
      ticking = false
      inTick = false
    }
  }

  /**
   * Evaluates a declared read-only projection without running a schedule.
   * Like a system, an inspector sees `added`/`changed`/removed records made
   * since its previous evaluation.
   */
  const inspect = <const Selected extends Inspector.InspectorDefinition<any, any, Root, any, any>>(
    inspector: Selected
  ): Inspector.Inspector.Value<Selected> => {
    // Matches are valid in the run that produced them, so runs never nest.
    if (inTick) throw new Error(`runtime.inspect(${inspector.name}) was called while a schedule is running: read the world from a system, or inspect between ticks`)
    const { context, reader } = slotOf(inspector.system, false)
    reader.since = reader.lastRun
    reader.streamSince = reader.streamLastRun
    world_beginRun(world)
    let value: Inspector.Inspector.Value<Selected>
    try {
      value = inspector.read(context) as Inspector.Inspector.Value<Selected>
    } finally {
      world_endRun(world)
    }
    reader.lastRun = world_advanceTick(world)
    reader.streamLastRun = reader.lastRun
    reader.reverts = undefined
    return value
  }

  const internals: RuntimeInternals<S, Root> = {
    schema: options.schema,
    saves: options.saves,
    world,
    providedServices,
    resourceDescriptors,
    resourceStore,
    initialResourceValues,
    initialResourceNumbers,
    initialResourcePresent,
    resourceChangedAt,
    machineDefinitions: options.machineDefinitions,
    machineEntries,
    scopeDefinitions: options.scopeDefinitions,
    initialMachines,
    subStateEntry,
    getMachineCurrent: () => machineCurrent,
    getMachine,
    setMachine,
    sharedValue,
    pendingMachines,
    previousMachines,
    getPendingCommands: () => pendingCommands,
    events,
    transitionEvents,
    relationFailures,
    droppedRelations,
    hostReaders,
    hasHostReaders: () => hasHostReaders,
    slots,
    getSlotEpoch: () => slotEpoch,
    allReaders,
    localSlots,
    stateKey,
    forgetSlot,
    getFrameCount: () => frameCount,
    requirements,
    missingIn,
    assertBetweenTicks,
    resetVerifiedSchedules: () => { verifiedSchedules = new WeakSet() },
    getCp: () => cp,
    setCp: (next) => { cp = next },
    getDebug: () => debug,
    succeeded
  }

  const runtime: Runtime<S, Services, Resources, Root, Machines> = {
    schema: options.schema,
    services: providedServices,
    resourceValues: options.resources as Resources,
    machineValues: providedMachines,
    tick: (function (s0?: ExecutableScheduleDefinition<S, any, any, any, any>) {
      if (arguments.length === 1 && debug === undefined) {
        if (ticking) throw new Error("runtime.tick cannot run inside another tick")
        ticking = true
        inTick = true
        try {
          if (!hasHostReaders && !events.hasLogs() && !transitionEvents.hasLogs() && !relationFailures.hasLogs() && !droppedRelations.hasLogs()) {
            frameCount += 1
            world_advanceFrame(world)
          } else {
            advanceFrame()
          }
          if (changedMachines.size > 0) changedMachines.clear()
          return runCompiled(s0!)
        } finally {
          ticking = false
          inTick = false
        }
      }
      const schedules = new Array<ExecutableScheduleDefinition<S, any, any, any, any>>(arguments.length)
      for (let i = 0; i < arguments.length; i++) schedules[i] = arguments[i]
      return tickUnsafe(schedules)
    }) as Runtime<S, Services, Resources, Root, Machines>["tick"],
    tryTick: tryRunSchedule,
    events: hostEventReader as Runtime<S, Services, Resources, Root, Machines>["events"],
    inspect,
    send: send as Runtime<S, Services, Resources, Root, Machines>["send"]
  }
  Object.defineProperty(runtime, runtimeInternalsSymbol, { value: internals })

  if (debugSession === undefined) {
    return runtime
  }

  debug = debugSession.bind<S, Root>({
    schema: options.schema,
    saves: options.saves,
    world,
    providedServices,
    resourceDescriptors,
    resourceStore,
    hasResourceKey,
    machineDefinitions: options.machineDefinitions,
    machineEntries,
    providedMachineKeys,
    scopeDefinitions: options.scopeDefinitions,
    getMachine,
    getMachineBySlot: () => machineBySlot,
    getMachineCurrent: () => machineCurrent,
    getCommittedMachineOriginals: () => committedMachineOriginals,
    getMachineDirty: () => machineDirty,
    getMachineDirtyCount: () => machineDirtyCount,
    pendingMachines,
    previousMachines,
    machineOriginals,
    activeTransitions,
    clearChangedMachines: () => { changedMachines = new Set() },
    getPendingCommands: () => pendingCommands,
    commandWorld,
    events,
    transitionEvents,
    relationFailures,
    droppedRelations,
    dirtyEventSlots,
    getDirtyEventCount: () => dirtyEventCount,
    getFrameCount: () => frameCount,
    getInTick: () => inTick,
    setInTick: (v) => { inTick = v },
    getTicking: () => ticking,
    getPhase: () => phase,
    evaluateCondition,
    slotOf,
    journalReader,
    beginSystemTransaction,
    commitSystemTransaction,
    rollbackSystemTransaction,
    applyDeferred,
    applyStateTransitions,
    advanceFrame,
    hasRequirement,
    openFrameDefect,
    succeeded
  })

  return Object.assign(runtime, { debug: debug.handle })
}

/**
 * Creates a runtime for a fully built schema and a set of external services.
 *
 * Resources owned by constructed descriptors take raw input and are validated
 * here. The runtime always comes back as a `Result`: typed `Success` when
 * nothing provided can fail (read `.value`), and a `Result` to check when a
 * constructed resource is provided.
 *
 * The runtime does not own the outer frame loop. It only owns ECS state plus
 * the host-provided services that systems are allowed to depend on.
 *
 * @example
 * ```ts
 * const runtime = Game.Runtime.make({
 *   services: Game.Runtime.services(
 *     Game.Runtime.service(Logger, { log: console.log })
 *   ),
 *   resources: { Score: 0 },
 *   machines: Game.Runtime.machines(Game.Runtime.machine(GameFlow, { _tag: "Menu" }))
 * })
 * if (!runtime.ok) throw new Error(JSON.stringify(runtime.error))
 * ```
 */
export const make = <
  S extends Schema.Any,
  const ProvidedServices extends RuntimeServices<Record<string, unknown>>,
  const Resources extends RuntimeResources<S> = {},
  Root = unknown,
  const ProvidedMachines extends RuntimeMachines<any> = RuntimeMachines,
  const Enabled extends Debug.Enabled | undefined = undefined
>(options: {
  readonly schema: S
  readonly services: ProvidedServices
  readonly resources?: Resources & ExactResources<S, Resources>
  readonly machines?: ProvidedMachines
  readonly machineDefinitions?: ReadonlyArray<Machine.StateMachine.Any>
  /** Scopes whose members a committed state change despawns; `Game.Runtime.make` passes every `Game.EntityScope`. */
  readonly scopeDefinitions?: ReadonlyArray<EntityScopeModule.EntityScope.Any>
  /** Attaches a `debug` handle to the runtime (`Debug.enable({ hostClock })`); see the `Debug` module. */
  readonly debug?: Enabled
  /** The game's save migrations (`Snapshot.migrations`), applied by `Snapshot.restore`. */
  readonly saves?: Snapshot.Migrations
}): MakeRuntimeResult<S, Simplify<RuntimeServicesOf<ProvidedServices>>, Resources, Root, RuntimeMachinesOf<ProvidedMachines>, Enabled> => {
  const validated = collectConstructedRegistryValues(options.schema.resources, options.resources)
  if (!validated.ok) {
    return Result.failure({ resources: validated.error }) as never
  }
  const runtime = makeValidatedRuntime({
    schema: options.schema,
    services: options.services,
    resources: validated.value,
    machines: options.machines,
    machineDefinitions: options.machineDefinitions ?? [],
    scopeDefinitions: options.scopeDefinitions ?? [],
    debug: options.debug,
    saves: options.saves
  })
  return Result.success(runtime) as never
}

/** Names listed more than once in `Names` (a tuple), in order of their second listing. */
type RepeatedNames<Names extends ReadonlyArray<string>, Seen extends string = never> =
  Names extends readonly [infer Head extends string, ...infer Tail extends ReadonlyArray<string>]
    ? (string extends Head ? never : Head extends Seen ? Head : never) | RepeatedNames<Tail, Seen | Head>
    : never

type ProvidedServiceNames<Entries extends ReadonlyArray<ServiceProvision>> = {
  readonly [K in keyof Entries]: Entries[K] extends ServiceProvision<infer D> ? D["name"] : string
}
type ProvidedMachineNames<Entries extends ReadonlyArray<MachineProvision>> = {
  readonly [K in keyof Entries]: Entries[K] extends MachineProvision<infer M> ? M["name"] : string
}

/** Rejects a service provided twice: only the last would be used. */
type UniqueServices<Entries extends ReadonlyArray<ServiceProvision>> =
  [RepeatedNames<ProvidedServiceNames<Entries>>] extends [never] ? unknown : {
    readonly __fixServices__: `${RepeatedNames<ProvidedServiceNames<Entries>>} is provided twice: keep one Game.Runtime.service(...) for it`
  }

/** Rejects a machine started twice: only the last initial value would be used. */
type UniqueMachines<Entries extends ReadonlyArray<MachineProvision>> =
  [RepeatedNames<ProvidedMachineNames<Entries>>] extends [never] ? unknown : {
    readonly __fixMachines__: `${RepeatedNames<ProvidedMachineNames<Entries>>} is provided twice: keep one Game.Runtime.machine(...) for it`
  }

const rejectRepeated = (names: ReadonlyArray<string>, kind: "service" | "machine"): void => {
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) throw new Error(`${name} is provided twice: keep one Game.Runtime.${kind}(...) for it`)
    seen.add(name)
  }
}

/**
 * Builds the descriptor-backed runtime service environment.
 *
 * This is the runtime-side counterpart to `Game.System.service(...)` and
 * `Game.System.consumeService(...)`. Use it
 * to assemble the host implementations the game exposes to systems, such as
 * render bridges, audio sinks, logs, or network clients. Simulation time is
 * `Clock` and randomness is the `Random` resource; neither is a service.
 *
 * The helper keeps the runtime map keyed by service descriptors instead of
 * ad hoc strings, so the provision site cannot drift from the declaration site.
 * Each service is provided once: a second provision of the same one does not
 * compile.
 *
 * @example
 * ```ts
 * declare const audioHost: { play: (sound: string) => void }
 * // ---cut---
 * // Bundle host capabilities once when building the runtime.
 * const services = Game.Runtime.services(
 *   Game.Runtime.service(Logger, { log: console.log }),
 *   Game.Runtime.service(Audio, { play: (sound) => audioHost.play(sound) })
 * )
 * ```
 */
export const services = <
  const Entries extends ReadonlyArray<ServiceProvision>
>(...entries: Entries & UniqueServices<Entries>): RuntimeServices<ServiceEntriesToRecord<Entries>> => {
  rejectRepeated(entries.map((entry) => entry.descriptor.name), "service")
  const provided: Record<string, unknown> = {}
  for (const { descriptor, implementation } of entries) {
    provided[descriptor.name] = implementation
  }
  return provided as RuntimeServices<ServiceEntriesToRecord<Entries>>
}

/**
 * Creates one service provision for `Runtime.services(...)`.
 *
 * Use this at the runtime assembly boundary to pair a service descriptor with
 * its concrete host implementation. Passing the descriptor first keeps the
 * implementation object contextually typed and makes the dependency relation
 * obvious in docs and code review.
 */
export const service = <
  D extends Descriptor<"service", string, any>
>(
  descriptor: D,
  implementation: Descriptor.Value<D>
): ServiceProvision<D> => ({
  descriptor,
  implementation
})

/**
 * Builds the machine initialization environment from machine definitions.
 *
 * Use this when gameplay phases need a known committed starting state before
 * any schedule runs, for example `"Boot"`, `"Menu"`, or `"Playing"`. Each
 * machine is provided once: a second provision of the same one does not
 * compile.
 */
export const machines = <
  const Entries extends ReadonlyArray<MachineProvision>
>(...entries: Entries & UniqueMachines<Entries>): RuntimeMachines<MachineEntriesToRecord<Entries>> => {
  rejectRepeated(entries.map((entry) => entry.machine.name), "machine")
  const provided: Record<string, unknown> = {}
  for (const { machine, initial } of entries) {
    provided[machine.name] = initial
  }
  return {
    ...provided,
    [runtimeMachinesEntries]: entries
  } as unknown as RuntimeMachines<MachineEntriesToRecord<Entries>>
}

/**
 * Creates one machine initialization provision.
 *
 * This is the machine-side equivalent of `Runtime.service(...)`: it pairs one
 * machine definition with the committed initial value the runtime should start
 * from before any transition schedule runs.
 *
 * @example
 * ```ts
 * // Start the game in a known committed phase.
 * const machines = Game.Runtime.machines(
 *   Game.Runtime.machine(GameFlow, { _tag: "Menu" })
 * )
 * ```
 */
export const machine = <
  M extends Machine.StateMachine.Any
>(
  stateMachine: M,
  initial: ReadonlyValue<Machine.StateOf<M>>
): MachineProvision<M> => ({
  machine: stateMachine,
  initial
})
