/**
 * Implementation of the public `Runtime` module. `src/Runtime.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type * as Debug from "../../Debug.ts"
import type * as DescriptorModule from "../../Descriptor.ts"
import type { Descriptor } from "../../Descriptor.ts"
import type * as Entity from "./Entity.ts"
import type * as Inspector from "./Inspector.ts"
import * as Cells from "../cells.ts"
import type { CommandRuntimeAttachFn, CommandVerbTable, FastCommandQueue, RuntimeCommands } from "../commands.ts"
import { sameValue } from "../equal.ts"
import { constructionOf } from "../schema.ts"
import type { ExtraFields } from "../exact.ts"
import { makeQueryEngine, type QueryHandleInternals } from "../queries.ts"
import type * as HostReadersInternal from "../hostReaders.ts"
import { allocateEntity as world_allocateEntity, isRunActive as world_isRunActive, makeWorld } from "../world.ts"
import { advanceFrame as world_advanceFrame, advanceTick as world_advanceTick, beginTransaction as world_beginTransaction, commitTransaction as world_commitTransaction, endRun as world_endRun, enterStep as world_enterStep, exitStep as world_exitStep, ordinalOf as world_ordinalOf, rollbackTransaction as world_rollbackTransaction } from "../world.ts"
import type * as Machine from "./Machine.ts"
import type * as Query from "./Query.ts"
import type { QueryBatch, QueryMatch, ReadonlyValue } from "./Query.ts"
import type * as Relation from "./Relation.ts"
import { commandAttachSymbol, commandVerbSymbol, conditionAttachSymbol, eventAttachSymbol, lifecycleAttachSymbol, queryHandleInternalsSymbol, transitionEventAttachSymbol } from "../featureSymbols.ts"
import type { CompiledCondition, ConditionAttachFn, RuntimeConditions } from "../runtimeConditions.ts"
import type { EventAttachFn, RuntimeEvents } from "../runtimeEvents.ts"
import type { MachineAttachFn, RuntimeMachinesController, TransitionEventAttachFn } from "../runtimeMachines.ts"
import type { LifecycleAttachFn } from "../worldLifecycle.ts"
import type { Phase, PhaseAttachFn } from "../worldPhase.ts"
import type { RuntimeRelations } from "../worldRelations.ts"
import type { ScopeAttachFn } from "../worldScopes.ts"
import type * as Requirement from "../../Requirement.ts"
import * as Result from "../../Result.ts"
import * as Schedule from "./Schedule.ts"
import * as OrderInternal from "../order.ts"
import type * as EntityScopeModule from "./EntityScope.ts"
import type * as Snapshot from "../../Snapshot.ts"
import { attachDebugSymbol, type DebugCapability } from "../debugSymbol.ts"
import type { DebugSessionPreWorld, RuntimeDebugController } from "../debugRuntime.ts"
import { runtimeInternalsSymbol, type ReaderState, type RuntimeCheckpointHook, type RuntimeInternals, type SystemSlot } from "../runtimeSymbol.ts"
import type { ExecutableScheduleDefinition } from "./Schedule.ts"
import type { Registry, Schema } from "../../Schema.ts"
import type {
  ResourceChangedView,
  LookupApi,
  QueryIteration,
  QueryLookups,
  SystemContext,
  SystemDefinition,
  SystemFailure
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

/** How many ticks of events a host reader that is not read keeps (`Events.reader(...)`, and a netcode session's confirmed events); older ones are lost, reported with `reason: "unread"`. */
export const eventWindow: number = 1024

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
  readonly scopeAttach: ScopeAttachFn | undefined
  readonly lifecycleAttach: LifecycleAttachFn | undefined
  readonly machineAttach: MachineAttachFn | undefined
  readonly transitionEventAttach: TransitionEventAttachFn | undefined
  readonly phaseAttach: PhaseAttachFn | undefined
  readonly conditionAttach: ConditionAttachFn | undefined
  readonly commandAttach: CommandRuntimeAttachFn | undefined
  readonly commandVerbs: CommandVerbTable | undefined
  readonly debug: Debug.Enabled | undefined
  readonly saves: Snapshot.Migrations | undefined
}): Runtime<S, Services, Resources, Root, Machines> => {
  const debugSession: DebugSessionPreWorld | undefined =
    (options.debug as DebugCapability | undefined)?.[attachDebugSymbol]?.(undefined)
  let debug: RuntimeDebugController<S, Root> | undefined
  let cp: RuntimeCheckpointHook | undefined
  const watchWrite = debugSession?.watchWrite

  const world = makeWorld(options.schema, streamCapacity, debugSession?.worldDebugConfig, watchWrite)
  if (options.scopeAttach !== undefined) {
    world.scopes = options.scopeAttach(world, options.scopeDefinitions)
  }
  if (options.lifecycleAttach !== undefined) {
    world.lifecycle = options.lifecycleAttach(world)
  }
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

  const machineEntries = (options.machines ?? machines())[runtimeMachinesEntries]
  const eventDescriptors = Object.values(options.schema.events) as ReadonlyArray<Descriptor.Any>
  let runtimeEvents: RuntimeEvents | undefined
  if (eventDescriptors.length > 0) {
    const attach = (eventDescriptors[0] as unknown as Record<symbol, EventAttachFn | undefined>)[eventAttachSymbol]
    if (attach !== undefined) {
      runtimeEvents = attach(streamCapacity, new Set(eventDescriptors.map((d) => d.key)), () => debug?.freeze)
    }
  }
  const runtimeRelations: RuntimeRelations<Root> | undefined = world.relations?.attachRuntime<Root>(streamCapacity, () => debug)

  let commandsCtrl: RuntimeCommands<S, Root> | undefined = options.commandAttach?.({
    schema: options.schema,
    world,
    scopeDefinitions: options.scopeDefinitions,
    verbs: options.commandVerbs ?? {},
    runtimeRelations,
    getDebug: () => debug
  })
  const ensureCommands = (specCommands: unknown): RuntimeCommands<S, Root> => {
    const rec = specCommands as Record<symbol, unknown>
    const verbs = rec[commandVerbSymbol] as CommandVerbTable | undefined
    if (commandsCtrl === undefined) {
      const attach = rec[commandAttachSymbol] as CommandRuntimeAttachFn
      commandsCtrl = attach({
        schema: options.schema,
        world,
        scopeDefinitions: options.scopeDefinitions,
        verbs: verbs ?? {},
        runtimeRelations,
        getDebug: () => debug
      })
    } else if (verbs !== undefined) {
      commandsCtrl.mergeVerbs(verbs)
    }
    return commandsCtrl
  }

  let frameCount = 0
  const providedServices = { ...(options.services as unknown as Record<string, unknown>) } as unknown as Services
  const providedMachines = (options.machines ?? machines()) as unknown as Machines
  const succeeded = Result.success(undefined)
  let phase: Phase | undefined
  const absentValue = Symbol.for("ritmo/absent-value")

  const machinesCtrl: RuntimeMachinesController | undefined = options.machineAttach?.({
    world,
    machineDefinitions: options.machineDefinitions,
    machineEntries,
    streamCapacity,
    transitionEventAttach: options.transitionEventAttach,
    phaseAttach: options.phaseAttach,
    initialFreeze: debugSession?.freeze,
    getDebug: () => debug,
    getTxId: () => resourceStore.txId,
    getPhase: () => phase,
    phaseHost: {
      world,
      resourceStore,
      resourceChangedAt,
      getPendingCommands: () => commandsCtrl?.pendingCommands,
      getRuntimeEvents: () => runtimeEvents,
      getMachineCurrent: () => machinesCtrl!.machineCurrent,
      pendingMachines: undefined as never,
      absentValue,
      setPhase: (next) => { phase = next },
      onPhaseBegin: () => debug?.onPhaseBegin() ?? 0,
      onPhaseRollback: (opened, origins) => { if (debug !== undefined) debug.onPhaseRollback(opened, origins) }
    },
    applyDeferred: (marker) => applyDeferred(marker),
    runSteps: (schedule) => runSteps(schedule),
    despawnTriggeredScopes: (machineKey, snapshot) => {
      world.scopes?.despawnTriggered(machineKey, snapshot, debug, (scope) => {
        if (debug !== undefined) debug.noteCommand("despawnsScope", scope.name)
        world.scopes?.destroy(scope.key)
      })
    },
    succeeded
  })
  if (machinesCtrl !== undefined) {
    ;(machinesCtrl.opts.phaseHost as { pendingMachines: unknown }).pendingMachines = machinesCtrl.pendingMachines
  }

  let conditionsCtrl: RuntimeConditions | undefined = options.conditionAttach?.({
    world,
    machines: machinesCtrl,
    slotOf: (sys, holds) => slotOf(sys, holds)
  })
  const ensureConditions = (raw: unknown): RuntimeConditions => {
    if (conditionsCtrl === undefined) {
      const attach = (raw as Record<symbol, ConditionAttachFn | undefined>)[conditionAttachSymbol]!
      conditionsCtrl = attach({
        world,
        machines: machinesCtrl,
        slotOf: (sys, holds) => slotOf(sys, holds)
      })
    }
    return conditionsCtrl
  }

  const emptyLookup = {} as unknown as LookupApi<Root, any>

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
      return runtimeRelations!.children(target, relation, (ids) => this.matching(ids))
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

    get [queryHandleInternalsSymbol](): QueryHandleInternals {
      return { engine: queries, query: this.query, reader: this.reader }
    }
  }

  const makeQueryHandle = <Q extends Query.Query.Any<Root>>(
    query: Q,
    reader: ReaderState,
    lookup: LookupApi<Root, any>,
    queried: { accessed: boolean }
  ): QueryIteration<Q> & QueryLookups<Q, any> =>
    new QueryHandle(query, reader, lookup, queried) as unknown as QueryIteration<Q> & QueryLookups<Q, any>

  /** Keeps a reader's position from before the phase, the first time the phase moves it. */
  const journalReader = (reader: ReaderState): void => {
    if (phase !== undefined && !phase.readers.has(reader)) {
      phase.readers.set(reader, [reader.since, reader.lastRun, reader.streamSince, reader.streamLastRun, reader.reverts])
    }
  }

  // A compiled system without queries or commands cannot access component
  // pages. Resource, stream and machine journals are still independent.
  const beginSystemTransaction = (components = true): void => {
    if (components) world_beginTransaction(world)
    resourceStore.txId += 1
    resourceStore.dirtyCount = 0
    if (machinesCtrl !== undefined) machinesCtrl.machineDirtyCount = 0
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
    machinesCtrl?.commitTx(phase)
    if (runtimeEvents !== undefined && runtimeEvents.dirtyCount > 0) {
      runtimeEvents.commit(world)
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
    machinesCtrl?.rollbackTx()
    if (runtimeEvents !== undefined && runtimeEvents.dirtyCount > 0) {
      runtimeEvents.rollback()
    }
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

  const evaluateCondition = (condition: Machine.Condition): boolean =>
    ensureConditions(condition).evaluate(condition)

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
    queue: FastCommandQueue<S, Root> | undefined,
    queried: { accessed: boolean }
  ): SystemContext<any> => {
    const spec = system.spec
    const lookup = runtimeRelations?.lookup ?? emptyLookup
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
          ? watch(runtimeEvents!.makeReadView(access.descriptor.key, reader), `events ${access.descriptor.name}`)
          : runtimeEvents!.makeWriteView(access.descriptor.key)),
      machines: mapRecord(spec.machines as Record<string, any>, (access) =>
        access.mode === "update" ? machinesCtrl!.makeUpdateView(access.machine) : machinesCtrl!.makeReadView(access.machine)),
      nextMachines: mapRecord(spec.nextMachines as Record<string, any>, (access) => machinesCtrl!.makeNextWriteView(access.machine)),
      transitionEvents: mapRecord(spec.transitionEvents as Record<string, any>, (access) =>
        watch(machinesCtrl!.makeTransitionEventReadView(access.machine, reader, access[transitionEventAttachSymbol]), `transition events ${access.machine.name}`)),
      transitions: mapRecord(spec.transitions as Record<string, any>, (access) => machinesCtrl!.makeTransitionReadView(access.machine)),
      removed: mapRecord(spec.removed as Record<string, any>, (access) => {
        const lc = world.lifecycle ?? (access[lifecycleAttachSymbol] as LifecycleAttachFn)(world)
        return watch(lc.makeRemovedReadView<Root>(access.descriptor, reader), `removed ${access.descriptor.name}`)
      }),
      despawned: mapRecord(spec.despawned as Record<string, any>, (access) => {
        const lc = world.lifecycle ?? (access[lifecycleAttachSymbol] as LifecycleAttachFn)(world)
        return watch(lc.makeDespawnedReadView<Root>(reader), "despawned")
      }),
      relationFailures: mapRecord(spec.relationFailures as Record<string, any>, (access) => watch(runtimeRelations!.makeFailureReadView(access.relation, reader), `relation failures ${access.relation.name}`)),
      droppedRelations: mapRecord(spec.droppedRelations as Record<string, any>, (access) => watch(runtimeRelations!.makeDroppedReadView(access.relation, reader), `dropped relations ${access.relation.name}`)),
      services: liveServices(spec.services as Record<string, { readonly descriptor: Descriptor.Any }>),
      commands: undefined as unknown
    }
    if (spec.commands !== undefined) {
      const ctrl = ensureCommands(spec.commands)
      let commandSerial = 0
      let commands: ReturnType<RuntimeCommands<S, Root>["makeView"]>
      Object.defineProperty(context, "commands", {
        enumerable: true,
        get() {
          const serial = world.invocation.serial
          if (serial === 0) throw new Error("Use commands only in the system invocation that supplied them")
          if (commandSerial !== serial) {
            commandSerial = serial
            commands = ctrl.makeView(queue!, serial, world.invocation, (s) => world_isRunActive(world, s))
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
    if (runtimeEvents !== undefined) {
      runtimeEvents.register(spec.events as Record<string, { readonly mode: string; readonly descriptor: Descriptor.Any }>, reader)
    }
    const te = machinesCtrl?.transitionEvents
    if (te !== undefined) {
      for (const access of Object.values(spec.transitionEvents as Record<string, { readonly machine: Machine.StateMachine.Any }>)) {
        te.register(access.machine.key, reader)
      }
    }
    if (runtimeRelations !== undefined) {
      runtimeRelations.registerReaders(spec as {
        readonly relationFailures: Record<string, { readonly relation: Relation.Relation.Any }>
        readonly droppedRelations: Record<string, { readonly relation: Relation.Relation.Any }>
      }, reader)
    }
    // Removed/despawned reads use the change-detection cursor, so a system
    // skipped by its run conditions keeps them, like `added`/`changed`.
    const lc = world.lifecycle
    if (lc !== undefined) {
      for (const access of Object.values(spec.removed as Record<string, { readonly descriptor: Descriptor<"component", string, any> }>)) {
        lc.registerRemovedReader(world_ordinalOf(world, access.descriptor), reader)
      }
      if (Object.keys(spec.despawned).length > 0) lc.registerDespawnedReader(reader)
    }
  }

  /** Gated copies (`Schedule.when`) share the state of the system they copy. */
  const stateKey = (system: SystemDefinition<any, any, any>): SystemDefinition<any, any, any> => system.base ?? system

  const slotOf = (system: SystemDefinition<any, any, any>, holdsStreams: boolean): SystemSlot<S, Root> => {
    const key = stateKey(system)
    let slot = slots.get(key)
    if (!slot) {
      const reader: ReaderState = { since: 0, lastRun: 0, streamSince: 0, streamLastRun: 0, registeredAt: world.tick, reverts: undefined, rewindMark: 0 }
      const queried = { accessed: false }
      let commands: FastCommandQueue<S, Root> | undefined
      if (system.spec.commands !== undefined) {
        const ctrl = ensureCommands(system.spec.commands)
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
        commands = ctrl.makeQueue(() => world_allocateEntity(world), isValidQueryTarget, debug?.freeze)
      }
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
    runtimeEvents?.unregister(reader)
    machinesCtrl?.transitionEvents?.unregister(reader)
    runtimeRelations?.unregisterReader(reader)
    world.lifecycle?.unregisterReader(reader)
  }

  const applyDeferred = (marker: Debug.DeferredEvent["marker"] = "applyDeferred"): void => {
    if (commandsCtrl === undefined) {
      world_advanceTick(world)
      return
    }
    commandsCtrl.applyDeferred(marker)
  }

  const applyStateTransitions = (
    bundle?: Schedule.TransitionBundleDefinition<S, ReadonlyArray<Machine.StateMachine.AnyTransitionSchedule<S, Root>>, any, Root, any, any>
  ): Result.Result<void, SystemFailure> => {
    if (machinesCtrl === undefined) {
      applyDeferred("applyStateTransitions")
      return succeeded
    }
    return machinesCtrl.applyStateTransitions(bundle)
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
          const c = ensureConditions(rawWhen[w]!).compile(rawWhen[w]!)
          if (c.kind === "alwaysFalse") {
            whenAlwaysFalse = true
            break
          }
          if (c.kind !== "alwaysTrue") compiledWhen.push(c)
        }
        const compiledPause: Array<CompiledCondition> = []
        for (let p = 0; p < rawPause.length; p++) {
          const c = ensureConditions(rawPause[p]!).compile(rawPause[p]!)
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
        if (!conditionsCtrl!.evaluateCompiled(when[w]!)) {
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
        if (conditionsCtrl!.evaluateCompiled(pauseWhile[p]!)) {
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
      if (machinesCtrl !== undefined) machinesCtrl.machineDirtyCount = 0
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
        if (step.hasCommands) slot.commands!.discard()
        throw defect
      }
      outcome = Result.failure({ _tag: "EntityIdExhausted" })
    }
    if (!outcome.ok) {
      if (step.needsInvocation) world_endRun(world)
      if (nonComp) rollbackSystemTransaction(step.needsInvocation)
      else if (step.needsInvocation) world_rollbackTransaction(world)
      if (step.hasCommands) slot.commands!.discard()
      return Result.failure({ kind: "SystemFailure", system: step.system.name, error: outcome.error })
    }
    world_exitStep(world, step.needsInvocation)
    if (nonComp) {
      if (
        phase === undefined
        && !anyWatchedResource
        && (machinesCtrl === undefined || (machinesCtrl.machineDirtyCount === 0 && machinesCtrl.machineOriginals.size === 0))
        && (runtimeEvents === undefined || runtimeEvents.dirtyCount === 0)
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
      const cmds = slot.commands!
      if (cmds.buffer.length > 0) cmds.buffer.drainInto(commandsCtrl!.pendingCommands)
      cmds.resetSpawns()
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
        if (commandsCtrl === undefined || commandsCtrl.pendingCommands.length === 0) world_advanceTick(world)
        else commandsCtrl.applyDeferred()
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
    if (machinesCtrl !== undefined && machinesCtrl.changedMachines.size > 0) machinesCtrl.changedMachines.clear()
    return debug !== undefined
      ? debug.traceNamedSchedule(schedule, () => runSteps(schedule))
      : runSteps(schedule)
  }

  let hostReaders: ReturnType<typeof HostReadersInternal.make> | undefined

  const advanceFrame = (): void => {
    if (hostReaders !== undefined && hostReaders.active()) hostReaders.pull()
    frameCount += 1
    const boundary = world_advanceFrame(world)
    if (debug !== undefined) debug.onFrame()
    runtimeEvents?.trim(boundary)
    const te = machinesCtrl?.transitionEvents
    if (te !== undefined && te.hasLogs()) te.trim(boundary)
    runtimeRelations?.trim(boundary)
  }

  const tickUnsafe = (schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>): Result.Result<void, SystemFailure> => {
    if (debug !== undefined && debug.isFrameOpen()) throw openFrameDefect("runtime.tick")
    if (ticking) throw new Error("runtime.tick cannot run inside another tick")
    if (debug === undefined && schedules.length === 1) {
      ticking = true
      inTick = true
      try {
        advanceFrame()
        if (machinesCtrl !== undefined && machinesCtrl.changedMachines.size > 0) machinesCtrl.changedMachines.clear()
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
        return machinesCtrl !== undefined && (machinesCtrl.providedMachineKeys.has(requirement.key) || machinesCtrl.has(requirement.key))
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
        if (machinesCtrl !== undefined && machinesCtrl.changedMachines.size > 0) machinesCtrl.changedMachines.clear()
        return runCompiled(schedule) as Result.Result<void, Schedule.FailureOf<Selected>>
      }
      return debug.watchResult(debug.observedTick([schedule], () => runScheduleUnsafe(schedule)), [schedule]) as Result.Result<void, Schedule.FailureOf<Selected>>
    } finally {
      ticking = false
      inTick = false
    }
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
    machines: machinesCtrl,
    getPendingCommands: () => commandsCtrl?.pendingCommands,
    runtimeEvents,
    runtimeRelations,
    getHostReaders: () => hostReaders,
    setHostReaders: (next) => { hostReaders = next },
    slots,
    slotOf,
    getSlotEpoch: () => slotEpoch,
    allReaders,
    localSlots,
    stateKey,
    forgetSlot,
    getFrameCount: () => frameCount,
    getInTick: () => inTick,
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
          if (hostReaders === undefined && !(runtimeEvents !== undefined && runtimeEvents.hasLogs()) && !(machinesCtrl?.transitionEvents !== undefined && machinesCtrl.transitionEvents.hasLogs()) && !(runtimeRelations !== undefined && runtimeRelations.hasLogs())) {
            frameCount += 1
            world_advanceFrame(world)
          } else {
            advanceFrame()
          }
          if (machinesCtrl !== undefined && machinesCtrl.changedMachines.size > 0) machinesCtrl.changedMachines.clear()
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
    tryTick: tryRunSchedule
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
    scopeDefinitions: options.scopeDefinitions,
    machines: machinesCtrl,
    getPendingCommands: () => commandsCtrl?.pendingCommands,
    getCommandWorld: () => commandsCtrl?.commandWorld,
    events: runtimeEvents?.streams,
    relationFailures: runtimeRelations?.relationFailures,
    droppedRelations: runtimeRelations?.droppedRelations,
    dirtyEventSlots: runtimeEvents?.dirtySlots,
    getDirtyEventCount: () => runtimeEvents?.dirtyCount ?? 0,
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
  readonly scopeAttach?: ScopeAttachFn | undefined
  readonly lifecycleAttach?: LifecycleAttachFn | undefined
  readonly machineAttach?: MachineAttachFn | undefined
  readonly transitionEventAttach?: TransitionEventAttachFn | undefined
  readonly phaseAttach?: PhaseAttachFn | undefined
  readonly conditionAttach?: ConditionAttachFn | undefined
  readonly commandAttach?: CommandRuntimeAttachFn | undefined
  readonly commandVerbs?: CommandVerbTable | undefined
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
    scopeAttach: options.scopeAttach,
    lifecycleAttach: options.lifecycleAttach,
    machineAttach: options.machineAttach,
    transitionEventAttach: options.transitionEventAttach,
    phaseAttach: options.phaseAttach,
    conditionAttach: options.conditionAttach,
    commandAttach: options.commandAttach,
    commandVerbs: options.commandVerbs,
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
