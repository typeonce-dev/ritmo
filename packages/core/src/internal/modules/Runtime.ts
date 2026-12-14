/**
 * Implementation of the public `Runtime` module. `src/Runtime.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import * as HostClockModule from "../../HostClock.ts"
import * as Checkpoint from "../../Checkpoint.ts"
import * as CheckpointInternal from "../checkpoint.ts"
import * as RewindableInternal from "../rewindable.ts"
import * as Checksum from "../checksum.ts"
import * as Command from "./Command.ts"
import * as Debug from "../../Debug.ts"
import * as DescriptorModule from "../../Descriptor.ts"
import type { Descriptor } from "../../Descriptor.ts"
import type * as Entity from "./Entity.ts"
import type * as Inspector from "./Inspector.ts"
import * as Cells from "../cells.ts"
import { applyCommand, applyCommandBatchFast, CommandBuffer, commandTag, commandView, makeFastCommands } from "../commands.ts"
import type { CommandSnapshot, FastCommandQueue } from "../commands.ts"
import { sameValue } from "../equal.ts"
import { construction, constructionOf, isAsync } from "../schema.ts"
import type { Construction } from "../schema.ts"
import type { ExtraFields } from "../exact.ts"
import type { ValidPositiveSafeWhole } from "../numbers.ts"
import { emptyStates, stateCodec } from "../states.ts"
import * as DebugInternal from "../debug.ts"
import { makeQueryEngine } from "../queries.ts"
import type { Reverts as QueryReverts } from "../queries.ts"
import { requirementIndex } from "../requirements.ts"
import * as Streams from "../streams.ts"
import * as HostReadersInternal from "../hostReaders.ts"
import { deepFreeze } from "../freeze.ts"
import { metaOf } from "../meta.ts"
import { makeWorld } from "../world.ts"
import type { ColumnWatch, WorldHooks, WorldMark, WorldRewind } from "../world.ts"
import type * as Machine from "./Machine.ts"
import * as Query from "./Query.ts"
import type { QueryBatch, QueryMatch, QueryRow, ReadonlyValue } from "./Query.ts"
import * as Relation from "./Relation.ts"
import * as RelationErrors from "../relations.ts"
import type * as Requirement from "../../Requirement.ts"
import * as Result from "../../Result.ts"
import * as Schedule from "./Schedule.ts"
import * as OrderInternal from "../order.ts"
import * as EntityScopeModule from "./EntityScope.ts"
import * as Snapshot from "../../Snapshot.ts"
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
 * A runtime plus the `debug` handle when it was made with `debug: { hostClock }`
 * (optional when the option may be `undefined`).
 */
export type WithDebug<R, Enabled, S extends Schema.Any, Root> =
  [Enabled] extends [undefined] ? R
  : [Enabled] extends [Debug.Option] ? R & Debug.Member<S, Root>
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
 * A queued next value. `first` is the oldest request this one replaced
 * without a `cancelPending()` in between, absent when nothing was queued:
 * the marker compares it to tell a `set` over a request from one made
 * after the request was cancelled.
 */
interface PendingMachine {
  readonly value: unknown
  readonly skipIfSame: boolean
  readonly by?: string
  readonly from?: string
  readonly first?: PendingMachine
}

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
   * Captures the world as plain data: entities with their ids, components,
   * relation edges, resources, committed machine values, and queued next
   * states, each in its schema's saved form (encoded by the schema's
   * `"~encode"` when it has one). Fails with the value a `"~encode"`
   * rejected, and with `QueuedCommands` while commands wait for a marker (a
   * command cannot be saved): end the tick with
   * `Game.Schedule.applyDeferred()`.
   *
   * Values without a `"~encode"` are shared with the world, not copied;
   * serialize the snapshot (for example with `JSON.stringify`) to detach it.
   * Transient components and resources are skipped; see the `Snapshot`
   * module. Take it between ticks: calling it
   * while a schedule is running (from a system, a service, or a trace
   * callback) throws.
   */
  readonly snapshot: () => Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError>
  /**
   * A fingerprint of what `snapshot()` saves, as 16 hex digits: equal worlds
   * give equal checksums, on every device and however they were built (the
   * order components were added or object keys written does not count).
   * For spotting desyncs: peers of a rollback or lockstep game compare the
   * checksums of confirmed ticks, and a replay compares them with the ones
   * it recorded. Like `snapshot`, it covers queued next states, skips
   * transient components and resources, fails with the value a `"~encode"`
   * rejected and with `QueuedCommands`, and throws while a schedule is
   * running.
   */
  readonly checksum: () => Result.Result<string, Snapshot.SnapshotError>
  /**
   * Replaces the world with a snapshot after validating it against the
   * schema. On failure nothing changes. See the `Snapshot` module. Restore
   * between ticks: calling it while a schedule is running throws.
   *
   * Nothing of the replaced world is left: every transient resource, and
   * every resource and machine the save does not hold, takes the value the
   * runtime was made with; the save's queued next states replace the queued
   * ones, and queued commands are dropped; no removal, despawn, or event of
   * the replaced world reaches a reader, and every reader that ran before
   * reports `lagged()` on its next read. Every checkpoint taken before it is
   * released (`rewind` fails with `Released`).
   */
  readonly restore: (data: unknown) => Result.Result<void, Snapshot.RestoreError>
  /**
   * Marks the world now, between ticks, so `rewind` can put it back exactly:
   * for rollback and client prediction, not for saving (use `snapshot`).
   * `schedule` is the one that will be ticked again after a rewind: its
   * systems' read positions rewind with the world, and every other reader
   * sees the rewind as changes. Schedules using services other than input
   * sources and plain data, or keeping `local` state, do not compile, naming
   * the fix. See the `Checkpoint` module.
   *
   * Calling it while a schedule is running throws.
   */
  readonly checkpoint: <const Selected extends ExecutableScheduleDefinition<S, any, Root, any, any>>(
    schedule: Selected & Checkpoint.ValidateRewindable<Selected>
  ) => Checkpoint.Checkpoint<Root>
  /**
   * Puts the world back to `checkpoint`, exactly as it was when it was
   * taken, and restores every `Checkpoint.rewindable` service to its save
   * then. Checkpoints taken after it are released; it stays usable. Fails,
   * changing nothing, with a rewindable service whose `restore` failed
   * (`RestoreFailed`, typed by that `restore`), a checkpoint of another runtime or one the
   * runtime released. Calling it while a schedule is running throws. See
   * the `Checkpoint` module.
   */
  readonly rewind: (checkpoint: Checkpoint.Checkpoint<Root>) => Result.Result<void, Checkpoint.RewindError<Checkpoint.RestoreFailures<Services>>>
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

/**
 * Brings a parsed save to `migrations.latest`: runs every step after its
 * game version, checking the structure after each.
 */
const migrateSave = (save: Snapshot.WorldSnapshot, saves: Snapshot.Migrations | undefined): Result.Result<Snapshot.WorldSnapshot, Snapshot.RestoreError> => {
  const latest = saves?.latest ?? 0
  if (save.gameVersion > latest) return Result.failure({ _tag: "NewerGameVersion", gameVersion: save.gameVersion, latest })
  if (saves !== undefined && save.schema !== undefined && save.gameVersion === latest && save.schema !== saves.schema) {
    return Result.failure({ _tag: "SaveSchemaMismatch", gameVersion: save.gameVersion, expected: saves.schema, actual: save.schema })
  }
  let current = save
  for (const step of saves?.steps ?? []) {
    if (step.to <= current.gameVersion) continue
    const next = Snapshot.parse({ ...step.migrate(current), gameVersion: step.to })
    if (!next.ok) return next
    current = next.value
  }
  return Result.success(current)
}

/**
 * One system's runs, as the `schema-failure-unread` lint counts them on a
 * debug runtime; made at the system's first rejected raw write.
 */
interface WatchedSystem {
  /** How many of its runs returned without failing since then: a failure carries the value its run started with. */
  completed: number
  /** Whether it declares `local` state, the place where a Result can wait for the system's next run. */
  readonly keepsLocal: boolean
}

/** One system's `write-past-count` entry on a debug runtime; `run` is the last run counted. */
type CountedPastCount = { -readonly [Key in keyof Debug.WritePastCount]: Debug.WritePastCount[Key] } & { run: number }
/** One `non-number-written` entry on a debug runtime. */
type CountedNonNumber = { -readonly [Key in keyof Debug.NonNumberWrite]: Debug.NonNumberWrite[Key] }

/** The unread rejected raw writes of one system for one component or resource, on a debug runtime. */
interface UnreadFailures {
  readonly system: string
  readonly subject: string
  readonly runs: WatchedSystem
  count: number
  /**
   * The last run of the system that made a failure here (`runs.completed`
   * as it ran), the frame it ran in, and how many of its failures are unread;
   * then the same for the run with failures before it. `describe()` leaves
   * out the ones too recent to list, and no older run can be too recent.
   */
  run: number
  frame: number
  inRun: number
  earlierRun: number
  earlierFrame: number
  inEarlierRun: number
  /**
   * The failures whose issue the lint can show, since it must be the issue of
   * one that is unread and listed: of the last run, the first made after the
   * one remembered before it was read, and the last made; and one of an
   * earlier run. Three at most, however many failures there are.
   */
  first: WatchedWrite | undefined
  last: WatchedWrite | undefined
  older: WatchedWrite | undefined
}

/** One rejected raw write a debug runtime handed out: `settled` once it left its count (read, or its run rolled back). */
interface WatchedWrite {
  settled: boolean
  readonly run: number
  readonly frame: number
  readonly error: unknown
  readonly counted: UnreadFailures
}

/** The first issue of a rejected raw write on one line: its path, when it has one, then its message. */
const firstIssueLine = (error: unknown): string => {
  const issue = (error as Partial<DescriptorModule.SchemaIssues>).issues?.[0]
  if (issue === undefined) return "the schema rejected the value"
  const path = (issue.path ?? []).map((segment) => String(typeof segment === "object" && segment !== null ? segment.key : segment)).join(".")
  return path === "" ? issue.message : `${path}: ${issue.message}`
}

/** The key Node's `console.log` and `util.inspect` look up on a value they print; a name, not a platform call. */
const inspectSymbol = Symbol.for("nodejs.util.inspect.custom")
/** What Node prints for a watched failure: the plain failure. Reading `ok` and `error` here marks it read. */
function inspectWatchedFailure(this: Result.Failure<unknown>): Result.Failure<unknown> {
  return { ok: this.ok, error: this.error }
}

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
  readonly debug: Debug.Option | undefined
  readonly saves: Snapshot.Migrations | undefined
  readonly checkpoints: number
}): Runtime<S, Services, Resources, Root, Machines> => {
  const debugEnabled = options.debug !== undefined

  /**
   * With `debug`, the rejected raw writes (`setRaw`, `updateRaw`) whose
   * `Result` nothing has read yet, counted per system and component or
   * resource for the `schema-failure-unread` lint. `watchWrite` hands the
   * caller a copy of the failure whose `ok` and `error` getters take it out of
   * the count the first time either runs, so `describe()` lists what is unread
   * when it is called, and a Result read late leaves the lint. One entry per
   * system and subject, however long the session is. A release runtime has no
   * watcher and hands out each failure as it is made.
   *
   * An unread failure is listed once the code that holds it had its chance to
   * read it (`isListed`): the system that made it has completed a later run,
   * or, for a system without `local` state, a later tick has ended.
   */
  const unreadSchemaFailures = new Map<string, UnreadFailures>()
  /** The systems that made a rejected raw write, by name: their completed runs are counted from then on. */
  const watchedSystems = new Map<string, WatchedSystem>()
  /** The running system's entry of `watchedSystems`, when it has one, and whether it declares `local` state. */
  let runningRuns: WatchedSystem | undefined
  let runningKeepsLocal = false
  /**
   * The watched failures of the system run, or of the phase, that can still
   * roll back: a rollback takes the unread ones out of the count, since their
   * run never happened. Emptied when the next run starts.
   */
  const undecidedWrites: Array<WatchedWrite> = []
  let undecidedWritesPhase: object | undefined
  let undecidedWritesOfRun = 0
  /** Takes one watched failure out of the count, once: it was read, or its run was rolled back. */
  const settleWrite = (write: WatchedWrite): void => {
    if (write.settled) return
    write.settled = true
    const counted = write.counted
    counted.count -= 1
    if (write.run === counted.run) counted.inRun -= 1
    else if (write.run === counted.earlierRun) counted.inEarlierRun -= 1
  }
  const dropUndecidedWrites = (from: number): void => {
    for (let index = from; index < undecidedWrites.length; index++) settleWrite(undecidedWrites[index]!)
    undecidedWrites.length = from
  }
  const watchWrite: Cells.WatchFailure | undefined = !debugEnabled ? undefined : (subject, failure) => {
    const error = failure.error
    let runs = runningRuns
    if (runs === undefined) {
      runs = { completed: 0, keepsLocal: runningKeepsLocal }
      watchedSystems.set(runningSystem, runs)
      runningRuns = runs
    }
    const run = runs.completed
    const key = `${runningSystem}/${subject}`
    let counted = unreadSchemaFailures.get(key)
    if (counted === undefined) {
      counted = {
        system: runningSystem,
        subject,
        runs,
        count: 0,
        run,
        frame: frameCount,
        inRun: 0,
        earlierRun: -1,
        earlierFrame: -1,
        inEarlierRun: 0,
        first: undefined,
        last: undefined,
        older: undefined
      }
      unreadSchemaFailures.set(key, counted)
    } else if (counted.run !== run) {
      counted.earlierRun = counted.run
      counted.earlierFrame = counted.frame
      counted.inEarlierRun = counted.inRun
      counted.run = run
      counted.frame = frameCount
      counted.inRun = 0
      // The run before leaves one failure whose issue can be shown: an unread one, when it has one.
      if (counted.first?.settled === false) counted.older = counted.first
      else if (counted.last?.settled === false) counted.older = counted.last
      counted.first = undefined
    } else if (counted.frame !== frameCount) {
      // A run that failed and was rolled back completed nothing, so the next run has its index: it is still another
      // run, in a later frame, and its failures are listed from that frame on.
      counted.frame = frameCount
    }
    counted.count += 1
    counted.inRun += 1
    const write: WatchedWrite = { settled: false, run, frame: frameCount, error, counted }
    if (counted.first === undefined || counted.first.settled) counted.first = write
    counted.last = write
    undecidedWrites.push(write)
    // Own enumerable `ok` and `error`, as the plain failure has: a spread, `JSON.stringify`, `structuredClone`, and `toEqual` see the same value, and each reads both.
    const watched = {
      get ok() {
        settleWrite(write)
        return false as const
      },
      get error() {
        settleWrite(write)
        return error
      }
    }
    // Node's `console.log` and `util.inspect` print accessors as `[Getter]` without running them: this hands them the plain failure, which is a read.
    return Object.defineProperty(watched, inspectSymbol, { value: inspectWatchedFailure })
  }

  /** A restore and a rewind end the wait for every failure handed out so far. The systems' run counts go on: only their differences matter. */
  const forgetUnreadWrites = (): void => {
    undecidedWrites.length = 0
    unreadSchemaFailures.clear()
  }
  /**
   * Whether an unread failure of run `run` of a system, made in frame
   * `frame`, is listed, when `ended` frames have ended:
   * - the system has completed a later run: the run that made it and one
   *   more, where a system that kept the Result in `local` reads it;
   * - or the system declares no `local` state, so it has no place to keep a
   *   Result for its next run, and a later tick has ended. This is what
   *   lists the failure of a system that runs once.
   */
  const isListed = (runs: WatchedSystem, run: number, frame: number, ended: number): boolean =>
    runs.completed >= run + 2 || (!runs.keepsLocal && frame < ended)
  /** The unread failures that are listed, each with the first issue of one of them, when one of the three remembered is among them. */
  const unreadSchemaFailuresNow = (): Array<Debug.UnreadSchemaFailure> => {
    const ended = inTick || frameOpen ? frameCount - 1 : frameCount
    const unread: Array<Debug.UnreadSchemaFailure> = []
    for (const counted of unreadSchemaFailures.values()) {
      const { runs } = counted
      let listed = counted.count
      if (!isListed(runs, counted.run, counted.frame, ended)) listed -= counted.inRun
      if (!isListed(runs, counted.earlierRun, counted.earlierFrame, ended)) listed -= counted.inEarlierRun
      if (listed <= 0) continue
      let issue: string | undefined
      for (const write of [counted.first, counted.last, counted.older]) {
        if (write === undefined || write.settled || !isListed(runs, write.run, write.frame, ended)) continue
        issue = firstIssueLine(write.error)
        break
      }
      unread.push({ system: counted.system, subject: counted.subject, issue, count: listed })
    }
    return unread
  }

  /**
   * With `debug`, the two column writes the types let through, counted for the
   * `write-past-count` and `non-number-written` lints: one entry per system
   * and component (and, for a non-number, per kind of value and of write),
   * however long the session is. `watch` is what the world calls. A release
   * runtime makes none of this, and gives the world no watch.
   */
  const makeColumnWrites = () => {
    const pastCount = new Map<string, CountedPastCount>()
    const nonNumbers = new Map<string, CountedNonNumber>()
    /** The run `runSystem` is in, counted from the runtime's first: a run counts once for a component, whatever number of its columns and batches it overran. */
    let run = 0
    /**
     * The non-numbers the running system wrote with `queries.x.write` or
     * `update`, by key: counted when its run commits, dropped when it fails,
     * since its writes are rolled back then.
     */
    const ofRun = new Map<string, CountedNonNumber>()
    /**
     * What the runs of the open phase added to the two counts: a phase that is
     * undone takes it back, since its runs never happened. Emptied with
     * `undecidedWrites`, when a run starts outside that phase.
     */
    const undecided: Array<{ readonly pastCount: boolean; readonly key: string; readonly by: number }> = []
    const fieldNameAt = (ordinal: number, field: number): string | undefined =>
      field < 0 ? undefined : world.structFieldsAt(ordinal)?.[field]
    /** What a number column stores for a value: a `Float64Array` converts it as `Number(value)` does. */
    const numberStore = new Float64Array(1)
    /**
     * Whether what a number column stores for `value` is known without
     * running the game's code: `null`, `undefined`, a boolean, and a string
     * convert the same way every time. An object or an array converts through
     * its own `valueOf` or `toString`, and a bigint or a symbol makes the
     * write throw.
     */
    const converts = (value: unknown): boolean =>
      value === null || value === undefined || typeof value === "boolean" || typeof value === "string"
    /**
     * The value a save holds for component `ordinal` once `whole` is stored
     * (its number columns hold numbers), or `unknown` when a number field
     * holds a value whose conversion is not known.
     */
    const unknown = Symbol("unknown")
    const storedWhole = (ordinal: number, field: number, whole: unknown): unknown => {
      if (field < 0) {
        numberStore[0] = whole as number
        return numberStore[0]
      }
      const fields = world.structFieldsAt(ordinal)!
      const stored: Record<string, unknown> = { ...(whole as Record<string, unknown>) }
      for (let f = 0; f < fields.length; f++) {
        if (!world.isColumnF64(ordinal, f)) continue
        const given = stored[fields[f]!]
        if (typeof given === "number") continue
        if (!converts(given)) return unknown
        numberStore[0] = given as number
        stored[fields[f]!] = numberStore[0]
      }
      return stored
    }
    /** Whether a save of the component named `name` refuses `value`: what a devtools Session asks for its `save-breaking-value` warning. */
    const saveRefuses = (name: string, value: unknown): boolean => {
      try {
        const kept = saveRoundTrip("component", name, value)
        return !kept.ok && (kept.error._tag === "Invalid" || kept.error._tag === "Unencodable")
      } catch {
        // A schema that throws decides nothing, there as here.
        return false
      }
    }
    /**
     * Counts one non-number given to a number column, unless a devtools
     * Session warns about that write from the number the column then holds:
     * one write, one report.
     * - `non-finite-value`: a NaN that `write` or `update` stored is in the
     *   run's trace. One that a spawn or insert stored is not: the trace has
     *   the value the command was given.
     * - `out-of-range`: a number `write` or `update` stored outside the range
     *   the field declares. A command's value is checked as given, and a
     *   value that is no number is in no range.
     * - `save-breaking-value`: a number the save refuses (the Session checks
     *   the value stored in the world when the run or report reads it).
     */
    const countNonNumber = (
      counts: Map<string, CountedNonNumber>,
      system: string,
      ordinal: number,
      field: number,
      value: unknown,
      whole: unknown,
      by: CountedNonNumber["by"]
    ): void => {
      if (!converts(value)) return
      numberStore[0] = value as number
      const stored = numberStore[0]
      const component = world.nameAt(ordinal)
      const fieldName = fieldNameAt(ordinal, field)
      if (Number.isFinite(stored)) {
        if (by === "write" && fieldName !== undefined) {
          const range = metaOf(world.descriptorAt(ordinal))[fieldName]?.range
          if (range !== undefined && (stored < range[0] || stored > range[1])) return
        }
        const saved = storedWhole(ordinal, field, whole)
        if (saved === unknown) return
        if (saveRefuses(component, saved)) return
      } else if (by === "write") {
        return
      }
      const written = value === null ? "null" : value === undefined ? "undefined" : typeof value === "boolean" ? "boolean" : "string"
      const key = `${system}/${ordinal}/${field}/${written}/${by}`
      const counted = counts.get(key)
      if (counted !== undefined) {
        counted.count += 1
        return
      }
      counts.set(key, { system, component, field: fieldName, written, stored, by, count: 1 })
    }
    const watch: ColumnWatch = {
      pastCount(ordinal, field, index, rows) {
        const key = `${runningSystem}/${ordinal}`
        const counted = pastCount.get(key)
        if (counted === undefined) {
          pastCount.set(key, {
            system: runningSystem,
            component: world.nameAt(ordinal),
            field: fieldNameAt(ordinal, field),
            index,
            rows,
            frame: frameCount,
            runs: 1,
            run
          })
        } else if (counted.run !== run) {
          counted.runs += 1
          counted.run = run
        } else {
          return
        }
        if (phase !== undefined) undecided.push({ pastCount: true, key, by: 1 })
      },
      nonNumber(ordinal, field, value, whole, inRun) {
        if (inRun) countNonNumber(ofRun, runningSystem, ordinal, field, value, whole, "write")
        else countNonNumber(nonNumbers, commandOrigin, ordinal, field, value, whole, "command")
      }
    }
    return {
      watch,
      /** A system's run starts: `outsidePhase` when no phase that could still undo the earlier runs is open. */
      beginRun(outsidePhase: boolean): void {
        if (outsidePhase) undecided.length = 0
        run += 1
        if (ofRun.size > 0) ofRun.clear()
      },
      /** The run is committing: what it wrote past a batch's rows is still beside the copies its transaction made. */
      commitRun(): void {
        world.reportWritesPastCount()
        if (ofRun.size === 0) return
        for (const [key, made] of ofRun) {
          const counted = nonNumbers.get(key)
          if (counted === undefined) nonNumbers.set(key, made)
          else counted.count += made.count
          if (phase !== undefined) undecided.push({ pastCount: false, key, by: made.count })
        }
        ofRun.clear()
      },
      /** The open phase was undone: its runs count nothing. */
      dropUndecided(): void {
        for (const { pastCount: past, key, by } of undecided) {
          if (past) {
            const counted = pastCount.get(key)
            if (counted !== undefined && (counted.runs -= by) <= 0) pastCount.delete(key)
          } else {
            const counted = nonNumbers.get(key)
            if (counted !== undefined && (counted.count -= by) <= 0) nonNumbers.delete(key)
          }
        }
        undecided.length = 0
      },
      pastCountNow: (): Array<Debug.WritePastCount> => [...pastCount.values()].map(({ run: _run, ...counted }) => counted),
      nonNumbersNow: (): Array<Debug.NonNumberWrite> => [...nonNumbers.values()].map((counted) => ({ ...counted }))
    }
  }
  const columnWrites = debugEnabled ? makeColumnWrites() : undefined

  const world = makeWorld(options.schema, streamCapacity, debugEnabled, watchWrite, columnWrites?.watch)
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
      if (debugEnabled) deepFreeze(initial)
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
  const relationFailures = Streams.make<Relation.Relation.MutationFailure<Relation.Relation.Any, S, Root>>(streamCapacity)
  const droppedRelations = Streams.make<Relation.Relation.Dropped<Relation.Relation.Any, S, Root>>(streamCapacity)

  /**
   * Commands queued by systems and not yet applied, stored in a flat SoA
   * buffer and swapped with `applyingCommands` on `applyDeferred()` to avoid
   * per-command closures and array copies.
   */
  let pendingCommands = new CommandBuffer<S>()
  let applyingCommands = new CommandBuffer<S>()

  /**
   * Debug state. With `debug`, `pendingOrigins` names the system that
   * queued each pending command, in step with `pendingCommands`. Tracing is
   * on only while `observe` listeners are registered; untraced runs pay one
   * boolean check at each system, schedule, and marker boundary.
   */
  const pendingOrigins: Array<string> = []
  const traceListeners = new Set<(event: Debug.TraceEvent) => void>()
  let tracing = false
  let frameCount = 0
  /** Names of the schedules being run, outermost first, while tracing. */
  const schedulePath: Array<string> = []
  /** Effects of the command being applied, while tracing. */
  let commandEffects: Array<Debug.Effect> | undefined
  const scheduleNames = new Map<object, string>()
  const anonymousScheduleNames = new WeakMap<object, string>()
  let anonymousScheduleCount = 0
  // Only a debug runtime times anything; the clock is the one it was given.
  const hostClock: HostClockModule.HostClock = options.debug?.hostClock ?? { now: () => 0 }
  const now = (): number => hostClock.now()
  const emit = (event: Debug.TraceEvent): void => {
    for (const listener of traceListeners) listener(event)
  }
  const currentSchedule = (): string => schedulePath.length === 0 ? "(direct)" : schedulePath.join(" > ")
  const scheduleName = (schedule: object): string => {
    const named = scheduleNames.get(schedule) ?? anonymousScheduleNames.get(schedule)
    if (named !== undefined) return named
    anonymousScheduleCount += 1
    const name = `schedule#${anonymousScheduleCount}`
    anonymousScheduleNames.set(schedule, name)
    return name
  }
  interface DebugNames {
    readonly resources: ReadonlyMap<symbol, string>
    readonly events: ReadonlyMap<symbol, string>
    readonly machines: ReadonlyMap<symbol, string>
    readonly relations: ReadonlyMap<symbol, string>
  }
  /** Set once at the end of construction when `debug` is enabled. */
  let debugNames: DebugNames | undefined
  const recordEffect = (effect: Debug.Effect): void => {
    if (commandEffects !== undefined) commandEffects.push(effect)
  }

  const providedServices = { ...(options.services as unknown as Record<string, unknown>) } as unknown as Services
  const providedMachines = (options.machines ?? machines()) as unknown as Machines
  const machineDefinitionOrder = new Map(
    options.machineDefinitions.map((machine, index) => [machine.key, index] as const)
  )

  /** Machines the runtime was given an initial value for. */
  const providedMachineKeys = new Set<symbol>()
  for (const provision of machineEntries) {
    const initial = sharedValue(provision.machine, provision.initial)
    if (debugEnabled) deepFreeze(initial)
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
    if (tracing) {
      recordEffect({ kind: "relationFailure", entity: sourceId, relation: relation.name, error: error._tag })
    }
    relationFailures.append(relation.key, world.currentTick(), [
      RelationErrors.mutationFailure(
        relation,
        operation,
        world.entityIdOf(sourceId),
        world.entityIdOf(targetId),
        error
      )
    ])
  }

  // Every edge a target's despawn removes, however the despawn was queued:
  // one record per edge, read by `Game.System.readDroppedRelations`.
  world.setDroppedEdge((sourceId, relation, targetId) => {
    if (tracing) recordEffect({ kind: "relationDropped", entity: sourceId, relation: relation.name, target: targetId })
    droppedRelations.append(relation.key, world.currentTick(), [{
      relation,
      source: world.entityIdOf(sourceId),
      target: world.entityIdOf(targetId)
    }])
  })

  /**
   * With `debug`, the relations commands have tried to relate or
   * reorder, with the systems that queued those commands, for the
   * `relation-failure-never-read` lint. `commandOrigin` names the system whose
   * command is being applied.
   */
  const relationMutations = new Map<string, Set<string>>()
  let commandOrigin = "(unknown)"
  /**
   * With `debug`, what each system's applied commands did, as
   * `kind:name` (`spawns:Enemy`, `despawns:Enemy` for every component the
   * despawned entity had), and the systems that ran: for the
   * `command-permission-unused` lint.
   */
  const commandUses = new Map<string, Set<string>>()
  const ranSystems = new Set<string>()
  /** With `debug`, the system running now: who queued a next state. */
  let runningSystem = "(host)"
  /** With `debug`, next states one system queued and another replaced before the marker. */
  const nextStateReplacements = new Map<string, Debug.NextStateReplacement>()
  /**
   * With `debug`, the placements (schedule and step) where a system that
   * consumes a service ran, by service: for the observed
   * `service-consumed-twice` lint, which also covers unnamed schedules.
   */
  const consumedAt = new Map<string, Map<object, Map<number, string>>>()
  const consumesOf = new WeakMap<object, ReadonlyArray<string>>()
  const noteConsumed = (system: SystemDefinition<any, any, any>, schedule: object, index: number): void => {
    let names = consumesOf.get(system)
    if (names === undefined) {
      names = Object.values(system.spec.services as Record<string, { readonly descriptor: Descriptor.Any; readonly consumes?: true }>)
        .filter((access) => access.consumes === true)
        .map((access) => access.descriptor.name)
      consumesOf.set(system, names)
    }
    for (const name of names) {
      let bySchedule = consumedAt.get(name)
      if (bySchedule === undefined) {
        bySchedule = new Map()
        consumedAt.set(name, bySchedule)
      }
      let steps = bySchedule.get(schedule)
      if (steps === undefined) {
        steps = new Map()
        bySchedule.set(schedule, steps)
      }
      steps.set(index, system.name)
    }
  }
  const noteCommand = (kind: string, name: string): void => {
    let uses = commandUses.get(commandOrigin)
    if (uses === undefined) {
      uses = new Set()
      commandUses.set(commandOrigin, uses)
    }
    uses.add(`${kind}:${name}`)
  }
  const noteRelationMutation = (relation: Relation.Relation.Any): void => {
    let systems = relationMutations.get(relation.name)
    if (systems === undefined) {
      systems = new Set()
      relationMutations.set(relation.name, systems)
    }
    systems.add(commandOrigin)
  }

  /**
   * `Schema.requires`, checked when commands are applied. Types reject a
   * breaking command when they can see it; this catches the rest: a query
   * proof gone stale within one flush (another system's command applied in
   * between), erased types, and raw ids. A breaking command is skipped
   * whole, traced, and reported by the `requirement-violated` lint.
   */
  const requirements = requirementIndex(options.schema)
  /** With `debug`, skipped commands by system, command, and requirement, for the lint. */
  const requirementViolations = new Map<string, Debug.RequirementViolation>()
  const violateRequirement = (
    command: Debug.RequirementViolation["command"],
    entity: number,
    [component, missing]: readonly [string, string]
  ): void => {
    if (tracing) recordEffect({ kind: "requirementViolated", entity, command, component, missing })
    if (debugEnabled) {
      const key = `${commandOrigin}/${command}/${component}/${missing}`
      const seen = requirementViolations.get(key)
      requirementViolations.set(key, { system: commandOrigin, command, component, missing, entity, count: (seen?.count ?? 0) + 1 })
    }
  }
  const streamLosses = new Map<string, Debug.StreamLoss>()
  const watchStreamLoss = <V extends { all(): unknown; lagged(): boolean }>(view: V, system: string, stream: string, paused: boolean): V => {
    const key = `${system}/${stream}`
    const entry = (): { -readonly [K in keyof Debug.StreamLoss]: Debug.StreamLoss[K] } => {
      let found = streamLosses.get(key)
      if (found === undefined) {
        found = { system, stream, lostRuns: 0, checksLagged: false, paused }
        streamLosses.set(key, found)
      }
      return found
    }
    return {
      ...view,
      all: () => {
        const status = entry()
        if (view.lagged()) status.lostRuns += 1
        return view.all()
      },
      lagged: () => {
        entry().checksLagged = true
        return view.lagged()
      }
    }
  }
  const staleTargets = new Map<string, Debug.StaleTarget>()
  const reportStaleTarget = (command: Debug.StaleTarget["command"], entity: number): void => {
    if (tracing) recordEffect({ kind: "staleTarget", entity, command })
    if (debugEnabled) {
      const key = `${commandOrigin}/${command}`
      const seen = staleTargets.get(key)
      staleTargets.set(key, { system: commandOrigin, command, entity, count: (seen?.count ?? 0) + 1 })
    }
  }
  const holds = (id: number) => {
    const live = world.isLive(id)
    return (descriptor: Descriptor<"component", string, any>): boolean =>
      live && world.has(id, world.ordinalOf(descriptor))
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
   * With `debug`, as a spawn or insert is applied: tells the world's column
   * watch each value the command stores. Of two entries for one component the
   * last is the one stored.
   */
  const watchAppliedValues = (components: ReadonlyArray<Entity.StagedComponent>): void => {
    const watchValue = world.watchSpawnedValue
    if (watchValue === undefined) return
    for (let i = 0; i < components.length; i++) {
      const descriptor = components[i]![0]
      let replaced = false
      for (let later = i + 1; later < components.length; later++) {
        if (components[later]![0] === descriptor) {
          replaced = true
          break
        }
      }
      if (!replaced) watchValue(world.ordinalOf(descriptor), components[i]![1])
    }
  }

  /**
   * World adapter used by deferred commands.
   */
  const commandWorld: Command.InternalWorld<S> = {
    spawnEntity(id, components) {
      if (!requirements.empty) {
        const missing = missingIn(components, () => false)
        if (missing !== undefined) {
          violateRequirement("spawn", id, missing)
          return false
        }
      }
      if (debugEnabled) {
        for (let i = 0; i < components.length; i++) noteCommand("spawns", components[i]![0].name)
        watchAppliedValues(components)
      }
      world.spawnEntity(id, components)
      return true
    },
    destroyEntity(id) {
      if (debugEnabled) {
        if (world.isLive(id)) world.forEachHeld(id, (ordinal) => noteCommand("despawns", world.descriptorAt(ordinal).name))
      }
      world.destroyEntity(id)
    },
    assignEntityScope(id, scope) {
      world.assignEntityScope(id, scope.key)
    },
    destroyEntityScope(scope) {
      if (debugEnabled) noteCommand("despawnsScope", scope.name)
      world.destroyEntityScope(scope.key)
    },
    removeComponents(id, descriptors) {
      if (!requirements.empty && world.isLive(id)) {
        const held = holds(id)
        for (const descriptor of descriptors) {
          for (const requirer of requirements.requiredBy.get(descriptor.name) ?? []) {
            if (held(requirer) && !descriptors.some((removed) => removed.name === requirer.name)) {
              violateRequirement("remove", id, [requirer.name, descriptor.name])
              return
            }
          }
        }
      }
      if (debugEnabled) {
        for (let i = 0; i < descriptors.length; i++) noteCommand("removes", descriptors[i]!.name)
      }
      world.removeComponents(id, descriptors)
    },
    insertComponents(id, entries) {
      if (!requirements.empty && world.isLive(id)) {
        const missing = missingIn(entries, holds(id))
        if (missing !== undefined) {
          violateRequirement("insert", id, missing)
          return
        }
      }
      if (debugEnabled) {
        for (let i = 0; i < entries.length; i++) noteCommand("inserts", entries[i]![0].name)
        // An insert on an entity that is gone stores nothing.
        if (world.isLive(id)) watchAppliedValues(entries)
      }
      world.insertComponents(id, entries)
    },
    reportStaleTarget(command, id) {
      reportStaleTarget(command, id)
    },
    tryRelate(id, relation, target) {
      if (debugEnabled) {
        noteRelationMutation(relation)
        noteCommand("relates", relation.name)
      }
      const result = world.tryRelate(id, relation, target)
      if (!result.ok) {
        appendRelationFailure(relation, "relate", id, target, result.error)
      }
      return result
    },
    unrelate(id, relation) {
      if (debugEnabled) noteCommand("relates", relation.name)
      world.unrelate(id, relation)
    },
    reorderChildren(id, relation, children) {
      if (debugEnabled) {
        noteRelationMutation(relation)
        noteCommand("relates", relation.name)
      }
      const result = world.reorderChildren(id, relation, children.map((child) => child))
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

  const entityId = (id: number): Entity.EntityId<S, Root> => world.entityIdOf(id)

  /**
   * Change-detection state of one system (or inspector): `since` is the tick
   * of its previous completed run, which `added`/`changed` filters and
   * removed/despawned reads compare against.
   *
   * Stream reads (events, transition events, relation failures) use their own
   * cursor, because a system skipped by its run conditions discards the
   * messages published meanwhile but keeps its change-detection position.
   */
  interface ReaderState extends Streams.Cursor {
    since: number
    lastRun: number
    streamSince: number
    streamLastRun: number
    /** Tick at which the reader first ran; drops before it are not losses. */
    readonly registeredAt: number
    /**
     * What rewinds changed since the reader's previous completed run, when
     * it is not in the schedule they rewound: seen on its next completed
     * run, on top of its change ticks.
     */
    reverts: Reverts | undefined
    /** Internal stamp used during `rewind` to avoid allocating an `inside` Set. */
    rewindMark: number
  }

  /** {@link QueryReverts}, per component ordinal the removals (and the despawns) a rewind made, and the resource slots it put back. */
  interface Reverts extends QueryReverts {
    readonly removed: Map<number, Set<number>>
    readonly despawned: Set<number>
    readonly resources: Set<number>
  }

  const relatedTarget = (
    target: Entity.EntityId<S, Root>,
    relation: Relation.Relation.Any
  ): Result.Result<Entity.EntityId<S, Root>, Relation.Relation.LookupError> => {
    if (!world.hasRecord(target)) {
      return Result.failure(RelationErrors.missingEntityError(target))
    }
    const targetId = world.relationTarget(relation, target)
    if (targetId === undefined) {
      return Result.failure(RelationErrors.missingRelationError(target, relation.name))
    }
    return Result.success(entityId(targetId))
  }

  const makeLookup = (): LookupApi<S, Root> => {
    // Ids only: `Entity.IdArg` only narrows compile-time error messages.
    const lookup = {
    related: relatedTarget,
    relatedSources(target: Entity.EntityId<S, Root>, relation: Relation.Relation.Any) {
      if (!world.hasRecord(target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      return Result.success(world.relatedSourceIds(relation, target).map(entityId))
    },
    ancestors(target: Entity.EntityId<S, Root>, relation: Relation.Relation.Hierarchy) {
      if (!world.hasRecord(target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      const ancestors: Array<Entity.EntityId<S, Root>> = []
      let current = world.relationTarget(relation, target)
      while (current !== undefined) {
        ancestors.push(entityId(current))
        current = world.relationTarget(relation, current)
      }
      return Result.success(ancestors)
    },
    descendants(target: Entity.EntityId<S, Root>, relation: Relation.Relation.Hierarchy, options?: { readonly order?: "breadth" | "depth" }) {
      if (!world.hasRecord(target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      const sourcesMap = world.relatedSourcesMap(relation)
      if (sourcesMap === undefined) return Result.success([])
      const rootChildren = sourcesMap.get(target)
      if (rootChildren === undefined || rootChildren.length === 0) return Result.success([])
      const descendants: Array<Entity.EntityId<S, Root>> = []
      if (options?.order === "breadth") {
        const pending = rootChildren.slice()
        for (let index = 0; index < pending.length; index++) {
          const nextId = pending[index]!
          descendants.push(nextId as Entity.EntityId<S, Root>)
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
          descendants.push(nextId as Entity.EntityId<S, Root>)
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
    root(target: Entity.EntityId<S, Root>, relation: Relation.Relation.Hierarchy) {
      if (!world.hasRecord(target)) {
        return Result.failure(RelationErrors.missingEntityError(target))
      }
      let current: number = target
      let parentId = world.relationTarget(relation, current)
      while (parentId !== undefined) {
        current = parentId
        parentId = world.relationTarget(relation, current)
      }
      return Result.success(entityId(current))
    }
  }
    return lookup as unknown as LookupApi<S, Root>
  }

  class QueryHandle<Q extends Query.Query.Any<Root>> {
    readonly query: Q
    readonly reader: ReaderState
    readonly lookup: LookupApi<S, Root>
    readonly bound: ReturnType<typeof queries.bindQuery>
    readonly queried: { accessed: boolean }

    constructor(
      query: Q,
      reader: ReaderState,
      lookup: LookupApi<S, Root>,
      queried: { accessed: boolean }
    ) {
      this.query = query
      this.bound = queries.bindQuery(query)
      this.reader = reader
      this.lookup = lookup
      this.queried = queried
    }

    each(): ReadonlyArray<QueryBatch<S, Q>> {
      this.queried.accessed = true
      return this.bound.each(this.reader.since, this.reader.reverts) as unknown as ReadonlyArray<QueryBatch<S, Q>>
    }

    eachById(visit: (batch: QueryBatch<S, Q>, index: number, stop: () => void) => void): void {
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

    read(target: Entity.EntityId<S, Query.Query.Root<Q>>, slot: string) {
      return this.bound.read(target, slot)
    }

    write(target: Entity.EntityId<S, Query.Query.Root<Q>>, slot: string, value: unknown) {
      this.bound.write(target, slot, value)
    }

    update(target: Entity.EntityId<S, Query.Query.Root<Q>>, slot: string, fnOrChange: unknown) {
      return this.bound.update(target, slot, fnOrChange)
    }

    transition(
      target: Entity.EntityId<S, Query.Query.Root<Q>>,
      slot: string,
      move: { readonly from: string; readonly to: string; readonly data?: object }
    ) {
      return this.bound.transition(target, slot, move)
    }

    setRaw(target: Entity.EntityId<S, Query.Query.Root<Q>>, slot: string, raw: unknown) {
      return this.bound.setRaw(target, slot, raw)
    }

    updateRaw(target: Entity.EntityId<S, Query.Query.Root<Q>>, slot: string, fn: (current: unknown) => unknown) {
      return this.bound.updateRaw(target, slot, fn)
    }

    get(target: Entity.EntityId<S, Query.Query.Root<Q>> | Entity.Handle<Root, any>) {
      this.queried.accessed = true
      return this.bound.get(target, this.reader.since, this.reader.reverts) as unknown as Result.Result<QueryMatch<S, Q>, Query.Query.LookupError>
    }

    private matching(ids: ReadonlyArray<Entity.EntityId<S, Root>>): Array<QueryMatch<S, Q>> {
      const matches: Array<QueryMatch<S, Q>> = []
      for (let i = 0; i < ids.length; i++) {
        const resolved = this.bound.get(ids[i]!, this.reader.since, this.reader.reverts)
        if (resolved.ok) matches.push(resolved.value as unknown as QueryMatch<S, Q>)
      }
      return matches
    }

    children(target: Entity.EntityId<S, Query.Query.Root<Q>>, relation: Relation.Relation.Any) {
      this.queried.accessed = true
      if (!world.hasRecord(target)) return Result.failure(RelationErrors.missingEntityError(target))
      return Result.success(this.matching(world.relatedSourceIds(relation, target).map(entityId)))
    }

    descendants(target: Entity.EntityId<S, Query.Query.Root<Q>>, relation: Relation.Relation.Hierarchy, options?: { readonly order?: "depth" | "breadth" }) {
      this.queried.accessed = true
      const ids = this.lookup.descendants(target, relation as never, options)
      return ids.ok ? Result.success(this.matching(ids.value)) : ids
    }

    single() {
      this.queried.accessed = true
      return this.bound.single(this.reader.since, this.reader.reverts) as unknown as Result.Result<QueryMatch<S, Q>, Query.Query.SingleError>
    }

    singleOptional() {
      this.queried.accessed = true
      return this.bound.singleOptional(this.reader.since, this.reader.reverts) as unknown as Result.Result<QueryMatch<S, Q> | undefined, Query.Query.MultipleEntitiesError>
    }

    rows(): Array<QueryRow<S, Q>> {
      return queries.rows(this.query, this.reader.since, this.reader.reverts) as unknown as Array<QueryRow<S, Q>>
    }
  }

  const makeQueryHandle = <Q extends Query.Query.Any<Root>>(
    query: Q,
    reader: ReaderState,
    lookup: LookupApi<S, Root>,
    queried: { accessed: boolean }
  ): QueryIteration<S, Q> & QueryLookups<S, Q> =>
    new QueryHandle(query, reader, lookup, queried) as unknown as QueryIteration<S, Q> & QueryLookups<S, Q>

  /**
   * Journal for the running system's queued machine writes and emitted events.
   * Resource and committed-machine writes use flat indexed journals
   * (`resourceStore` and `machineDirty`); component writes are journaled by the
   * world.
   */
  const absentValue = Symbol("ritmo/absent-value")
  const machineOriginals = new Map<symbol, { value: unknown; skipIfSame: boolean } | typeof absentValue>()
  interface EventSlot {
    readonly key: symbol
    batch: Array<unknown> | undefined
  }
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
    if (components) world.beginTransaction()
    resourceStore.txId += 1
    resourceStore.dirtyCount = 0
    machineDirtyCount = 0
  }

  const commitSystemTransaction = (components = true): void => {
    if (components) world.commitTransaction()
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
        const nowTick = world.currentTick()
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
      const published = world.advanceTick()
      for (let i = 0; i < dirtyEventCount; i++) {
        const slot = dirtyEventSlots[i]!
        events.append(slot.key, published, slot.batch!)
        slot.batch = undefined
      }
      dirtyEventCount = 0
    }
  }

  const rollbackSystemTransaction = (components = true): void => {
    if (components) world.rollbackTransaction()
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
      tick: world.currentTick(),
      commands: pendingCommands.length,
      origins: pendingOrigins.length,
      resources: new Map(),
      resourceChangedAt: new Map(),
      machines: new Map(),
      committedMachines: new Map(),
      readers: new Map()
    }
    phase = opened
    world.beginPhase()
    let result: Result.Result<void, SystemFailure> | undefined
    try {
      result = run()
    } finally {
      phase = undefined
      if (result?.ok === true) {
        world.commitPhase()
      } else {
        world.rollbackPhase()
        // The rejected writes of the systems this phase undoes belong to runs that never happened: none stays counted as unread.
        if (debugEnabled && undecidedWritesPhase === opened) {
          dropUndecidedWrites(0)
          columnWrites?.dropUndecided()
        }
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
        pendingOrigins.length = opened.origins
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
      watchWrite === undefined ? undefined : { subject: descriptor.name, watch: watchWrite },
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
        if (debugEnabled) deepFreeze(value)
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

  const makeRemovedReadView = (descriptor: Descriptor<"component", string, any>, reader: ReaderState): RemovedReadView<S, Root> => {
    const ordinal = world.ordinalOf(descriptor)
    return {
      all() {
        const logged = world.removedSince(ordinal, reader.since)
        const reverted = reader.reverts?.removed.get(ordinal)
        if (reverted === undefined) return logged.map(entityId)
        // A rewind's removals count only for what is still without the component.
        const ids = [...logged]
        const seen = new Set(logged)
        for (const id of [...reverted].sort((left, right) => left - right)) {
          if (seen.has(id) || world.has(id, ordinal)) continue
          seen.add(id)
          ids.push(id)
        }
        return ids.map(entityId)
      },
      lagged() {
        return world.removedLagged(ordinal, reader.since, reader.registeredAt)
      }
    }
  }

  const makeDespawnedReadView = (reader: ReaderState): DespawnedReadView<S, Root> => ({
    all() {
      const logged = world.despawnedSince(reader.since)
      const reverted = reader.reverts?.despawned
      if (reverted === undefined) return logged.map(entityId)
      // A rewind's despawns count only for entities that are still gone.
      const ids = [...logged]
      const seen = new Set(logged)
      for (const id of [...reverted].sort((left, right) => left - right)) {
        if (seen.has(id) || world.hasRecord(id)) continue
        seen.add(id)
        ids.push(id)
      }
      return ids.map(entityId)
    },
    lagged() {
      return world.despawnedLagged(reader.since, reader.registeredAt)
    }
  })

  const makeRelationFailureReadView = <R extends Relation.Relation.Any>(
    relation: R,
    reader: ReaderState
  ): RelationFailureReadView<R, S, Root> => ({
    all() {
      return relationFailures.since(relation.key, reader.streamSince) as unknown as ReadonlyArray<Relation.Relation.MutationFailure<R, S, Root>>
    },
    lagged() {
      return relationFailures.lagged(relation.key, reader.streamSince, reader.registeredAt)
    }
  })

  const makeDroppedRelationReadView = <R extends Relation.Relation.Any>(
    relation: R,
    reader: ReaderState
  ): DroppedRelationReadView<R, S, Root> => ({
    all() {
      return droppedRelations.since(relation.key, reader.streamSince) as unknown as ReadonlyArray<Relation.Relation.Dropped<R, S, Root>>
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
        if (debugEnabled) deepFreeze(next)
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
    if (debugEnabled) {
      deepFreeze(value)
      // A set from a transition schedule waits for the next marker: it replaces nothing queued for this one.
      if (previous?.by !== undefined && previous.by !== runningSystem && !sameValue(previous.value, value) && activeTransitions.size === 0) {
        const key = `${stateMachine.name}/${previous.by}/${runningSystem}/${JSON.stringify(previous.value)}/${JSON.stringify(value)}`
        const seen = nextStateReplacements.get(key)
        nextStateReplacements.set(key, {
          machine: stateMachine.name,
          replaced: { system: previous.by, value: previous.value as Machine.AnyValue },
          by: { system: runningSystem, value: value as Machine.AnyValue },
          count: (seen?.count ?? 0) + 1
        })
      }
      pendingMachines.set(stateMachine.key, { value, skipIfSame, by: runningSystem, ...(from === undefined ? {} : { from }), ...(first === undefined ? {} : { first }) })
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
        world.beginRun()
        try {
          return condition.projection.read(context as never) === true
        } finally {
          world.endRun()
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
      debugEnabled ? watchStreamLoss(view, system.name, stream, paused) : view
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
            commands = commandView(queue, serial, world.invocation, world.isRunActive)
          }
          return commands
        }
      })
    }
    return context as SystemContext<any>
  }

  interface SystemSlot {
    readonly context: SystemContext<any>
    /** The system's command queue (its context's `commands`, unchecked). */
    readonly commands: FastCommandQueue<S, Root>
    readonly reader: ReaderState
    readonly queried: { accessed: boolean }
  }

  const slots = new WeakMap<SystemDefinition<any, any, any>, SystemSlot>()
  /** Bumped whenever `forgetSlot` drops a system slot, invalidating compiled schedule caches. */
  let slotEpoch = 0
  /** Every reader, for what a rewind changed for those outside the rewound schedule. */
  const allReaders = new Set<ReaderState>()
  /** Slots of systems with `local` state, rebuilt on `restore`. */
  const localSlots: Array<{ readonly slot: SystemSlot; readonly make: () => unknown }> = []
  /** Stream readers by cursor, for `debug.streams()`. */
  const streamReaders = new Map<Streams.Cursor, { readonly system: string; readonly reader: ReaderState }>()

  interface ReadStream {
    readonly kind: "event" | "transitionEvent" | "relationFailure" | "droppedRelation"
    readonly store: Streams.Streams<unknown>
    readonly key: symbol
    readonly name: string
  }

  /** The streams a system reads, for tracing. */
  const readStreamsOf = (system: SystemDefinition<any, any, any>): Array<ReadStream> => {
    const spec = system.spec
    const result: Array<ReadStream> = []
    for (const access of Object.values(spec.events as Record<string, { readonly mode: string; readonly descriptor: Descriptor.Any }>)) {
      if (access.mode === "read") result.push({ kind: "event", store: events, key: access.descriptor.key, name: access.descriptor.name })
    }
    for (const access of Object.values(spec.transitionEvents as Record<string, { readonly machine: Machine.StateMachine.Any }>)) {
      result.push({ kind: "transitionEvent", store: transitionEvents, key: access.machine.key, name: access.machine.name })
    }
    for (const access of Object.values(spec.relationFailures as Record<string, { readonly relation: Relation.Relation.Any }>)) {
      result.push({ kind: "relationFailure", store: relationFailures, key: access.relation.key, name: access.relation.name })
    }
    for (const access of Object.values(spec.droppedRelations as Record<string, { readonly relation: Relation.Relation.Any }>)) {
      result.push({ kind: "droppedRelation", store: droppedRelations, key: access.relation.key, name: access.relation.name })
    }
    return result
  }

  const missedReads = (system: SystemDefinition<any, any, any>, reader: ReaderState): Array<Debug.MissedRead> => {
    const missed: Array<Debug.MissedRead> = []
    for (const stream of readStreamsOf(system)) {
      if (stream.store.lagged(stream.key, reader.streamSince, reader.registeredAt)) {
        missed.push({ kind: stream.kind, stream: stream.name })
      }
    }
    for (const access of Object.values(system.spec.removed as Record<string, { readonly descriptor: Descriptor<"component", string, any> }>)) {
      if (world.removedLagged(world.ordinalOf(access.descriptor), reader.since, reader.registeredAt)) {
        missed.push({ kind: "removed", stream: access.descriptor.name })
      }
    }
    if (Object.keys(system.spec.despawned).length > 0 && world.despawnedLagged(reader.since, reader.registeredAt)) {
      missed.push({ kind: "despawned", stream: "despawned" })
    }
    return missed
  }

  const traceSystem = (
    system: SystemDefinition<any, any, any>,
    reader: ReaderState,
    tick: number,
    started: number,
    outcome: Debug.SystemEvent["outcome"],
    error: unknown,
    commandTags: ReadonlyArray<string>
  ): Debug.SystemEvent => {
    const names = debugNames!
    const writes: Array<Debug.ComponentWrite> = []
    world.forEachJournaled((entity, ordinal, before, after) => {
      writes.push({ entity, component: world.descriptorAt(ordinal).name, before, after })
    })
    const resourceWrites: Array<Debug.ResourceWrite> = []
    for (let i = 0; i < resourceStore.dirtyCount; i++) {
      const slot = resourceStore.dirty[i]!
      const descriptor = resourceDescriptors[slot]!
      resourceWrites.push({
        resource: names.resources.get(descriptor.key) ?? descriptor.name,
        before: resourceStore.originalPresent[slot] === 0 ? undefined : Cells.readOriginalSlotValue(resourceStore, slot),
        after: Cells.readSlotValue(resourceStore, slot)
      })
    }
    const emitted: Array<Debug.EventEmit> = []
    for (let i = 0; i < dirtyEventCount; i++) {
      const slot = dirtyEventSlots[i]!
      emitted.push({ event: names.events.get(slot.key) ?? "?", values: slot.batch! })
    }
    const nextStates: Array<Debug.NextStateWrite> = []
    for (const key of machineOriginals.keys()) {
      nextStates.push({ machine: names.machines.get(key) ?? "?", value: pendingMachines.get(key)?.value as Machine.AnyValue | undefined })
    }
    const machineWrites: Array<Debug.MachineWrite> = []
    for (let i = 0; i < machineDirtyCount; i++) {
      const slot = machineDirty[i]!
      const machine = machineBySlot[slot]!
      machineWrites.push({
        machine: names.machines.get(machine.key) ?? machine.name,
        before: committedMachineOriginals[slot] as Machine.AnyValue,
        after: machineCurrent[slot] as Machine.AnyValue
      })
    }
    return {
      type: "system",
      frame: frameCount,
      tick,
      schedule: currentSchedule(),
      system: system.name,
      outcome,
      ...(outcome === "ok" ? {} : { error }),
      ms: HostClockModule.elapsed(started, now()),
      writes,
      resources: resourceWrites,
      events: emitted,
      machines: machineWrites,
      nextStates,
      commands: commandTags,
      missed: missedReads(system, reader)
    }
  }

  const traceSkipped = (
    system: SystemDefinition<any, any, any>,
    condition: Machine.Condition,
    reader: ReaderState | undefined,
    held: boolean
  ): void => {
    const discarded: Array<{ readonly stream: string; readonly count: number }> = []
    if (reader !== undefined && !held) {
      for (const stream of readStreamsOf(system)) {
        const count = stream.store.since(stream.key, reader.streamLastRun).length
        if (count > 0) discarded.push({ stream: stream.name, count })
      }
    }
    emit({
      type: "system.skipped",
      frame: frameCount,
      tick: world.currentTick(),
      schedule: currentSchedule(),
      system: system.name,
      condition: DebugInternal.renderCondition(condition),
      held,
      discarded
    })
  }

  /**
   * Systems hold stream and removed/despawned entries until they have read
   * them; inspectors are evaluated on demand, so they do not (and report
   * `lagged` instead).
   */
  const registerStreamReader = (system: SystemDefinition<any, any, any>, reader: ReaderState): void => {
    if (debugEnabled) streamReaders.set(reader, { system: system.name, reader })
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
      world.registerRemovedReader(world.ordinalOf(access.descriptor), reader)
    }
    if (Object.keys(spec.despawned).length > 0) world.registerDespawnedReader(reader)
  }

  /** Gated copies (`Schedule.when`) share the state of the system they copy. */
  const stateKey = (system: SystemDefinition<any, any, any>): SystemDefinition<any, any, any> => system.base ?? system

  const slotOf = (system: SystemDefinition<any, any, any>, holdsStreams: boolean): SystemSlot => {
    const key = stateKey(system)
    let slot = slots.get(key)
    if (!slot) {
      const reader: ReaderState = { since: 0, lastRun: 0, streamSince: 0, streamLastRun: 0, registeredAt: world.currentTick(), reverts: undefined, rewindMark: 0 }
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
      const commands = makeFastCommands<S, Root>(world.allocateEntity, isValidQueryTarget, debugEnabled ? deepFreeze : undefined)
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
    streamReaders.delete(reader)
    events.unregister(reader)
    transitionEvents.unregister(reader)
    relationFailures.unregister(reader)
    droppedRelations.unregister(reader)
    world.unregisterLifecycleReader(reader)
  }

  const succeeded = Result.success(undefined)

  /**
   * Runs one system atomically when its run conditions pass.
   *
   * On success its writes are committed and its commands queued. On an
   * expected failure its ECS writes are rolled back and its commands dropped.
   * A thrown defect is rethrown after the same rollback.
   */
  const runSystem = (system: SystemDefinition<any, any, any>, schedule: object, index: number): Result.Result<void, SystemFailure> => {
    for (const condition of system.spec.when as ReadonlyArray<Machine.Condition>) {
      if (!evaluateCondition(condition)) {
        // A skipped system discards the messages published meanwhile, so it
        // neither holds them nor receives a backlog when it runs again.
        const skipped = slotOf(system, true)
        if (tracing) traceSkipped(system, condition, skipped.reader, false)
        journalReader(skipped.reader)
        skipped.reader.streamLastRun = world.currentTick()
        return succeeded
      }
    }
    for (const condition of system.spec.pauseWhile as ReadonlyArray<Machine.Condition>) {
      if (evaluateCondition(condition)) {
        // A paused system keeps its stream cursor, so it holds the messages
        // published meanwhile and reads them when the pause ends. The slot is
        // made now, so entries published before its first run are held too.
        const paused = slotOf(system, true)
        if (tracing) traceSkipped(system, condition, paused.reader, true)
        return succeeded
      }
    }
    const { context, commands, reader, queried } = slotOf(system, true)
    queried.accessed = false
    if (debugEnabled) {
      ranSystems.add(system.name)
      runningSystem = system.name
      noteConsumed(system, schedule, index)
      // The watched failures of earlier runs are decided, unless this run's phase can still undo them.
      const outsidePhase = phase === undefined || undecidedWritesPhase !== phase
      if (outsidePhase) {
        undecidedWrites.length = 0
        undecidedWritesPhase = phase
      }
      columnWrites?.beginRun(outsidePhase)
      undecidedWritesOfRun = undecidedWrites.length
      runningRuns = watchedSystems.size === 0 ? undefined : watchedSystems.get(system.name)
      runningKeepsLocal = system.spec.local !== undefined
    }
    journalReader(reader)
    // Changes stamped after the previous completed run are visible to this run.
    reader.since = reader.lastRun
    reader.streamSince = reader.streamLastRun
    const thisRun = world.advanceTick()
    const started = tracing ? now() : 0
    beginSystemTransaction()
    if (columnWrites !== undefined) world.watchTransaction()
    let outcome: Result.Result<unknown, unknown>
    world.beginRun()
    try {
      outcome = system.run(context) ?? succeeded
      if (world.reservationFailed()) outcome = Result.failure({ _tag: "EntityIdExhausted" })
    } catch (defect) {
      if (!world.isExhaustion(defect)) {
        world.endRun()
        if (tracing) emit(traceSystem(system, reader, thisRun, started, "defect", defect, commands.buffer.tags()))
        rollbackSystemTransaction()
        commands.discard()
        if (debugEnabled) dropUndecidedWrites(undecidedWritesOfRun)
        throw defect
      }
      outcome = Result.failure({ _tag: "EntityIdExhausted" })
    }
    world.endRun()
    if (!outcome.ok) {
      if (tracing) emit(traceSystem(system, reader, thisRun, started, "failed", outcome.error, commands.buffer.tags()))
      rollbackSystemTransaction()
      commands.discard()
      if (debugEnabled) dropUndecidedWrites(undecidedWritesOfRun)
      return Result.failure({ kind: "SystemFailure", system: system.name, error: outcome.error })
    }
    const traced = tracing ? traceSystem(system, reader, thisRun, started, "ok", undefined, commands.buffer.tags()) : undefined
    if (columnWrites !== undefined) columnWrites.commitRun()
    commitSystemTransaction()
    // A completed run: the unread failures of the system's runs before this one are now listed.
    if (runningRuns !== undefined) runningRuns.completed += 1
    // A failed run leaves `lastRun` unchanged, so the next run sees the same changes again.
    reader.lastRun = thisRun
    reader.streamLastRun = thisRun
    reader.reverts = undefined
    const drained = commands.buffer.drainInto(pendingCommands)
    commands.resetSpawns()
    if (debugEnabled && drained > 0) {
      for (let i = 0; i < drained; i++) pendingOrigins.push(system.name)
    }
    if (traced !== undefined) emit(traced)
    return succeeded
  }

  const applyDeferred = (marker: Debug.DeferredEvent["marker"] = "applyDeferred"): void => {
    world.advanceTick()
    const count = pendingCommands.length
    if (count === 0) return
    // Swap buffers so `pendingCommands` is empty during execution with zero allocations.
    const batch = pendingCommands
    pendingCommands = applyingCommands
    applyingCommands = batch
    const kinds = batch.kinds
    const ids = batch.ids
    const argA = batch.argA
    const argB = batch.argB
    if (!tracing) {
      if (!debugEnabled) {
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
      const origins = pendingOrigins.splice(0, pendingOrigins.length)
      try {
        for (let index = 0; index < count; index++) {
          commandOrigin = origins[index] ?? "(unknown)"
          applyCommand(commandWorld, kinds[index]!, ids[index]!, argA[index], argB[index])
        }
      } finally {
        batch.clear()
      }
      return
    }
    const origins = pendingOrigins.splice(0, pendingOrigins.length)
    const applied: Array<Debug.AppliedCommand> = []
    try {
      for (let index = 0; index < count; index++) {
        const effects: Array<Debug.Effect> = []
        commandEffects = effects
        commandOrigin = origins[index] ?? "(unknown)"
        try {
          applyCommand(commandWorld, kinds[index]!, ids[index]!, argA[index], argB[index])
        } finally {
          commandEffects = undefined
        }
        applied.push({ tag: commandTag(kinds[index]!), system: origins[index] ?? "(unknown)", effects })
      }
    } finally {
      batch.clear()
    }
    if (applied.length > 0) {
      emit({ type: "deferred", frame: frameCount, tick: world.currentTick(), schedule: currentSchedule(), marker, commands: applied })
    }
  }

  /** Runs `run` as the named schedule in traces. */
  const traceSchedule = (name: string, run: () => Result.Result<void, SystemFailure>): Result.Result<void, SystemFailure> => {
    schedulePath.push(name)
    const scheduleLabel = currentSchedule()
    emit({ type: "schedule.start", frame: frameCount, schedule: scheduleLabel })
    const started = now()
    let result: Result.Result<void, SystemFailure>
    try {
      result = run()
    } finally {
      schedulePath.pop()
    }
    emit({ type: "schedule.end", frame: frameCount, schedule: scheduleLabel, ok: result.ok, ms: HostClockModule.elapsed(started, now()) })
    return result
  }

  const traceTransition = (
    machineKey: symbol,
    snapshot: Machine.TransitionSnapshot,
    outcome: Debug.TransitionEvent["outcome"]
  ): void => {
    emit({
      type: "transition",
      frame: frameCount,
      tick: world.currentTick(),
      schedule: currentSchedule(),
      machine: debugNames!.machines.get(machineKey) ?? "?",
      from: snapshot.from,
      to: snapshot.to,
      outcome
    })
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
      return tracing
        ? traceSchedule(DebugInternal.transitionScheduleName(schedule), () => runSteps(schedule))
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
    const applied: Array<Debug.AppliedCommand> = []
    for (const { trigger, scope } of triggers) {
      const matches = trigger.phase === "exit" ? trigger.state === snapshot.from : trigger.state === snapshot.to
      if (!matches) continue
      const origin = `${trigger.phase === "exit" ? "onExit" : "onEnter"}(${trigger.machine.name}=${String(trigger.state)})`
      const effects: Array<Debug.Effect> = []
      commandEffects = tracing ? effects : undefined
      commandOrigin = origin
      try {
        commandWorld.destroyEntityScope(scope)
      } finally {
        commandEffects = undefined
      }
      if (tracing) applied.push({ tag: `despawnScope ${scope.name}`, system: origin, effects })
    }
    if (applied.length > 0) {
      emit({ type: "deferred", frame: frameCount, tick: world.currentTick(), schedule: currentSchedule(), marker: "applyStateTransitions", commands: applied })
    }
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
    if (!tracing) {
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
        // A `transition` queued from a transition schedule while an earlier
        // move of this machine was still being applied: the machine has left
        // the state the move starts from, so the graph no longer allows it.
        if (tracing) traceTransition(machineKey, { from: stateOf(current)!, to: stateOf(pending.value)! }, "stale")
        continue
      }
      if (pending.skipIfSame && sameValue(current, pending.value)) {
        if (tracing) traceTransition(machineKey, { from: stateOf(current)!, to: stateOf(current)! }, "unchanged")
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
        if (tracing) traceTransition(machineKey, snapshot, "failed")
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
    transitionEvents.append(machineKey, world.advanceTick(), [snapshot])
    if (tracing) traceTransition(machineKey, snapshot, "applied")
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
          if (tracing) traceTransition(machineKey, snapshot, "enterFailed")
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
    slot: SystemSlot | undefined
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

  const resolveCompiledSlot = (step: CompiledSystemStep): SystemSlot => {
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
        slot.reader.streamLastRun = world.currentTick()
      }
      return true
    }
    if (step.hasWhen) {
      const when = step.when
      for (let w = 0; w < when.length; w++) {
        if (!evaluateCompiledCondition(when[w]!)) {
          const slot = resolveCompiledSlot(step)
          if (phase !== undefined) journalReader(slot.reader)
          slot.reader.streamLastRun = world.currentTick()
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
    const thisRun = world.enterStep(step.needsInvocation)
    const nonComp = step.hasNonComponentWrites
    if (nonComp) {
      resourceStore.txId += 1
      resourceStore.dirtyCount = 0
      machineDirtyCount = 0
    }
    let outcome: Result.Result<unknown, unknown>
    try {
      outcome = step.system.run(slot.context) ?? succeeded
      if (step.hasCommands && world.reservationFailed()) outcome = Result.failure({ _tag: "EntityIdExhausted" })
    } catch (defect) {
      if (!world.isExhaustion(defect)) {
        if (step.needsInvocation) world.endRun()
        if (nonComp) rollbackSystemTransaction(step.needsInvocation)
        else if (step.needsInvocation) world.rollbackTransaction()
        if (step.hasCommands) slot.commands.discard()
        throw defect
      }
      outcome = Result.failure({ _tag: "EntityIdExhausted" })
    }
    if (!outcome.ok) {
      if (step.needsInvocation) world.endRun()
      if (nonComp) rollbackSystemTransaction(step.needsInvocation)
      else if (step.needsInvocation) world.rollbackTransaction()
      if (step.hasCommands) slot.commands.discard()
      return Result.failure({ kind: "SystemFailure", system: step.system.name, error: outcome.error })
    }
    world.exitStep(step.needsInvocation)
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
        if (pendingCommands.length === 0) world.advanceTick()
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
    if (!debugEnabled && !tracing) return runCompiled(schedule)
    const steps = schedule.steps
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index]!
      if (Schedule.isSystemStep(step)) {
        const result = runSystem(step as SystemDefinition<any, any, any>, schedule, index)
        if (!result.ok) {
          return result
        }
        continue
      }
      switch (step.kind) {
        case "applyDeferred":
          applyDeferred()
          break
        case "applyStateTransitions": {
          const result = applyStateTransitions(step.bundle as never)
          if (!result.ok) {
            return result
          }
          break
        }
      }
    }
    return succeeded
  }

  /**
   * Whether `runtime.tick` or `runtime.tryTick` is on the stack, from its
   * first check to its return: a nested `tick` or `tryTick` is a defect, since
   * the nested run would commit the outer system's rollback journal.
   */
  let ticking = false
  /**
   * Whether a tick is advancing its frame or running its schedules (in
   * `tick` and `tryTick`): `send`, `snapshot`, and `restore` are defects
   * meanwhile. It is cleared before `tick.end` is announced to host listeners.
   */
  let inTick = false

  /**
   * Whether a frame begun with `debug.beginFrame` is still open (debug
   * runtimes only). Between its steps nothing runs, but the frame is not
   * over: `tick`, `tryTick`, `send`, `snapshot`, `checksum`, `restore`,
   * `checkpoint`, and `rewind` are defects until its last step has run.
   */
  let frameOpen = false
  const openFrameDefect = (call: string): Error =>
    new Error(`${call} was called while a stepped frame is open (debug.beginFrame): run its remaining steps first (with devtools, call finish() on the stepped frame)`)

  /**
   * Runs one schedule. A failing system stops the schedule; systems that
   * already succeeded stay committed, and their pending work stays pending.
   */
  const runScheduleUnsafe = (schedule: ExecutableScheduleDefinition<S, any, any, any, any>): Result.Result<void, SystemFailure> => {
    if (changedMachines.size > 0) changedMachines.clear()
    return tracing
      ? traceSchedule(scheduleName(schedule), () => runSteps(schedule))
      : runSteps(schedule)
  }

  const eventsByKey = new Set((Object.values(options.schema.events) as ReadonlyArray<Descriptor.Any>).map((descriptor) => descriptor.key))
  const externallyWrittenEvents = new Set<string>()
  /** `debug.observeHost` listeners: ticks and sends, without tracing. Only a debug runtime registers any. */
  const hostListeners = new Set<(event: Debug.HostEvent<S, Root>) => void>()
  const emitHost = (event: Debug.HostEvent<S, Root>): void => {
    for (const listener of hostListeners) listener(event)
  }
  /** Events declared as sent by the host (`hostEvents` of a devtools session or lint target); calls only add. */
  let hostEvents = new Set<string>()
  /** Events declared as read by the host (`hostReads` of a devtools session or lint target); calls only add. */
  let hostReads = new Set<string>()

  const send = (descriptor: Descriptor<"event", string, any>, value: unknown): void => {
    if (frameOpen) throw openFrameDefect(`runtime.send(${descriptor.name})`)
    if (inTick) throw new Error(`runtime.send(${descriptor.name}) was called while a schedule is running: emit from a system instead`)
    if (!eventsByKey.has(descriptor.key)) throw new Error(`runtime.send: ${descriptor.name} is not an event of this runtime's schema`)
    if (debugEnabled) deepFreeze(value)
    const published = world.advanceTick()
    events.append(descriptor.key, published, [value], true)
    // Bound host traffic even when it sends repeatedly without ticking.
    events.trim(0)
    externallyWrittenEvents.add(descriptor.name)
    if (hostListeners.size > 0) emitHost({ type: "send", event: descriptor.name, value })
    if (tracing) emit({ type: "runtime.sent", frame: frameCount, tick: published, event: descriptor.name, value })
  }

  /** `runtime.events(...)` readers: copied from the event streams between ticks, before the streams trim. */
  const hostReaders = HostReadersInternal.make({
    streams: events,
    currentTick: () => world.currentTick(),
    frame: () => frameCount,
    between: (call) => {
      if (frameOpen) throw openFrameDefect(call)
      if (inTick) throw new Error(`${call} was called while a schedule is running: read the events from a system instead`)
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
    const boundary = world.advanceFrame()
    if (tracing) emit({ type: "frame", frame: frameCount, tick: world.currentTick() })
    if (events.hasLogs()) events.trim(boundary)
    if (transitionEvents.hasLogs()) transitionEvents.trim(boundary)
    if (relationFailures.hasLogs()) relationFailures.trim(boundary)
    if (droppedRelations.hasLogs()) droppedRelations.trim(boundary)
  }

  /**
   * With debug: the last failed tick result, until its `ok` is read. The
   * result handed back is a copy whose `ok` getter marks it read.
   */
  let unread: { read: boolean; readonly event: Omit<Debug.FailureIgnoredEvent, "type" | "when"> } | undefined
  const reportUnread = (when: Debug.FailureIgnoredEvent["when"]): void => {
    const pending = unread
    unread = undefined
    if (pending === undefined || pending.read) return
    const event: Debug.FailureIgnoredEvent = { type: "failure.ignored", ...pending.event, when }
    emit(event)
    emitHost(event)
  }
  const watchResult = <R extends Result.Result<void, unknown>>(
    result: R,
    schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>
  ): R => {
    if (!debugEnabled || result.ok) return result
    const error = result.error
    const system = typeof error === "object" && error !== null && (error as { readonly kind?: unknown }).kind === "SystemFailure"
      ? (error as SystemFailure).system
      : undefined
    const names = schedules.flatMap((schedule) => schedule.steps.filter(Schedule.isSystemStep).map((step) => (step as SystemDefinition<any, any, any>).name))
    const at = system === undefined ? -1 : names.indexOf(system)
    const holder = system === undefined
      ? schedules[0]
      : schedules.find((schedule) => schedule.steps.some((step) => Schedule.isSystemStep(step) && (step as SystemDefinition<any, any, any>).name === system)) ?? schedules[0]
    const entry = {
      read: false,
      event: {
        frame: frameCount,
        schedule: holder === undefined ? "(none)" : scheduleName(holder),
        system,
        error,
        skipped: [...new Set(names.slice(at + 1))]
      }
    }
    unread = entry
    return {
      get ok() {
        entry.read = true
        return false
      },
      error
    } as unknown as R
  }

  const tickUnsafe = (schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>): Result.Result<void, SystemFailure> => {
    if (frameOpen) throw openFrameDefect("runtime.tick")
    if (ticking) throw new Error("runtime.tick cannot run inside another tick")
    if (!debugEnabled && !tracing && hostListeners.size === 0 && schedules.length === 1) {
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
    if (debugEnabled) reportUnread("next-tick")
    ticking = true
    inTick = true
    try {
      advanceFrame()
      if (hostListeners.size === 0) {
        let res: Result.Result<void, SystemFailure> = succeeded
        for (let i = 0; i < schedules.length; i++) {
          res = runScheduleUnsafe(schedules[i]!)
          if (!res.ok) break
        }
        return watchResult(res, schedules)
      }
      return watchResult(observedTick(schedules, () => {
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

  /** Runs one tick's schedules, telling `observeHost` listeners when it starts and how it ends. */
  const observedTick = (
    schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>,
    run: () => Result.Result<void, SystemFailure>
  ): Result.Result<void, SystemFailure> => {
    if (hostListeners.size === 0) return run()
    emitHost({ type: "tick.start", schedules, frame: frameCount, tick: world.currentTick() })
    let result: Result.Result<void, SystemFailure>
    try {
      result = run()
    } catch (defect) {
      inTick = false
      emitHost({ type: "tick.end", schedules, frame: frameCount, outcome: "defect", error: defect })
      throw defect
    }
    inTick = false
    emitHost(result.ok
      ? { type: "tick.end", schedules, frame: frameCount, outcome: "ok" }
      : { type: "tick.end", schedules, frame: frameCount, outcome: "failed", error: result.error })
    return result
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
    if (frameOpen) throw openFrameDefect("runtime.tryTick")
    if (ticking) throw new Error("runtime.tryTick cannot run inside another tick")
    if (debugEnabled) reportUnread("next-tick")
    if (!verifiedSchedules.has(schedule)) {
      const missing = schedule.requirements
        .filter((requirement) => !hasRequirement(requirement))
        .map(({ kind, name }) => ({ kind, name }))

      if (missing.length > 0) {
        return watchResult(Result.failure({
          kind: "MissingRuntimeRequirements" as const,
          requirements: missing
        }), [schedule])
      }

      const issues = OrderInternal.tickOrderIssues(schedule.steps)
      if (issues.length > 0) {
        return watchResult(Result.failure({ kind: "TickOrderViolation" as const, issues }), [schedule])
      }
      verifiedSchedules.add(schedule)
    }

    ticking = true
    inTick = true
    try {
      advanceFrame()
      if (!debugEnabled && hostListeners.size === 0 && !tracing) {
        if (changedMachines.size > 0) changedMachines.clear()
        return runCompiled(schedule) as Result.Result<void, Schedule.FailureOf<Selected>>
      }
      return watchResult(observedTick([schedule], () => runScheduleUnsafe(schedule)), [schedule]) as Result.Result<void, Schedule.FailureOf<Selected>>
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
    world.beginRun()
    let value: Inspector.Inspector.Value<Selected>
    try {
      value = inspector.read(context) as Inspector.Inspector.Value<Selected>
    } finally {
      world.endRun()
    }
    reader.lastRun = world.advanceTick()
    reader.streamLastRun = reader.lastRun
    reader.reverts = undefined
    return value
  }

  interface ComponentRestoreInfo {
    readonly descriptor: Descriptor<"component", string, any>
    readonly ordinal: number
    /** The schema's validate; `undefined` for a transient component, which no save holds. */
    readonly validateFn: Construction["codec"]["~standard"]["validate"] | undefined
    readonly encode: Construction["encode"]
  }
  const componentsByName = new Map<string, ComponentRestoreInfo>()
  let anyComponentEncoder = false
  for (const descriptor of Object.values(options.schema.components) as ReadonlyArray<Descriptor<"component", string, any>>) {
    const ctor = constructionOf(descriptor)
    if (ctor?.encode !== undefined) anyComponentEncoder = true
    componentsByName.set(descriptor.name, {
      descriptor,
      ordinal: world.ordinalOf(descriptor),
      validateFn: ctor?.codec["~standard"].validate,
      encode: ctor?.encode
    })
  }
  const resourcesByName = new Map(
    resourceDescriptors.map((descriptor, slot) => [descriptor.name, { descriptor, slot }] as const)
  )
  const relationsByName = new Map(
    (Object.values(options.schema.relations) as ReadonlyArray<Relation.Relation.Any>)
      .map((relation) => [relation.name, relation] as const)
  )
  const machinesByName = new Map<string, Machine.StateMachine.Any>()
  for (const machine of options.machineDefinitions) machinesByName.set(machine.name, machine)
  for (const provision of machineEntries) machinesByName.set(provision.machine.name, provision.machine)
  /** Each machine's value schema, made on its first snapshot or restore. */
  const machineSchemas = new Map<symbol, Construction>()
  const machineSchema = (machine: Machine.StateMachine.Any): Construction => {
    let schema = machineSchemas.get(machine.key)
    if (schema === undefined) {
      schema = construction(stateCodec(machine.states))
      machineSchemas.set(machine.key, schema)
    }
    return schema
  }
  // A value's saved form: its schema's `"~encode"`, or the value as it is.
  const encoded = (schema: Construction | undefined, value: unknown): Result.Result<unknown, DescriptorModule.SchemaIssues> =>
    schema?.encode === undefined ? Result.success(value) : schema.encode(value)

  const snapshot = (): Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError> => {
    if (frameOpen) throw openFrameDefect("runtime.snapshot")
    if (inTick) throw new Error("runtime.snapshot was called while a schedule is running: it would capture writes a failing system rolls back; take it between ticks")
    if (pendingCommands.length > 0) return Result.failure({ _tag: "QueuedCommands", count: pendingCommands.length })
    const savedEntities = world.exportEntities(DescriptorModule.isTransient)
    if (anyComponentEncoder) {
      for (let i = 0; i < savedEntities.length; i++) {
        const entity = savedEntities[i]!
        const comps = entity.components
        for (const name in comps) {
          const encode = componentsByName.get(name)!.encode
          if (encode === undefined) continue
          const saved = encode(comps[name])
          if (!saved.ok) return Result.failure({ _tag: "UnencodableComponent", entityId: entity.id, name, error: saved.error })
          comps[name] = saved.value
        }
      }
    }
    const savedResources: Record<string, unknown> = {}
    for (let slot = 0; slot < resourceDescriptors.length; slot++) {
      if (resourceStore.present[slot] === 0) continue
      const descriptor = resourceDescriptors[slot]!
      if (DescriptorModule.isTransient(descriptor)) continue
      const saved = encoded(constructionOf(descriptor), Cells.readSlotValue(resourceStore, slot))
      if (!saved.ok) return Result.failure({ _tag: "UnencodableResource", name: descriptor.name, error: saved.error })
      savedResources[descriptor.name] = saved.value
    }
    const savedMachines: Record<string, unknown> = {}
    for (const [name, machine] of machinesByName) {
      const value = getMachine(machine.key)
      if (value === undefined) continue
      const saved = encoded(machineSchema(machine), value)
      if (!saved.ok) return Result.failure({ _tag: "UnencodableMachineState", name, error: saved.error })
      savedMachines[name] = saved.value
    }
    const savedNextStates: Record<string, Snapshot.NextStateSnapshot> = {}
    if (pendingMachines.size > 0) {
      for (const [name, machine] of machinesByName) {
        const pending = pendingMachines.get(machine.key)
        if (pending === undefined) continue
        const saved = encoded(machineSchema(machine), pending.value)
        if (!saved.ok) return Result.failure({ _tag: "UnencodableNextState", name, error: saved.error })
        savedNextStates[name] = pending.from === undefined
          ? { state: saved.value, ifChanged: pending.skipIfSame }
          : { state: saved.value, ifChanged: pending.skipIfSame, from: pending.from }
      }
    }
    const savedScopes: Record<string, ReadonlyArray<number>> = {}
    for (const [key, members] of world.exportScopes()) {
      const name = EntityScopeModule.nameOf(key)
      if (name !== undefined) savedScopes[name] = members
    }
    if (options.saves === undefined) {
      return Result.success({
        version: Snapshot.version,
        gameVersion: 0,
        nextEntity: world.nextEntityValue(),
        entities: savedEntities,
        relations: world.exportRelations(),
        resources: savedResources,
        machines: savedMachines,
        nextStates: savedNextStates,
        scopes: savedScopes
      })
    }
    return Result.success({
      version: Snapshot.version,
      gameVersion: options.saves.latest,
      schema: options.saves.schema,
      nextEntity: world.nextEntityValue(),
      entities: savedEntities,
      relations: world.exportRelations(),
      resources: savedResources,
      machines: savedMachines,
      nextStates: savedNextStates,
      scopes: savedScopes
    })
  }

  const checksum = (): Result.Result<string, Snapshot.SnapshotError> => {
    if (frameOpen) throw openFrameDefect("runtime.checksum")
    if (inTick) throw new Error("runtime.checksum was called while a schedule is running: it would hash writes a failing system rolls back; take it between ticks")
    const saved = snapshot()
    if (!saved.ok) return saved
    // Without queued next states, the hash of a save written before they
    // were saved: replays recorded then still verify.
    const { nextStates, schema: _schema, ...rest } = saved.value
    const payload = Object.keys(nextStates).length === 0 ? rest : { ...rest, nextStates }
    return Result.success(Checksum.checksum(payload))
  }

  const asyncRestoreIssues: DescriptorModule.SchemaIssues = {
    _tag: "SchemaIssues",
    issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
  }

  // Every saved descriptor has a schema; one without (transient) is not in saves.
  const validate = (value: unknown, descriptor: Descriptor.Any): Result.Result<unknown, DescriptorModule.SchemaIssues> | undefined =>
    constructionOf(descriptor)?.decode(value)

  const invalidNextState = (name: string, path: ReadonlyArray<string>, message: string) =>
    Result.failure<Snapshot.RestoreError>({ _tag: "InvalidNextState", name, error: { _tag: "SchemaIssues", issues: [{ message, path }] } })

  /**
   * A saved next state, decoded and checked against the restored machines as
   * queueing it would have been: a sub-state queues only while it has a
   * value, and a machine with a `transitions` graph only moves it allows.
   */
  const restoreNextState = (
    machine: Machine.StateMachine.Any,
    next: Snapshot.NextStateSnapshot,
    restoredMachines: ReadonlyMap<symbol, unknown>
  ): Result.Result<{ value: unknown; skipIfSame: boolean; from?: string }, Snapshot.RestoreError> => {
    const name = machine.name
    const decoded = machineSchema(machine).decode(next.state)
    if (!decoded.ok) return Result.failure({ _tag: "InvalidNextState", name, error: decoded.error })
    const within = machine.within
    if (within !== undefined && !restoredMachines.has(machine.key)) {
      return Result.failure({ _tag: "InactiveSubState", name, parent: within.machine.name, requires: within.state })
    }
    const from = next.from
    if (from !== undefined && !Object.hasOwn(machine.states, from)) return invalidNextState(name, ["from"], `${from} is not a state of ${name}`)
    const graph = machine.transitions
    if (graph !== undefined) {
      const to = stateOf(decoded.value)!
      if (from === undefined) return invalidNextState(name, ["from"], `${name} declares transitions, so a queued state moves from a state: from is missing`)
      if (!graph[from]!.includes(to)) return invalidNextState(name, ["state", "_tag"], `${name} has no transition from ${from} to ${to}`)
    }
    const value = sharedValue(machine, decoded.value)
    if (debugEnabled) deepFreeze(value)
    return Result.success(from === undefined ? { value, skipIfSame: next.ifChanged } : { value, skipIfSame: next.ifChanged, from })
  }

  const restore = (data: unknown): Result.Result<void, Snapshot.RestoreError> => {
    const parsed = Snapshot.parse(data)
    if (!parsed.ok) return parsed
    const migrated = migrateSave(parsed.value, options.saves)
    if (!migrated.ok) return migrated
    const saved = migrated.value

    // Validate everything before touching the world.
    const savedEntities = saved.entities
    const entityCount = savedEntities.length
    const entityIds = new Float64Array(entityCount)
    const entityEnds = new Int32Array(entityCount)
    const flatOrds: Array<number> = []
    const flatVals: Array<unknown> = []
    let ids: Set<number> | undefined
    const ensureIds = (): Set<number> => {
      if (ids === undefined) {
        ids = new Set<number>()
        for (let j = 0; j < entityCount; j++) ids.add(entityIds[j]!)
      }
      return ids
    }
    let prevId = -Infinity
    // Exactly the save's: ids allocated after a restore do not depend on the world it replaced.
    // A loop, not a spread: a spread of every id overflows the stack on a large world.
    let nextEntity = saved.nextEntity
    const hasRequirements = !requirements.empty
    const reqCheckEntries: Array<Entity.StagedComponent> | undefined = hasRequirements ? [] : undefined
    for (let i = 0; i < entityCount; i++) {
      const entity = savedEntities[i]!
      const id = entity.id
      if (id > prevId) {
        prevId = id
        if (ids !== undefined) {
          if (ids.has(id)) return Result.failure({ _tag: "DuplicateEntity", entityId: id })
          ids.add(id)
        }
      } else {
        if (ids === undefined) {
          ids = new Set<number>()
          for (let j = 0; j < i; j++) ids.add(entityIds[j]!)
        }
        if (ids.has(id)) return Result.failure({ _tag: "DuplicateEntity", entityId: id })
        ids.add(id)
      }
      entityIds[i] = id
      if (id >= nextEntity) nextEntity = id + 1
      if (reqCheckEntries !== undefined) reqCheckEntries.length = 0
      const rawComps = entity.components
      for (const name in rawComps) {
        if (!Object.prototype.hasOwnProperty.call(rawComps, name)) continue
        const info = componentsByName.get(name)
        const validateFn = info?.validateFn
        if (info === undefined || validateFn === undefined) return Result.failure({ _tag: "UnknownComponent", entityId: id, name })
        const outcome = validateFn(rawComps[name])
        if (outcome instanceof Promise) {
          outcome.catch(() => {})
          return Result.failure({ _tag: "InvalidComponent", entityId: id, name, error: asyncRestoreIssues })
        }
        if (outcome.issues !== undefined) {
          return Result.failure({ _tag: "InvalidComponent", entityId: id, name, error: { _tag: "SchemaIssues", issues: outcome.issues } })
        }
        flatOrds.push(info.ordinal)
        flatVals.push(outcome.value)
        if (reqCheckEntries !== undefined) reqCheckEntries.push([info.descriptor, outcome.value])
      }
      // Transient components are never saved, so a requirement on one is not checked here.
      if (reqCheckEntries !== undefined) {
        const missing = missingIn(reqCheckEntries, DescriptorModule.isTransient)
        if (missing !== undefined) {
          return Result.failure({ _tag: "MissingRequiredComponent", entityId: id, name: missing[1], requiredBy: missing[0] })
        }
      }
      entityEnds[i] = flatOrds.length
    }
    const validatedResources: Array<readonly [number, unknown]> = []
    for (const [name, raw] of Object.entries(saved.resources)) {
      const entry = resourcesByName.get(name)
      const value = entry === undefined ? undefined : validate(raw, entry.descriptor)
      if (entry === undefined || value === undefined) return Result.failure({ _tag: "UnknownResource", name })
      if (!value.ok) return Result.failure({ _tag: "InvalidResource", name, error: value.error })
      validatedResources.push([entry.slot, value.value])
    }
    const edges: Array<readonly [Relation.Relation.Any, number, number]> = []
    for (const [name, groups] of Object.entries(saved.relations)) {
      const relation = relationsByName.get(name)
      if (!relation) return Result.failure({ _tag: "UnknownRelation", name })
      if (groups.length === 0) continue
      const idSet = ensureIds()
      const parents = new Map<number, number>()
      for (const [target, sources] of groups) {
        for (const source of sources) {
          const valid = idSet.has(source) && idSet.has(target) && (relation.allowSelf || source !== target) && !parents.has(source)
          if (!valid) return Result.failure({ _tag: "InvalidRelation", name, sourceId: source, targetId: target })
          parents.set(source, target)
          edges.push([relation, source, target])
        }
      }
      if (relation.relationKind === "hierarchy") {
        for (const [source] of parents) {
          const seen = new Set<number>([source])
          for (let current = parents.get(source); current !== undefined; current = parents.get(current)) {
            if (seen.has(current)) {
              return Result.failure({ _tag: "InvalidRelation", name, sourceId: source, targetId: parents.get(source)! })
            }
            seen.add(current)
          }
        }
      }
    }
    // A machine the save does not hold starts from the value the runtime was made with.
    const restoredMachines = new Map(initialMachines)
    for (const [name, raw] of Object.entries(saved.machines)) {
      const machine = machinesByName.get(name)
      if (!machine) return Result.failure({ _tag: "UnknownMachine", name })
      const value = machineSchema(machine).decode(raw)
      if (!value.ok) return Result.failure({ _tag: "InvalidMachineState", name, error: value.error })
      restoredMachines.set(machine.key, sharedValue(machine, value.value))
    }
    // A save has no value for a sub-state whose parent is elsewhere; one that
    // has a value must have its parent in the state it exists in. A sub-state
    // missing while its parent is there enters its entry value.
    for (const machine of options.machineDefinitions) {
      const within = machine.within
      if (within === undefined) continue
      const active = stateOf(restoredMachines.get(within.machine.key)) === within.state
      if (Object.hasOwn(saved.machines, machine.name)) {
        if (!active) {
          return Result.failure({ _tag: "InactiveSubState", name: machine.name, parent: within.machine.name, requires: within.state })
        }
      } else if (active && subStateEntry.has(machine.key)) {
        restoredMachines.set(machine.key, subStateEntry.get(machine.key))
      } else {
        restoredMachines.delete(machine.key)
      }
    }
    const restoredNextStates: Array<readonly [symbol, { value: unknown; skipIfSame: boolean; from?: string }]> = []
    for (const [name, next] of Object.entries(saved.nextStates)) {
      const machine = machinesByName.get(name)
      if (!machine) return Result.failure({ _tag: "UnknownMachine", name })
      const queued = restoreNextState(machine, next, restoredMachines)
      if (!queued.ok) return queued
      restoredNextStates.push([machine.key, queued.value])
    }

    const scoped = new Set<number>()
    const memberships: Array<readonly [number, symbol]> = []
    for (const [name, members] of Object.entries(saved.scopes)) {
      if (!options.scopeDefinitions.some((scope) => scope.name === name)) return Result.failure({ _tag: "UnknownScope", name })
      if (members.length === 0) continue
      const idSet = ensureIds()
      for (const id of members) {
        if (!idSet.has(id) || scoped.has(id)) return Result.failure({ _tag: "InvalidScope", name, entityId: id })
        scoped.add(id)
        memberships.push([id, EntityScopeModule.keyOf(name)])
      }
    }

    const rebuiltLocals = localSlots.map(({ make }) => make())

    // Apply. Nothing of the replaced world is published: every reader that
    // ran before the load finds no record from before it and is lagged, and
    // the saved entities show as added. Checkpoints taken before it stand
    // for a world that no longer leads here.
    if (hostReaders.active()) hostReaders.pull()
    releaseMarks(0, "restored")
    pendingCommands.clear()
    pendingOrigins.length = 0
    if (pendingMachines.size > 0) pendingMachines.clear()
    for (const [key, value] of restoredNextStates) pendingMachines.set(key, value)
    if (previousMachines.size > 0) previousMachines.clear()
    const loadedAt = world.advanceTick()
    events.clear(loadedAt)
    transitionEvents.clear(loadedAt)
    relationFailures.clear(loadedAt)
    droppedRelations.clear(loadedAt)
    for (const reader of allReaders) reader.reverts = undefined
    world.replaceAll()
    world.setNextEntity(nextEntity)
    let start = 0
    for (let i = 0; i < entityCount; i++) {
      const end = entityEnds[i]!
      world.spawnEntityFlat(entityIds[i]!, flatOrds, flatVals, start, end)
      start = end
    }
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      world.tryRelate(edge[1], edge[0], edge[2])
    }
    for (let i = 0; i < memberships.length; i++) {
      const membership = memberships[i]!
      world.assignEntityScope(membership[0], membership[1])
    }
    // A resource the save does not hold, and every transient one, takes the
    // value the runtime was made with.
    for (let slot = 0; slot < resourceDescriptors.length; slot++) {
      resourceStore.values[slot] = initialResourceValues[slot]
    }
    resourceStore.numbers.set(initialResourceNumbers)
    resourceStore.present.set(initialResourcePresent)
    resourceStore.numericTx.fill(0)
    for (let i = 0; i < validatedResources.length; i++) {
      const entry = validatedResources[i]!
      Cells.writeSlotDirect(resourceStore, entry[0], entry[1])
    }
    resourceChangedAt.fill(loadedAt)
    machineCurrent.fill(undefined)
    for (const [key, value] of restoredMachines) setMachine(key, value)
    verifiedSchedules = new WeakSet()
    // Locals are not saved: each system starts over from its factory.
    localSlots.forEach(({ slot }, index) => { (slot.context as { local: unknown }).local = rebuiltLocals[index] })
    if (hostReaders.active()) hostReaders.restored()
    return succeeded
  }

  /** A failed step of `saveRoundTrip`; outside it, so a check allocates no closure. */
  const roundTripRejected = (
    step: "Unencodable" | "Invalid",
    kind: "component" | "resource",
    name: string,
    error: DescriptorModule.SchemaIssues
  ): Result.Result<void, Debug.SaveRoundTripError> =>
    Result.failure(isAsync(error) ? { _tag: "AsyncSchema", kind, name } : { _tag: step, kind, name, error })
  /**
   * `debug.saveRoundTrip`: what a save does to one stored value, with the
   * functions `snapshot` and `restore` themselves call for it (the `encode`
   * and `validateFn` of `componentsByName`; `encoded` and the schema's
   * `decode`, which `validate` runs, for a resource), so the answer cannot
   * drift from a real save.
   */
  /** The component last asked about: a session asks once per traced write, and a system's writes come in runs of one component. */
  let roundTripName: string | undefined
  let roundTripInfo: ComponentRestoreInfo | undefined
  const saveRoundTrip = (kind: "component" | "resource", name: string, value: unknown): Result.Result<void, Debug.SaveRoundTripError> => {
    if (kind === "component") {
      if (name !== roundTripName) {
        roundTripInfo = componentsByName.get(name)
        roundTripName = name
      }
      const info = roundTripInfo
      const validateFn = info?.validateFn
      if (info === undefined || validateFn === undefined) return Result.failure({ _tag: "NotSaved", kind, name })
      let raw = value
      if (info.encode !== undefined) {
        const saved = info.encode(value)
        if (!saved.ok) return roundTripRejected("Unencodable", kind, name, saved.error)
        raw = saved.value
      }
      const outcome = validateFn(raw)
      if (outcome instanceof Promise) {
        outcome.catch(() => {})
        return roundTripRejected("Invalid", kind, name, asyncRestoreIssues)
      }
      return outcome.issues === undefined ? succeeded : roundTripRejected("Invalid", kind, name, { _tag: "SchemaIssues", issues: outcome.issues })
    }
    const descriptor = resourcesByName.get(name)?.descriptor
    const schema = descriptor === undefined ? undefined : constructionOf(descriptor)
    // No resource has that name, or a transient one: it has no schema, and a save leaves it out.
    if (schema === undefined) return Result.failure({ _tag: "NotSaved", kind, name })
    const saved = encoded(schema, value)
    if (!saved.ok) return roundTripRejected("Unencodable", kind, name, saved.error)
    const loaded = schema.decode(saved.value)
    return loaded.ok ? succeeded : roundTripRejected("Invalid", kind, name, loaded.error)
  }

  const tracedRestore = (data: unknown): Result.Result<void, Snapshot.RestoreError> => {
    if (frameOpen) throw openFrameDefect("runtime.restore")
    if (inTick) throw new Error("runtime.restore was called while a schedule is running: the running systems' queued commands would land on the restored world; restore between ticks")
    const result = restore(data)
    // The restore rebuilt every system's `local`: a Result kept there can no longer be read, so none stays counted as unread.
    if (debugEnabled && result.ok) forgetUnreadWrites()
    if (tracing) emit({ type: "restore", frame: frameCount, tick: world.currentTick(), ok: result.ok })
    return result
  }

  // Keep at most one window eviction's typed storage. Never pool game
  // references or the mark itself: callers can retain a released handle.
  interface CheckpointBuffers {
    readonly resourceNumbers: Float64Array
    readonly resourcePresent: Uint8Array
    readonly resourceChangedAt: Float64Array
    readonly readerPositions: Float64Array
  }
  let spareBuffers: CheckpointBuffers | undefined

  /** What a checkpoint holds beyond the world's mark: flat array copies of the runtime's own stores. */
  interface RuntimeMark {
    readonly handle: object
    readonly owner: object
    readonly world: WorldMark
    /** How many ticks the runtime had begun when it was taken. */
    readonly frame: number
    readonly resourceValues: Array<unknown>
    readonly buffers: CheckpointBuffers
    readonly currentMachines: Array<unknown>
    readonly pendingMachines: ReadonlyMap<symbol, PendingMachine> | undefined
    readonly previousMachines: ReadonlyMap<symbol, unknown> | undefined
    readonly pendingCommands: CommandSnapshot | undefined
    readonly pendingOrigins: ReadonlyArray<string> | undefined
    readonly events: Streams.StreamMark
    readonly transitionEvents: Streams.StreamMark
    readonly relationFailures: Streams.StreamMark
    /** Each rewindable service's save, in `rewindables` order; `undefined` when the runtime has none. */
    readonly rewindables: ReadonlyArray<unknown> | undefined
    readonly droppedRelations: Streams.StreamMark
    /** The rewound schedule's systems (their state keys), and 4 flat numbers per system (`since === -1` when not yet run). */
    readonly readerSystems: ReadonlyArray<SystemDefinition<any, any, any>>
    readonly released: undefined
  }

  interface ReleasedMark {
    readonly owner: object
    readonly world: Pick<WorldMark, "tick">
    readonly released: Checkpoint.Released["reason"]
  }

  // Traces still report the original destination tick for a failed rewind.
  // Neither that nor the failure reason needs the world or service snapshots.
  const releaseMark = (mark: RuntimeMark, released: Checkpoint.Released["reason"]): void => {
    const expired: ReleasedMark = { owner: checkpointOwner, world: { tick: mark.world.tick }, released }
    CheckpointInternal.bind(mark.handle, expired)
  }

  /** Identifies this runtime's checkpoints. */
  const checkpointOwner = {}
  /** Held checkpoints, oldest first, in step with the world's marks. */
  const runtimeMarks: Array<RuntimeMark> = []
  const checkpointWindow = options.checkpoints
  /** The provided `Checkpoint.rewindable` services, saved with every checkpoint. */
  const rewindables = RewindableInternal.collect(providedServices)
  let rewindEpoch = 0

  /** Releases the marks from `from` on (newest last), for `reason`. */
  const releaseMarks = (from: number, reason: Checkpoint.Released["reason"]): void => {
    if (runtimeMarks.length === 0) return
    for (let index = from; index < runtimeMarks.length; index++) releaseMark(runtimeMarks[index]!, reason)
    if (from === 0) {
      runtimeMarks.length = 0
      world.dropMarks()
    } else {
      runtimeMarks.length = from
    }
    releaseStreams()
  }

  // Evicting one mark from a nonempty window only changes the bounds of
  // logs it actually pinned. Rewind and restore still release every stream.
  const releaseStreams = (evicted?: RuntimeMark): void => {
    if (events.hasLogs() && (evicted === undefined || evicted.events.logs !== undefined)) {
      events.release(runtimeMarks.map((mark) => mark.events))
    }
    if (transitionEvents.hasLogs() && (evicted === undefined || evicted.transitionEvents.logs !== undefined)) {
      transitionEvents.release(runtimeMarks.map((mark) => mark.transitionEvents))
    }
    if (relationFailures.hasLogs() && (evicted === undefined || evicted.relationFailures.logs !== undefined)) {
      relationFailures.release(runtimeMarks.map((mark) => mark.relationFailures))
    }
    if (droppedRelations.hasLogs() && (evicted === undefined || evicted.droppedRelations.logs !== undefined)) {
      droppedRelations.release(runtimeMarks.map((mark) => mark.droppedRelations))
    }
  }

  /** The systems a schedule runs, transition bundles included, by the key their state is kept under. */
  const collectRewoundSystems = (steps: ReadonlyArray<Schedule.ScheduleStep>, into: Set<SystemDefinition<any, any, any>>): void => {
    for (const step of steps) {
      if (Schedule.isSystemStep(step)) {
        const system = step as SystemDefinition<any, any, any>
        if (system.spec.local !== undefined) {
          throw new Error(`runtime.checkpoint: ${system.name} keeps local state, which a rewind cannot put back: keep it in a resource or a component`)
        }
        into.add(stateKey(system))
      } else if (step.kind === "applyStateTransitions" && step.bundle !== undefined) {
        for (const schedule of (step.bundle as { readonly entries: ReadonlyArray<{ readonly steps: ReadonlyArray<Schedule.ScheduleStep> }> }).entries) {
          collectRewoundSystems(schedule.steps, into)
        }
      }
    }
  }
  const emptyAnyArray: Array<unknown> = []
  interface CachedRewoundSystems {
    readonly systems: ReadonlyArray<SystemDefinition<any, any, any>>
    readonly slots: Array<SystemSlot | undefined>
    slotEpoch: number
    allResolved: boolean
  }
  const rewoundSystemsCache = new WeakMap<object, CachedRewoundSystems>()
  let lastRewoundSchedule: object | undefined
  let lastRewoundEntry: CachedRewoundSystems | undefined
  const rewoundSystemsOf = (schedule: ExecutableScheduleDefinition<S, any, any, any, any>): CachedRewoundSystems => {
    let entry: CachedRewoundSystems | undefined
    if (schedule === lastRewoundSchedule) {
      entry = lastRewoundEntry!
    } else {
      entry = rewoundSystemsCache.get(schedule)
      if (entry === undefined) {
        const set = new Set<SystemDefinition<any, any, any>>()
        collectRewoundSystems(schedule.steps, set)
        const systems = [...set]
        entry = { systems, slots: new Array<SystemSlot | undefined>(systems.length), slotEpoch: -1, allResolved: false }
        rewoundSystemsCache.set(schedule, entry)
      }
      lastRewoundSchedule = schedule
      lastRewoundEntry = entry
    }
    if (entry.slotEpoch !== slotEpoch || !entry.allResolved) {
      const systems = entry.systems
      const cachedSlots = entry.slots
      let allResolved = true
      for (let i = 0; i < systems.length; i++) {
        const s = slots.get(systems[i]!)
        cachedSlots[i] = s
        if (s === undefined) allResolved = false
      }
      entry.slotEpoch = slotEpoch
      entry.allResolved = allResolved
    }
    return entry
  }

  const snapshotBoxedResources = (): Array<unknown> => {
    const vals = resourceStore.values
    const len = vals.length
    if (len === 0) return emptyAnyArray
    const present = resourceStore.present
    let hasBoxed = false
    for (let i = 0; i < len; i++) {
      if (present[i] === 1) {
        hasBoxed = true
        break
      }
    }
    return hasBoxed ? vals.slice() : emptyAnyArray
  }

  const checkpoint = (schedule: ExecutableScheduleDefinition<S, any, any, any, any>): Checkpoint.Checkpoint<Root> => {
    if (frameOpen) throw openFrameDefect("runtime.checkpoint")
    if (inTick) throw new Error("runtime.checkpoint was called while a schedule is running: the running systems' writes are not committed yet; take it between ticks")
    const entry = rewoundSystemsOf(schedule)
    const systems = entry.systems
    const cachedSlots = entry.slots
    const size = systems.length * 4
    let buffers = spareBuffers
    spareBuffers = undefined
    if (buffers === undefined || buffers.readerPositions.length !== size) {
      buffers = {
        readerPositions: new Float64Array(size),
        resourceNumbers: resourceStore.numbers.slice(),
        resourcePresent: resourceStore.present.slice(),
        resourceChangedAt: resourceChangedAt.slice()
      }
    } else if (resourceStore.numbers.length > 0) {
      buffers.resourceNumbers.set(resourceStore.numbers)
      buffers.resourcePresent.set(resourceStore.present)
      buffers.resourceChangedAt.set(resourceChangedAt)
    }
    const positions = buffers.readerPositions
    for (let i = 0; i < systems.length; i++) {
      const reader = cachedSlots[i]?.reader
      const base = i * 4
      if (reader === undefined) {
        positions[base] = -1
      } else {
        positions[base] = reader.since
        positions[base + 1] = reader.lastRun
        positions[base + 2] = reader.streamSince
        positions[base + 3] = reader.streamLastRun
      }
    }
    const handle = CheckpointInternal.make()
    const mark: RuntimeMark = {
      handle,
      owner: checkpointOwner,
      world: world.takeMark(),
      frame: frameCount,
      resourceValues: snapshotBoxedResources(),
      buffers,
      currentMachines: machineCurrent.length === 0 ? emptyAnyArray : machineCurrent.slice(),
      pendingMachines: pendingMachines.size === 0 ? undefined : new Map(pendingMachines),
      previousMachines: previousMachines.size === 0 ? undefined : new Map(previousMachines),
      pendingCommands: pendingCommands.length === 0 ? undefined : pendingCommands.snapshot(),
      pendingOrigins: pendingOrigins.length === 0 ? undefined : pendingOrigins.slice(),
      events: events.mark(),
      transitionEvents: transitionEvents.mark(),
      relationFailures: relationFailures.mark(),
      rewindables: rewindables === undefined ? undefined : RewindableInternal.saveAll(rewindables),
      droppedRelations: droppedRelations.mark(),
      readerSystems: systems,
      released: undefined
    }
    CheckpointInternal.bind(handle, mark)
    runtimeMarks.push(mark)
    if (runtimeMarks.length > checkpointWindow) {
      const evicted = runtimeMarks.shift()!
      releaseMark(evicted, "window")
      // Service restore can run user code before rewind reads its buffers.
      // Keep independent snapshots whenever that reentrancy is possible.
      if (rewindables === undefined) spareBuffers = evicted.buffers
      world.releaseOldestMark()
      releaseStreams(evicted)
    }
    return handle as Checkpoint.Checkpoint<Root>
  }

  const addAll = (into: Map<number, Set<number>>, from: ReadonlyMap<number, ReadonlySet<number>>): void => {
    for (const [ordinal, ids] of from) {
      let set = into.get(ordinal)
      if (set === undefined) into.set(ordinal, set = new Set<number>())
      for (const id of ids) set.add(id)
    }
  }

  /** Gives a reader outside the rewound schedule what the rewind changed, for its next run. */
  const revert = (reader: ReaderState, rewound: WorldRewind, putBack: ReadonlySet<number>): void => {
    const reverts = reader.reverts ??= { added: new Map(), changed: new Map(), seen: new Map(), removed: new Map(), despawned: new Set(), resources: new Set() }
    addAll(reverts.added, rewound.back)
    addAll(reverts.changed, rewound.back)
    addAll(reverts.changed, rewound.written)
    for (const [ordinal, ids] of rewound.gone) {
      let removed = reverts.removed.get(ordinal)
      if (removed === undefined) reverts.removed.set(ordinal, removed = new Set<number>())
      let seen = reverts.seen.get(ordinal)
      for (const [id, addedAt] of ids) {
        removed.add(id)
        // Present when the reader last ran: brought back by its next run, it is changed, not added.
        if (addedAt > reader.lastRun) continue
        if (seen === undefined) reverts.seen.set(ordinal, seen = new Set<number>())
        seen.add(id)
      }
    }
    for (const id of rewound.despawned) reverts.despawned.add(id)
    for (const slot of putBack) reverts.resources.add(slot)
    // Removals made after the checkpoint that the reader had not read yet: the rewind took them back.
    for (const [ordinal, id, at] of rewound.removedAfter) {
      if (at <= reader.lastRun) continue
      let set = reverts.removed.get(ordinal)
      if (set === undefined) reverts.removed.set(ordinal, set = new Set<number>())
      set.add(id)
    }
    for (const [id, at] of rewound.despawnedAfter) {
      if (at > reader.lastRun) reverts.despawned.add(id)
    }
  }

  const restoreOptionalMap = <K, V>(target: Map<K, V>, from: ReadonlyMap<K, V> | undefined): void => {
    if (from === undefined) {
      if (target.size > 0) target.clear()
      return
    }
    target.clear()
    for (const [key, value] of from) target.set(key, value)
  }

  const rewind = (value: Checkpoint.Checkpoint<Root>): Result.Result<void, Checkpoint.RewindError> => {
    if (frameOpen) throw openFrameDefect("runtime.rewind")
    if (inTick) throw new Error("runtime.rewind was called while a schedule is running: the running systems' queued commands would land on the rewound world; rewind between ticks")
    const mark = CheckpointInternal.internalOf(value) as RuntimeMark | ReleasedMark | undefined
    if (mark === undefined || mark.owner !== checkpointOwner) return Result.failure({ _tag: "OtherRuntime" })
    if (mark.released !== undefined) return Result.failure({ _tag: "Released", reason: mark.released })
    // Services first: a failed restore leaves the world as it is.
    if (rewindables !== undefined) {
      const failed = RewindableInternal.restoreAll(rewindables, mark.rewindables!)
      if (failed !== undefined) return Result.failure({ _tag: "RestoreFailed", service: failed.service, error: failed.error })
    }
    const index = runtimeMarks.length === 1 && runtimeMarks[0] === mark ? 0 : runtimeMarks.indexOf(mark)

    // Restore rewound schedule readers first and detect whether any outside reader needs a diff.
    rewindEpoch += 1
    const epoch = rewindEpoch
    const systems = mark.readerSystems
    const positions = mark.buffers.readerPositions
    const cachedSlots = lastRewoundEntry !== undefined && lastRewoundEntry.systems === systems && lastRewoundEntry.slotEpoch === slotEpoch && lastRewoundEntry.allResolved
      ? lastRewoundEntry.slots
      : undefined
    let rewoundCount = 0
    for (let i = 0; i < systems.length; i++) {
      const system = systems[i]!
      const reader = cachedSlots !== undefined ? cachedSlots[i]!.reader : slots.get(system)?.reader
      if (reader === undefined) continue
      const base = i * 4
      const since = positions[base]!
      if (since < 0) {
        // A system first run after the checkpoint starts over, as if it never
        // ran: unregistered, so it holds nothing until its first run again.
        forgetSlot(system, reader)
        continue
      }
      reader.rewindMark = epoch
      rewoundCount += 1
      reader.since = since
      reader.lastRun = positions[base + 1]!
      reader.streamSince = positions[base + 2]!
      reader.streamLastRun = positions[base + 3]!
      reader.reverts = undefined
    }
    let needsDiff = false
    if (allReaders.size > rewoundCount) {
      for (const reader of allReaders) {
        if (reader.rewindMark !== epoch && reader.lastRun > mark.world.tick) {
          needsDiff = true
          break
        }
      }
    }

    let putBack: Set<number> | undefined
    if (needsDiff) {
      putBack = new Set<number>()
      for (let slot = 0; slot < resourceChangedAt.length; slot++) {
        if (resourceChangedAt[slot]! > mark.world.tick) putBack.add(slot)
      }
    }
    const rewound = world.rewindToMark(mark.world, needsDiff)
    if (index + 1 < runtimeMarks.length) {
      for (let newer = index + 1; newer < runtimeMarks.length; newer++) releaseMark(runtimeMarks[newer]!, "rewound")
      runtimeMarks.length = index + 1
    }

    if (resourceStore.numbers.length > 0) {
      const savedResValues = mark.resourceValues
      if (savedResValues.length > 0) {
        for (let slot = 0; slot < savedResValues.length; slot++) {
          resourceStore.values[slot] = savedResValues[slot]
        }
      }
      resourceStore.numbers.set(mark.buffers.resourceNumbers)
      resourceStore.present.set(mark.buffers.resourcePresent)
      resourceStore.numericTx.fill(0)
      resourceChangedAt.set(mark.buffers.resourceChangedAt)
    }
    if (machineCurrent.length > 0) {
      const savedMachines = mark.currentMachines
      for (let slot = 0; slot < machineCurrent.length; slot++) {
        machineCurrent[slot] = slot < savedMachines.length ? savedMachines[slot] : undefined
      }
    }
    if (pendingMachines.size > 0 || mark.pendingMachines !== undefined) restoreOptionalMap(pendingMachines, mark.pendingMachines)
    if (previousMachines.size > 0 || mark.previousMachines !== undefined) restoreOptionalMap(previousMachines, mark.previousMachines)
    if (pendingCommands.length > 0 || mark.pendingCommands !== undefined) pendingCommands.restore(mark.pendingCommands)
    if (pendingOrigins.length > 0 || mark.pendingOrigins !== undefined) {
      pendingOrigins.length = 0
      if (mark.pendingOrigins !== undefined) {
        for (let i = 0; i < mark.pendingOrigins.length; i++) pendingOrigins.push(mark.pendingOrigins[i]!)
      }
    }
    // Host readers copy what the undone ticks published before the streams go back.
    if (hasHostReaders && hostReaders.active()) {
      hostReaders.pull()
      hostReaders.rewound(mark.frame)
    }
    const hasStreams = events.hasLogs() || transitionEvents.hasLogs() || relationFailures.hasLogs() || droppedRelations.hasLogs()
    if (hasStreams) {
      if (events.hasLogs()) events.rewind(mark.events, mark.world.tick)
      if (transitionEvents.hasLogs()) transitionEvents.rewind(mark.transitionEvents, mark.world.tick)
      if (relationFailures.hasLogs()) relationFailures.rewind(mark.relationFailures, mark.world.tick)
      if (droppedRelations.hasLogs()) droppedRelations.rewind(mark.droppedRelations, mark.world.tick)
      releaseStreams()
    }

    if (needsDiff) {
      for (const reader of allReaders) {
        // A reader that has not run since the checkpoint never saw what the rewind undid.
        if (reader.rewindMark !== epoch && reader.lastRun > mark.world.tick) revert(reader, rewound, putBack!)
      }
    }
    return succeeded
  }

  const tracedRewind = (value: Checkpoint.Checkpoint<Root>): Result.Result<void, Checkpoint.RewindError> => {
    const from = world.currentTick()
    const mark = CheckpointInternal.internalOf(value) as RuntimeMark | ReleasedMark | undefined
    const result = rewind(value)
    // The ticks it undoes run again and count again: none of their failures stays counted as unread.
    if (result.ok) forgetUnreadWrites()
    if (tracing || hostListeners.size > 0) {
      const event: Debug.RewindEvent = { type: "rewind", frame: frameCount, tick: from, toTick: mark?.owner === checkpointOwner ? mark.world.tick : from, ok: result.ok }
      if (tracing) emit(event)
      emitHost(event)
    }
    return result
  }

  const runtime: Runtime<S, Services, Resources, Root, Machines> = {
    schema: options.schema,
    services: providedServices,
    resourceValues: options.resources as Resources,
    machineValues: providedMachines,
    tick: (function (s0?: ExecutableScheduleDefinition<S, any, any, any, any>) {
      if (arguments.length === 1 && !debugEnabled && hostListeners.size === 0 && !tracing) {
        if (frameOpen) throw openFrameDefect("runtime.tick")
        if (ticking) throw new Error("runtime.tick cannot run inside another tick")
        ticking = true
        inTick = true
        try {
          if (!hasHostReaders && !events.hasLogs() && !transitionEvents.hasLogs() && !relationFailures.hasLogs() && !droppedRelations.hasLogs()) {
            frameCount += 1
            world.advanceFrame()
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
    // The gate is type-only: the functions exist on every runtime.
    snapshot,
    checksum,
    restore: tracedRestore,
    checkpoint: checkpoint as Runtime<S, Services, Resources, Root, Machines>["checkpoint"],
    // Restore failures are typed per service in the interface; the runtime only knows their names.
    rewind: (debugEnabled ? tracedRewind : rewind) as Runtime<S, Services, Resources, Root, Machines>["rewind"],
    events: hostEventReader as Runtime<S, Services, Resources, Root, Machines>["events"],
    inspect,
    send: send as Runtime<S, Services, Resources, Root, Machines>["send"]
  }
  if (!debugEnabled) {
    return runtime
  }

  const keyedNames = <A extends { readonly key: symbol }>(entries: Iterable<readonly [string, A]>): Map<symbol, string> =>
    new Map([...entries].map(([name, value]) => [value.key, name] as const))
  debugNames = {
    resources: new Map(resourceDescriptors.map((descriptor) => [descriptor.key, descriptor.name] as const)),
    events: keyedNames((Object.values(options.schema.events) as ReadonlyArray<Descriptor.Any>).map((descriptor) => [descriptor.name, descriptor] as const)),
    machines: keyedNames(machinesByName),
    relations: keyedNames(relationsByName)
  }

  const worldHooks: WorldHooks = {
    spawned: (entity, components) => recordEffect({ kind: "spawn", entity, components }),
    despawned: (entity) => recordEffect({ kind: "despawn", entity }),
    inserted: (entity, ordinal, value) =>
      recordEffect({ kind: "insert", entity, component: world.descriptorAt(ordinal).name, value }),
    overwritten: (entity, ordinal, before, after) =>
      recordEffect({ kind: "overwrite", entity, component: world.descriptorAt(ordinal).name, before, after }),
    removed: (entity, ordinal) => recordEffect({ kind: "remove", entity, component: world.descriptorAt(ordinal).name }),
    related: (entity, relation, target) => recordEffect({ kind: "relate", entity, relation: relation.name, target }),
    unrelated: (entity, relation) => recordEffect({ kind: "unrelate", entity, relation: relation.name })
  }

  const dump = (filter?: Debug.DumpFilter<S>): Debug.WorldDump => {
    const required = (filter?.with ?? []).map((descriptor) => world.ordinalOf(descriptor))
    const only = filter?.entities === undefined ? undefined : new Set(filter.entities)
    const limit = filter?.limit ?? Number.POSITIVE_INFINITY
    const entities: Array<Debug.EntityDump> = []
    world.forEachLiveChunkRow((chunk, row, id) => {
      if (entities.length >= limit) return
      if (only !== undefined && !only.has(id)) return
      const arch = chunk.arch
      for (let i = 0; i < required.length; i++) {
        if (arch.ordToLocal[required[i]!] === -1) return
      }
      const components: Record<string, unknown> = {}
      const ords = arch.ordinals
      for (let k = 0; k < ords.length; k++) {
        const ord = ords[k]!
        components[world.descriptorAt(ord).name] = world.readChunkValue(chunk, row, ord)
      }
      const relations: Record<string, number> = {}
      for (const relation of world.relationDefinitions) {
        const target = world.relationTarget(relation, id)
        if (target !== undefined) relations[relation.name] = target
      }
      entities.push({ id, components, relations })
    })
    const dumpedResources: Record<string, unknown> = {}
    for (let slot = 0; slot < resourceDescriptors.length; slot++) {
      if (resourceStore.present[slot] !== 0) {
        dumpedResources[resourceDescriptors[slot]!.name] = Cells.readSlotValue(resourceStore, slot)
      }
    }
    const dumpedMachines: Record<string, Debug.MachineDump> = {}
    for (const [name, machine] of machinesByName) {
      const current = getMachine(machine.key)
      if (current === undefined) continue
      const pending = pendingMachines.get(machine.key)
      const previous = previousMachines.get(machine.key)
      dumpedMachines[name] = {
        current: current as Machine.AnyValue,
        ...(pending === undefined ? {} : { pending: pending.value as Machine.AnyValue }),
        ...(previous === undefined ? {} : { previous: previous as Machine.AnyValue })
      }
    }
    const pendingList = new Array<{ readonly tag: string; readonly system: string }>(pendingCommands.length)
    for (let i = 0; i < pendingCommands.length; i++) {
      pendingList[i] = { tag: commandTag(pendingCommands.kinds[i]!), system: pendingOrigins[i] ?? "(unknown)" }
    }
    return {
      version: 1,
      frame: frameCount,
      tick: world.currentTick(),
      entityCount: world.recordCount(),
      entities,
      resources: dumpedResources,
      machines: dumpedMachines,
      pendingCommands: pendingList
    }
  }

  const streams = (): ReadonlyArray<Debug.StreamStatus> => {
    const result: Array<Debug.StreamStatus> = []
    const windowBoundary = world.retainedAfter()
    const inspectStore = (
      kind: Debug.StreamStatus["kind"],
      store: Streams.Streams<unknown>,
      names: ReadonlyMap<symbol, string>
    ): void => {
      for (const entry of store.inspect()) {
        let holder: { readonly system: string; readonly lastRun: number } | undefined
        const readers = entry.readers.map((cursor): Debug.StreamReaderStatus => {
          const known = streamReaders.get(cursor)
          const system = known?.system ?? "(unknown)"
          if (holder === undefined || cursor.streamLastRun < holder.lastRun) holder = { system, lastRun: cursor.streamLastRun }
          return {
            system,
            unread: store.since(entry.key, cursor.streamLastRun).length,
            lagged: known !== undefined && store.lagged(entry.key, known.reader.streamLastRun, known.reader.registeredAt)
          }
        })
        const heldByReader = entry.oldestTick !== undefined && entry.oldestTick <= windowBoundary
          && holder !== undefined && holder.lastRun < entry.oldestTick
        result.push({
          kind,
          stream: names.get(entry.key) ?? "(unknown)",
          size: entry.size,
          capacity: store.capacity,
          readers,
          heldBy: heldByReader ? holder!.system : undefined
        })
      }
    }
    inspectStore("event", events, debugNames.events)
    inspectStore("transitionEvent", transitionEvents, debugNames.machines)
    inspectStore("relationFailure", relationFailures as Streams.Streams<unknown>, debugNames.relations)
    inspectStore("droppedRelation", droppedRelations as Streams.Streams<unknown>, debugNames.relations)
    return result
  }

  /**
   * `debug.beginFrame`: the frame `tryTick(schedule)` runs, one step per
   * `next()`. It replays `tryTick`, `runScheduleUnsafe`, and `runSteps` in
   * order (checks, frame advance, host and trace events, steps, ignored
   * failures), so a stepped frame and a ticked one are the same frame.
   */
  const beginFrame = (
    schedule: ExecutableScheduleDefinition<S, any, any, any, any>
  ): Result.Result<Debug.FrameCursor<SystemFailure>, MissingRuntimeRequirements | TickOrderViolation> => {
    if (frameOpen) throw openFrameDefect("debug.beginFrame")
    if (inTick || ticking) throw new Error("debug.beginFrame was called while a schedule is running: begin a frame between ticks")
    reportUnread("next-tick")
    const missing = schedule.requirements
      .filter((requirement) => !hasRequirement(requirement))
      .map(({ kind, name }) => ({ kind, name }))
    if (missing.length > 0) {
      return watchResult(Result.failure({ kind: "MissingRuntimeRequirements" as const, requirements: missing }), [schedule])
    }
    const issues = OrderInternal.tickOrderIssues(schedule.steps)
    if (issues.length > 0) {
      return watchResult(Result.failure({ kind: "TickOrderViolation" as const, issues }), [schedule])
    }
    const steps = schedule.steps
    inTick = true
    try {
      advanceFrame()
    } finally {
      inTick = false
    }
    const frame = frameCount
    const hosted = hostListeners.size > 0
    if (hosted) emitHost({ type: "tick.start", schedules: [schedule], frame, tick: world.currentTick() })
    changedMachines = new Set()
    const label = scheduleName(schedule)
    // Like `traceSchedule`: the schedule events are emitted when tracing was on at its start.
    const traced = tracing
    if (traced) emit({ type: "schedule.start", frame, schedule: label })
    const started = traced ? now() : 0
    let index = 0
    let ended = false
    frameOpen = true
    const end = (result: Result.Result<void, SystemFailure>): void => {
      ended = true
      frameOpen = false
      if (traced) emit({ type: "schedule.end", frame, schedule: label, ok: result.ok, ms: HostClockModule.elapsed(started, now()) })
      if (hosted) {
        emitHost(result.ok
          ? { type: "tick.end", schedules: [schedule], frame, outcome: "ok" }
          : { type: "tick.end", schedules: [schedule], frame, outcome: "failed", error: result.error })
      }
    }
    const runStep = (step: Schedule.ScheduleStep, at: number): Result.Result<void, SystemFailure> => {
      if (Schedule.isSystemStep(step)) return runSystem(step as SystemDefinition<any, any, any>, schedule, at)
      if (step.kind === "applyDeferred") {
        applyDeferred()
        return succeeded
      }
      return applyStateTransitions(step.bundle as never)
    }
    const cursor: Debug.FrameCursor<SystemFailure> = {
      frame,
      remaining: () => ended ? [] : steps.slice(index).map(DebugInternal.describeStep),
      next: () => {
        if (ended) throw new Error("FrameCursor.next was called after the frame ended: begin another frame")
        if (inTick) throw new Error("FrameCursor.next was called while a step is running: step the frame from the host, between steps")
        const at = index
        const step = steps[at]!
        index += 1
        inTick = true
        schedulePath.push(label)
        let result: Result.Result<void, SystemFailure>
        try {
          result = runStep(step, at)
        } catch (defect) {
          ended = true
          frameOpen = false
          if (hosted) emitHost({ type: "tick.end", schedules: [schedule], frame, outcome: "defect", error: defect })
          throw defect
        } finally {
          schedulePath.pop()
          inTick = false
        }
        if (!result.ok) {
          end(result)
          return watchResult(result, [schedule])
        }
        const last = index === steps.length
        if (last) end(result)
        return Result.success({ step: DebugInternal.describeStep(step), ended: last })
      }
    }
    if (steps.length === 0) end(succeeded)
    return Result.success(cursor)
  }

  let describeOnlySchedules = new Set<string>()
  const handle: Debug.Handle<S, Root> = {
    beginFrame: beginFrame as Debug.Handle<S, Root>["beginFrame"],
    // Each call adds to what earlier calls declared: a session or lint target
    // that names its own schedules or events never drops the game's.
    nameSchedules(named, opts) {
      const describeOnly = new Set(opts?.describeOnly ?? [])
      for (const [name, schedule] of Object.entries(named)) {
        for (const [earlier, earlierName] of scheduleNames) {
          if (earlierName === name || earlier === schedule) scheduleNames.delete(earlier)
        }
        scheduleNames.set(schedule, name)
        if (describeOnly.has(name)) describeOnlySchedules.add(name)
        else describeOnlySchedules.delete(name)
      }
    },
    declareHostEvents(declared) {
      for (const descriptor of declared) hostEvents.add(descriptor.name)
    },
    declareHostReads(declared) {
      for (const descriptor of declared) hostReads.add(descriptor.name)
    },
    describe: () => DebugInternal.describe({
      schema: options.schema,
      machines: [...new Set(machinesByName.values())],
      currentMachine: (machine) => getMachine(machine.key) as Machine.AnyValue | undefined,
      providesMachine: (machine) => providedMachineKeys.has(machine.key),
      scopes: options.scopeDefinitions,
      providedServices: Object.keys(providedServices),
      serviceLints: Object.entries(providedServices as Record<string, unknown>).flatMap(([name, value]) => {
        const report = typeof value === "object" && value !== null ? (value as Partial<Debug.ReportsLints>)[Debug.serviceLints] : undefined
        return typeof report === "function" ? [[name, report.call(value)] as const] : []
      }),
      externallyWrittenEvents: new Set([...externallyWrittenEvents, ...hostEvents]),
      hostReadEvents: hostReads,
      relationMutations,
      commandUses,
      ranSystems,
      consumedPlacements: [...consumedAt].map(([name, bySchedule]) => [name, [...bySchedule].flatMap(([schedule, steps]) => {
        const named = scheduleNames.get(schedule)
          ?? ("transition" in schedule ? DebugInternal.transitionScheduleName(schedule as Machine.StateMachine.AnyTransitionSchedule<S, Root>) : undefined)
        return [...steps].map(([index, system]) => named === undefined
          ? `${system} (${scheduleName(schedule)}, step ${index}, unnamed)`
          : `${system} (${named}#${index})`)
      })] as const),
      requirementViolations: [...requirementViolations.values()],
      nextStateReplacements: [...nextStateReplacements.values()],
      staleTargets: [...staleTargets.values()],
      unreadSchemaFailures: unreadSchemaFailuresNow(),
      writesPastCount: columnWrites?.pastCountNow() ?? [],
      nonNumberWrites: columnWrites?.nonNumbersNow() ?? [],
      streamLosses: [...streamLosses.values()],
      hasResource: (descriptor) => hasResourceKey(descriptor.key),
      schedules: [...scheduleNames].map(([schedule, name]) => [name, schedule as ExecutableScheduleDefinition<S>] as const),
      describeOnlySchedules,
      declaredSaveSchema: options.saves?.schema,
      declaredSaveVersion: options.saves?.latest
    }),
    dump,
    observe(listener) {
      traceListeners.add(listener)
      tracing = true
      world.setHooks(worldHooks)
      return () => {
        traceListeners.delete(listener)
        if (traceListeners.size === 0) {
          tracing = false
          world.setHooks(undefined)
        }
      }
    },
    observeHost(listener) {
      hostListeners.add(listener)
      return () => {
        hostListeners.delete(listener)
      }
    },
    checkIgnoredFailures: () => reportUnread("session-end"),
    saveRoundTrip,
    streams,
    population: () => {
      const components: Record<string, number> = {}
      for (const descriptor of Object.values(options.schema.components) as ReadonlyArray<Descriptor<"component", string, unknown>>) {
        components[descriptor.name] = world.memberCount(world.ordinalOf(descriptor))
      }
      return { entities: world.recordCount(), components }
    },
    frame: () => frameCount
  }
  return Object.assign(runtime, { debug: handle })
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
  const Enabled extends Debug.Option | undefined = undefined,
  const Checkpoints extends number = 16
>(options: {
  readonly schema: S
  readonly services: ProvidedServices
  readonly resources?: Resources & ExactResources<S, Resources>
  readonly machines?: ProvidedMachines
  readonly machineDefinitions?: ReadonlyArray<Machine.StateMachine.Any>
  /** Scopes whose members a committed state change despawns; `Game.Runtime.make` passes every `Game.EntityScope`. */
  readonly scopeDefinitions?: ReadonlyArray<EntityScopeModule.EntityScope.Any>
  /** Attaches a `debug` handle to the runtime, timed by `hostClock`, and freezes every value written to the world; see the `Debug` module. */
  readonly debug?: Enabled
  /** The game's save migrations (`Snapshot.migrations`), applied by `restore`. */
  readonly saves?: Snapshot.Migrations
  /**
   * How many checkpoints `runtime.checkpoint` keeps, a positive whole number
   * ({@link Checkpoint.defaultWindow} by default). An invalid literal does not
   * compile; a computed value that is not a positive safe integer throws.
   */
  readonly checkpoints?: ValidPositiveSafeWhole<Checkpoints, "checkpoints must be a positive whole number (1 or more)">
}): MakeRuntimeResult<S, Simplify<RuntimeServicesOf<ProvidedServices>>, Resources, Root, RuntimeMachinesOf<ProvidedMachines>, Enabled> => {
  const validated = collectConstructedRegistryValues(options.schema.resources, options.resources)
  if (!validated.ok) {
    return Result.failure({ resources: validated.error }) as never
  }
  const checkpoints = (options.checkpoints as number | undefined) ?? Checkpoint.defaultWindow
  if (!Number.isSafeInteger(checkpoints) || checkpoints < 1) {
    throw new Error(`Game.Runtime.make: checkpoints must be a positive whole number, got ${checkpoints}`)
  }
  const runtime = makeValidatedRuntime({
    schema: options.schema,
    services: options.services,
    resources: validated.value,
    machines: options.machines,
    machineDefinitions: options.machineDefinitions ?? [],
    scopeDefinitions: options.scopeDefinitions ?? [],
    debug: options.debug,
    saves: options.saves,
    checkpoints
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
