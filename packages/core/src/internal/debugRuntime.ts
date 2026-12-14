/**
 * Debug runtime controller, imported ONLY by `Debug.enable(...)`.
 *
 * A release build that never calls `Debug.enable(...)` never bundles this
 * module, `debug.ts`, `debugWorld.ts`, `saveSchema.ts`, or `freeze.ts`.
 */
import * as Debug from "../Debug.ts"
import type { Descriptor } from "../Descriptor.ts"
import type * as DescriptorModule from "../Descriptor.ts"
import * as HostClockModule from "../HostClock.ts"
import type * as Requirement from "../Requirement.ts"
import * as Result from "../Result.ts"
import type { Schema } from "../Schema.ts"
import type * as Snapshot from "../Snapshot.ts"
import * as Cells from "./cells.ts"
import { applyCommand, commandTag, type CommandBuffer } from "./commands.ts"
import * as DebugInternal from "./debug.ts"
import { attachDebugSymbol, type DebugCapability } from "./debugSymbol.ts"
import { makeWorldDebugConfig, type WorldDebugConfig } from "./debugWorld.ts"
import { sameValue } from "./equal.ts"
import { deepFreeze } from "./freeze.ts"
import { metaOf } from "./meta.ts"
import type * as Command from "./modules/Command.ts"
import type * as Entity from "./modules/Entity.ts"
import type * as EntityScopeModule from "./modules/EntityScope.ts"
import type * as Machine from "./modules/Machine.ts"
import type * as Relation from "./modules/Relation.ts"
import type { MissingRuntimeRequirements, TickOrderViolation } from "./modules/Runtime.ts"
import * as Schedule from "./modules/Schedule.ts"
import type { ExecutableScheduleDefinition } from "./modules/Schedule.ts"
import type { SystemDefinition, SystemFailure } from "./modules/System.ts"
import * as OrderInternal from "./order.ts"
import type { EventSlot, PendingMachine, ReaderState, SystemSlot } from "./runtimeSymbol.ts"
import type { RuntimeMachinesController } from "./runtimeMachines.ts"
import { constructionOf, isAsync, type Construction } from "./schema.ts"
import * as Streams from "./streams.ts"
import type { ColumnWatch, World, WorldHooks } from "./world.ts"
import { advanceTick as world_advanceTick, beginRun as world_beginRun, endRun as world_endRun, forEachJournaled as world_forEachJournaled, isColumnF64 as world_isColumnF64, nameAt as world_nameAt, ordinalOf as world_ordinalOf, readChunkValue as world_readChunkValue } from "./world.ts"
import { forEachLiveChunkRow } from "./worldSnapshot.ts"

interface WatchedSystem {
  completed: number
  readonly keepsLocal: boolean
}

type CountedPastCount = { -readonly [Key in keyof Debug.WritePastCount]: Debug.WritePastCount[Key] } & { run: number }
type CountedNonNumber = { -readonly [Key in keyof Debug.NonNumberWrite]: Debug.NonNumberWrite[Key] }

interface UnreadFailures {
  readonly system: string
  readonly subject: string
  readonly runs: WatchedSystem
  count: number
  run: number
  frame: number
  inRun: number
  earlierRun: number
  earlierFrame: number
  inEarlierRun: number
  first: WatchedWrite | undefined
  last: WatchedWrite | undefined
  older: WatchedWrite | undefined
}

interface WatchedWrite {
  settled: boolean
  readonly run: number
  readonly frame: number
  readonly error: unknown
  readonly counted: UnreadFailures
}

interface ComponentRoundTripInfo {
  readonly validateFn: Construction["codec"]["~standard"]["validate"] | undefined
  readonly encode: Construction["encode"]
}

const firstIssueLine = (error: unknown): string => {
  const issue = (error as Partial<DescriptorModule.SchemaIssues>).issues?.[0]
  if (issue === undefined) return "the schema rejected the value"
  const path = (issue.path ?? []).map((segment) => String(typeof segment === "object" && segment !== null ? segment.key : segment)).join(".")
  return path === "" ? issue.message : `${path}: ${issue.message}`
}

const inspectSymbol = /*#__PURE__*/ Symbol.for("nodejs.util.inspect.custom")
function inspectWatchedFailure(this: Result.Failure<unknown>): Result.Failure<unknown> {
  return { ok: this.ok, error: this.error }
}

const asyncRoundTripIssues: DescriptorModule.SchemaIssues = {
  _tag: "SchemaIssues",
  issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
}

/** Host access `debugRuntime` needs from `Runtime.ts`. */
export interface RuntimeDebugHost<S extends Schema.Any = Schema.Any, Root = unknown> {
  readonly schema: S
  readonly saves: Snapshot.Migrations | undefined
  readonly world: World
  readonly providedServices: Record<string, unknown>
  readonly resourceDescriptors: ReadonlyArray<Descriptor<"resource", string, any>>
  readonly resourceStore: Cells.SlotStore
  readonly hasResourceKey: (key: symbol) => boolean
  readonly machineDefinitions: ReadonlyArray<Machine.StateMachine.Any>
  readonly machineEntries: ReadonlyArray<{ readonly machine: Machine.StateMachine.Any; readonly initial: unknown }>
  readonly scopeDefinitions: ReadonlyArray<EntityScopeModule.EntityScope.Any>
  readonly machines: RuntimeMachinesController | undefined
  readonly getPendingCommands: () => CommandBuffer<S> | undefined
  readonly getCommandWorld: () => Command.InternalWorld | undefined
  readonly events: Streams.Streams<unknown> | undefined
  readonly relationFailures: Streams.Streams<Relation.Relation.MutationFailure<Relation.Relation.Any, Root>> | undefined
  readonly droppedRelations: Streams.Streams<Relation.Relation.Dropped<Relation.Relation.Any, Root>> | undefined
  readonly dirtyEventSlots: ReadonlyArray<EventSlot> | undefined
  readonly getDirtyEventCount: () => number
  readonly getFrameCount: () => number
  readonly getInTick: () => boolean
  readonly setInTick: (v: boolean) => void
  readonly getTicking: () => boolean
  readonly getPhase: () => object | undefined
  readonly evaluateCondition: (condition: Machine.Condition) => boolean
  readonly slotOf: (system: SystemDefinition<any, any, any>, holdsStreams: boolean) => SystemSlot<S, Root>
  readonly journalReader: (reader: ReaderState) => void
  readonly beginSystemTransaction: (components?: boolean) => void
  readonly commitSystemTransaction: (components?: boolean) => void
  readonly rollbackSystemTransaction: (components?: boolean) => void
  readonly applyDeferred: (marker?: Debug.DeferredEvent["marker"]) => void
  readonly applyStateTransitions: (bundle?: any) => Result.Result<void, SystemFailure>
  readonly advanceFrame: () => void
  readonly hasRequirement: (requirement: Requirement.RequirementValue) => boolean
  readonly openFrameDefect: (call: string) => Error
  readonly succeeded: Result.Success<void>
}

export interface DebugSessionPreWorld {
  readonly worldDebugConfig: WorldDebugConfig
  readonly watchWrite: Cells.WatchFailure
  readonly freeze: (value: unknown) => void
  readonly bind: <S extends Schema.Any, Root>(host: RuntimeDebugHost<S, Root>) => RuntimeDebugController<S, Root>
}

export interface RuntimeDebugController<S extends Schema.Any = Schema.Any, Root = unknown> {
  readonly handle: Debug.Handle<S, Root>
  readonly freeze: (value: unknown) => void
  readonly isTracing: () => boolean
  readonly hasHostListeners: () => boolean
  readonly isFrameOpen: () => boolean
  readonly recordEffect: (effect: Debug.Effect) => void
  readonly noteCommand: (kind: string, name: string) => void
  readonly noteRelationMutation: (relation: Relation.Relation.Any) => void
  readonly violateRequirement: (
    command: Debug.RequirementViolation["command"],
    entity: number,
    pair: readonly [string, string]
  ) => void
  readonly reportStaleTarget: (command: Debug.StaleTarget["command"], entity: number) => void
  readonly watchAppliedValues: (components: ReadonlyArray<Entity.StagedComponent>) => void
  readonly watchStreamLoss: <V extends { all(): unknown; lagged(): boolean }>(view: V, system: string, stream: string, paused: boolean) => V
  readonly registerStreamReader: (system: SystemDefinition<any, any, any>, reader: ReaderState) => void
  readonly unregisterStreamReader: (reader: ReaderState) => void
  readonly onNextStateQueued: (
    stateMachine: Machine.StateMachine.Any,
    previous: PendingMachine | undefined,
    value: unknown
  ) => string
  readonly onPhaseBegin: () => number
  readonly onPhaseRollback: (openedPhase: object, savedOrigins: number) => void
  readonly runSteps: (schedule: { readonly steps: ReadonlyArray<Schedule.ScheduleStep> }) => Result.Result<void, SystemFailure>
  readonly applyDeferredDebug: (
    batch: CommandBuffer<S>,
    count: number,
    marker: Debug.DeferredEvent["marker"]
  ) => void
  readonly traceSchedule: (name: string, run: () => Result.Result<void, SystemFailure>) => Result.Result<void, SystemFailure>
  readonly traceTransitionSchedule: (
    schedule: Machine.StateMachine.AnyTransitionSchedule<S, Root>,
    run: () => Result.Result<void, SystemFailure>
  ) => Result.Result<void, SystemFailure>
  readonly traceNamedSchedule: (schedule: object, run: () => Result.Result<void, SystemFailure>) => Result.Result<void, SystemFailure>
  readonly traceTransition: (
    machineKey: symbol,
    snapshot: Machine.TransitionSnapshot,
    outcome: Debug.TransitionEvent["outcome"]
  ) => void
  readonly despawnScopeWithTrace: (
    origin: string,
    scope: EntityScopeModule.EntityScope.Any,
    applied: Array<Debug.AppliedCommand>
  ) => void
  readonly emitDeferredScopeCommands: (applied: Array<Debug.AppliedCommand>) => void
  readonly onSend: (eventName: string, publishedTick: number, value: unknown) => void
  readonly onFrame: () => void
  readonly reportUnread: (when: Debug.FailureIgnoredEvent["when"]) => void
  readonly watchResult: <R extends Result.Result<void, unknown>>(
    result: R,
    schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>
  ) => R
  readonly observedTick: (
    schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>,
    run: () => Result.Result<void, SystemFailure>
  ) => Result.Result<void, SystemFailure>
  readonly onRestore: (ok: boolean) => void
  readonly onRewind: (fromTick: number, toTick: number, ok: boolean) => void
  readonly clearPendingOrigins: () => void
  readonly snapshotPendingOrigins: () => ReadonlyArray<string> | undefined
  readonly restorePendingOrigins: (saved: ReadonlyArray<string> | undefined) => void
}

const createDebugSession = (hostClock: HostClockModule.HostClock): DebugSessionPreWorld => {
  // Deferred host reference, bound right after `makeWorld` + runtime stores exist.
  let host!: RuntimeDebugHost<any, any>

  const unreadSchemaFailures = new Map<string, UnreadFailures>()
  const watchedSystems = new Map<string, WatchedSystem>()
  let runningRuns: WatchedSystem | undefined
  let runningKeepsLocal = false
  const undecidedWrites: Array<WatchedWrite> = []
  let undecidedWritesPhase: object | undefined
  let undecidedWritesOfRun = 0
  let runningSystem = "(host)"
  let commandOrigin = "(unknown)"
  let frameOpen = false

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

  const watchWrite: Cells.WatchFailure = (subject, failure) => {
    const error = failure.error
    const frameCount = host.getFrameCount()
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
      if (counted.first?.settled === false) counted.older = counted.first
      else if (counted.last?.settled === false) counted.older = counted.last
      counted.first = undefined
    } else if (counted.frame !== frameCount) {
      counted.frame = frameCount
    }
    counted.count += 1
    counted.inRun += 1
    const write: WatchedWrite = { settled: false, run, frame: frameCount, error, counted }
    if (counted.first === undefined || counted.first.settled) counted.first = write
    counted.last = write
    undecidedWrites.push(write)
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
    return Object.defineProperty(watched, inspectSymbol, { value: inspectWatchedFailure })
  }

  // Column writes state (created before `makeWorld`, uses `host` only during runs/commits)
  const pastCount = new Map<string, CountedPastCount>()
  const nonNumbers = new Map<string, CountedNonNumber>()
  let colWriteRun = 0
  const ofRun = new Map<string, CountedNonNumber>()
  const undecidedCols: Array<{ readonly pastCount: boolean; readonly key: string; readonly by: number }> = []
  const numberStore = new Float64Array(1)
  const unknownSym = Symbol("unknown")
  const converts = (value: unknown): boolean =>
    value === null || value === undefined || typeof value === "boolean" || typeof value === "string"

  let saveRoundTripFn!: (kind: "component" | "resource", name: string, value: unknown) => Result.Result<void, Debug.SaveRoundTripError>

  const fieldNameAt = (ordinal: number, field: number): string | undefined =>
    field < 0 ? undefined : host.world.compStructFields[ordinal]?.[field]

  const storedWhole = (ordinal: number, field: number, whole: unknown): unknown => {
    if (field < 0) {
      numberStore[0] = whole as number
      return numberStore[0]
    }
    const fields = host.world.compStructFields[ordinal]!
    const stored: Record<string, unknown> = { ...(whole as Record<string, unknown>) }
    for (let f = 0; f < fields.length; f++) {
      if (!world_isColumnF64(host.world, ordinal, f)) continue
      const given = stored[fields[f]!]
      if (typeof given === "number") continue
      if (!converts(given)) return unknownSym
      numberStore[0] = given as number
      stored[fields[f]!] = numberStore[0]
    }
    return stored
  }

  const saveRefuses = (name: string, value: unknown): boolean => {
    try {
      const kept = saveRoundTripFn("component", name, value)
      return !kept.ok && (kept.error._tag === "Invalid" || kept.error._tag === "Unencodable")
    } catch {
      return false
    }
  }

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
    const component = world_nameAt(host.world, ordinal)
    const fieldName = fieldNameAt(ordinal, field)
    if (Number.isFinite(stored)) {
      if (by === "write" && fieldName !== undefined) {
        const range = metaOf(host.world.descriptors[ordinal]!)[fieldName]?.range
        if (range !== undefined && (stored < range[0] || stored > range[1])) return
      }
      const saved = storedWhole(ordinal, field, whole)
      if (saved === unknownSym) return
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

  const columnWatch: ColumnWatch = {
    pastCount(ordinal, field, index, rows) {
      const key = `${runningSystem}/${ordinal}`
      const counted = pastCount.get(key)
      if (counted === undefined) {
        pastCount.set(key, {
          system: runningSystem,
          component: world_nameAt(host.world, ordinal),
          field: fieldNameAt(ordinal, field),
          index,
          rows,
          frame: host.getFrameCount(),
          runs: 1,
          run: colWriteRun
        })
      } else if (counted.run !== colWriteRun) {
        counted.runs += 1
        counted.run = colWriteRun
      } else {
        return
      }
      if (host.getPhase() !== undefined) undecidedCols.push({ pastCount: true, key, by: 1 })
    },
    nonNumber(ordinal, field, value, whole, inRun) {
      if (inRun) countNonNumber(ofRun, runningSystem, ordinal, field, value, whole, "write")
      else countNonNumber(nonNumbers, commandOrigin, ordinal, field, value, whole, "command")
    }
  }

  const worldDebugConfig = makeWorldDebugConfig(columnWatch)

  const bind = <S extends Schema.Any, Root>(boundHost: RuntimeDebugHost<S, Root>): RuntimeDebugController<S, Root> => {
    host = boundHost
    const {
      schema,
      world,
      providedServices,
      resourceDescriptors,
      resourceStore,
      hasResourceKey,
      machineDefinitions,
      machineEntries,
      scopeDefinitions,
      machines,
      events,
      relationFailures,
      droppedRelations,
      dirtyEventSlots,
      succeeded
    } = boundHost

    const componentsByName = new Map<string, ComponentRoundTripInfo>()
    for (const descriptor of Object.values(schema.components) as ReadonlyArray<Descriptor<"component", string, any>>) {
      const ctor = constructionOf(descriptor)
      componentsByName.set(descriptor.name, {
        validateFn: ctor?.codec["~standard"].validate,
        encode: ctor?.encode
      })
    }
    const resourcesByName = new Map(
      resourceDescriptors.map((descriptor) => [descriptor.name, descriptor] as const)
    )
    const relationsByName = new Map(
      (Object.values(schema.relations) as ReadonlyArray<Relation.Relation.Any>)
        .map((relation) => [relation.name, relation] as const)
    )
    const machinesByName = new Map<string, Machine.StateMachine.Any>()
    for (const machine of machineDefinitions) machinesByName.set(machine.name, machine)
    for (const provision of machineEntries) machinesByName.set(provision.machine.name, provision.machine)

    const roundTripRejected = (
      step: "Unencodable" | "Invalid",
      kind: "component" | "resource",
      name: string,
      error: DescriptorModule.SchemaIssues
    ): Result.Result<void, Debug.SaveRoundTripError> =>
      Result.failure(isAsync(error) ? { _tag: "AsyncSchema", kind, name } : { _tag: step, kind, name, error })

    let roundTripName: string | undefined
    let roundTripInfo: ComponentRoundTripInfo | undefined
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
          return roundTripRejected("Invalid", kind, name, asyncRoundTripIssues)
        }
        return outcome.issues === undefined ? succeeded : roundTripRejected("Invalid", kind, name, { _tag: "SchemaIssues", issues: outcome.issues })
      }
      const descriptor = resourcesByName.get(name)
      const schemaCtor = descriptor === undefined ? undefined : constructionOf(descriptor)
      if (schemaCtor === undefined) return Result.failure({ _tag: "NotSaved", kind, name })
      const saved = schemaCtor.encode === undefined ? Result.success(value) : schemaCtor.encode(value)
      if (!saved.ok) return roundTripRejected("Unencodable", kind, name, saved.error)
      const loaded = schemaCtor.decode(saved.value)
      return loaded.ok ? succeeded : roundTripRejected("Invalid", kind, name, loaded.error)
    }
    saveRoundTripFn = saveRoundTrip

    const keyedNames = <A extends { readonly key: symbol }>(entries: Iterable<readonly [string, A]>): Map<symbol, string> =>
      new Map([...entries].map(([name, value]) => [value.key, name] as const))
    const debugNames = {
      resources: new Map(resourceDescriptors.map((descriptor) => [descriptor.key, descriptor.name] as const)),
      events: keyedNames((Object.values(schema.events) as ReadonlyArray<Descriptor.Any>).map((descriptor) => [descriptor.name, descriptor] as const)),
      machines: keyedNames(machinesByName),
      relations: keyedNames(relationsByName)
    }

    const pendingOrigins: Array<string> = []
    const traceListeners = new Set<(event: Debug.TraceEvent) => void>()
    const hostListeners = new Set<(event: Debug.HostEvent<S, Root>) => void>()
    let tracing = false
    const schedulePath: Array<string> = []
    let commandEffects: Array<Debug.Effect> | undefined
    const scheduleNames = new Map<object, string>()
    const anonymousScheduleNames = new WeakMap<object, string>()
    let anonymousScheduleCount = 0
    const now = (): number => hostClock.now()
    const emit = (event: Debug.TraceEvent): void => {
      for (const listener of traceListeners) listener(event)
    }
    const emitHost = (event: Debug.HostEvent<S, Root>): void => {
      for (const listener of hostListeners) listener(event)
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
    const recordEffect = (effect: Debug.Effect): void => {
      if (commandEffects !== undefined) commandEffects.push(effect)
    }

    const relationMutations = new Map<string, Set<string>>()
    const commandUses = new Map<string, Set<string>>()
    const ranSystems = new Set<string>()
    const nextStateReplacements = new Map<string, Debug.NextStateReplacement>()
    const consumedAt = new Map<string, Map<object, Map<number, string>>>()
    const consumesOf = new WeakMap<object, ReadonlyArray<string>>()
    const requirementViolations = new Map<string, Debug.RequirementViolation>()
    const streamLosses = new Map<string, Debug.StreamLoss>()
    const staleTargets = new Map<string, Debug.StaleTarget>()
    const streamReaders = new Map<Streams.Cursor, { readonly system: string; readonly reader: ReaderState }>()
    const externallyWrittenEvents = new Set<string>()
    const hostEvents = new Set<string>()
    const hostReads = new Set<string>()
    const describeOnlySchedules = new Set<string>()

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

    const violateRequirement = (
      command: Debug.RequirementViolation["command"],
      entity: number,
      [component, missing]: readonly [string, string]
    ): void => {
      if (tracing) recordEffect({ kind: "requirementViolated", entity, command, component, missing })
      const key = `${commandOrigin}/${command}/${component}/${missing}`
      const seen = requirementViolations.get(key)
      requirementViolations.set(key, { system: commandOrigin, command, component, missing, entity, count: (seen?.count ?? 0) + 1 })
    }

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

    const reportStaleTarget = (command: Debug.StaleTarget["command"], entity: number): void => {
      if (tracing) recordEffect({ kind: "staleTarget", entity, command })
      const key = `${commandOrigin}/${command}`
      const seen = staleTargets.get(key)
      staleTargets.set(key, { system: commandOrigin, command, entity, count: (seen?.count ?? 0) + 1 })
    }

    const watchAppliedValues = (components: ReadonlyArray<Entity.StagedComponent>): void => {
      const ctrl = world.debugCtrl
      if (ctrl?.columnWatch === undefined) return
      for (let i = 0; i < components.length; i++) {
        const descriptor = components[i]![0]
        let replaced = false
        for (let later = i + 1; later < components.length; later++) {
          if (components[later]![0] === descriptor) {
            replaced = true
            break
          }
        }
        if (!replaced) ctrl.watchNumberWrite(world_ordinalOf(world, descriptor), components[i]![1], false)
      }
    }

    const forgetUnreadWrites = (): void => {
      undecidedWrites.length = 0
      unreadSchemaFailures.clear()
    }

    const isListed = (runs: WatchedSystem, run: number, frame: number, ended: number): boolean =>
      runs.completed >= run + 2 || (!runs.keepsLocal && frame < ended)

    const unreadSchemaFailuresNow = (): Array<Debug.UnreadSchemaFailure> => {
      const ended = boundHost.getInTick() || frameOpen ? boundHost.getFrameCount() - 1 : boundHost.getFrameCount()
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

    const colBeginRun = (outsidePhase: boolean): void => {
      if (outsidePhase) undecidedCols.length = 0
      colWriteRun += 1
      if (ofRun.size > 0) ofRun.clear()
    }

    const colCommitRun = (): void => {
      world.debugCtrl?.reportWritesPastCount()
      if (ofRun.size === 0) return
      for (const [key, made] of ofRun) {
        const counted = nonNumbers.get(key)
        if (counted === undefined) nonNumbers.set(key, made)
        else counted.count += made.count
        if (boundHost.getPhase() !== undefined) undecidedCols.push({ pastCount: false, key, by: made.count })
      }
      ofRun.clear()
    }

    const colDropUndecided = (): void => {
      for (const { pastCount: past, key, by } of undecidedCols) {
        if (past) {
          const counted = pastCount.get(key)
          if (counted !== undefined && (counted.runs -= by) <= 0) pastCount.delete(key)
        } else {
          const counted = nonNumbers.get(key)
          if (counted !== undefined && (counted.count -= by) <= 0) nonNumbers.delete(key)
        }
      }
      undecidedCols.length = 0
    }

    interface ReadStream {
      readonly kind: "event" | "transitionEvent" | "relationFailure" | "droppedRelation"
      readonly store: Streams.Streams<unknown>
      readonly key: symbol
      readonly name: string
    }

    const readStreamsOf = (system: SystemDefinition<any, any, any>): Array<ReadStream> => {
      const spec = system.spec
      const result: Array<ReadStream> = []
      if (events !== undefined) {
        for (const access of Object.values(spec.events as Record<string, { readonly mode: string; readonly descriptor: Descriptor.Any }>)) {
          if (access.mode === "read") result.push({ kind: "event", store: events, key: access.descriptor.key, name: access.descriptor.name })
        }
      }
      const te = machines?.transitionEvents
      if (te !== undefined) {
        for (const access of Object.values(spec.transitionEvents as Record<string, { readonly machine: Machine.StateMachine.Any }>)) {
          result.push({ kind: "transitionEvent", store: te, key: access.machine.key, name: access.machine.name })
        }
      }
      if (relationFailures !== undefined) {
        for (const access of Object.values(spec.relationFailures as Record<string, { readonly relation: Relation.Relation.Any }>)) {
          result.push({ kind: "relationFailure", store: relationFailures as Streams.Streams<unknown>, key: access.relation.key, name: access.relation.name })
        }
      }
      if (droppedRelations !== undefined) {
        for (const access of Object.values(spec.droppedRelations as Record<string, { readonly relation: Relation.Relation.Any }>)) {
          result.push({ kind: "droppedRelation", store: droppedRelations as Streams.Streams<unknown>, key: access.relation.key, name: access.relation.name })
        }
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
        if (world.lifecycle?.removedLagged(world_ordinalOf(world, access.descriptor), reader.since, reader.registeredAt) === true) {
          missed.push({ kind: "removed", stream: access.descriptor.name })
        }
      }
      if (Object.keys(system.spec.despawned).length > 0 && world.lifecycle?.despawnedLagged(reader.since, reader.registeredAt) === true) {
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
      const writes: Array<Debug.ComponentWrite> = []
      world_forEachJournaled(world, (entity, ordinal, before, after) => {
        writes.push({ entity, component: world.descriptors[ordinal]!.name, before, after })
      })
      const resourceWrites: Array<Debug.ResourceWrite> = []
      for (let i = 0; i < resourceStore.dirtyCount; i++) {
        const slot = resourceStore.dirty[i]!
        const descriptor = resourceDescriptors[slot]!
        resourceWrites.push({
          resource: debugNames.resources.get(descriptor.key) ?? descriptor.name,
          before: resourceStore.originalPresent[slot] === 0 ? undefined : Cells.readOriginalSlotValue(resourceStore, slot),
          after: Cells.readSlotValue(resourceStore, slot)
        })
      }
      const emitted: Array<Debug.EventEmit> = []
      const dirtyEventCount = boundHost.getDirtyEventCount()
      if (dirtyEventSlots !== undefined) {
        for (let i = 0; i < dirtyEventCount; i++) {
          const slot = dirtyEventSlots[i]!
          emitted.push({ event: debugNames.events.get(slot.key) ?? "?", values: slot.batch! })
        }
      }
      const nextStates: Array<Debug.NextStateWrite> = []
      const machineWrites: Array<Debug.MachineWrite> = []
      if (machines !== undefined) {
        for (const key of machines.machineOriginals.keys()) {
          nextStates.push({ machine: debugNames.machines.get(key) ?? "?", value: machines.pendingMachines.get(key)?.value as Machine.AnyValue | undefined })
        }
        const machineDirtyCount = machines.machineDirtyCount
        const machineDirty = machines.machineDirty
        const machineBySlot = machines.machineBySlot
        const committedMachineOriginals = machines.committedMachineOriginals
        const machineCurrent = machines.machineCurrent
        for (let i = 0; i < machineDirtyCount; i++) {
          const slot = machineDirty[i]!
          const machine = machineBySlot[slot]!
          machineWrites.push({
            machine: debugNames.machines.get(machine.key) ?? machine.name,
            before: committedMachineOriginals[slot] as Machine.AnyValue,
            after: machineCurrent[slot] as Machine.AnyValue
          })
        }
      }
      return {
        type: "system",
        frame: boundHost.getFrameCount(),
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
        frame: boundHost.getFrameCount(),
        tick: world.tick,
        schedule: currentSchedule(),
        system: system.name,
        condition: DebugInternal.renderCondition(condition),
        held,
        discarded
      })
    }

    const runSystem = (system: SystemDefinition<any, any, any>, schedule: object, index: number): Result.Result<void, SystemFailure> => {
      for (const condition of system.spec.when as ReadonlyArray<Machine.Condition>) {
        if (!boundHost.evaluateCondition(condition)) {
          const skipped = boundHost.slotOf(system, true)
          if (tracing) traceSkipped(system, condition, skipped.reader, false)
          boundHost.journalReader(skipped.reader)
          skipped.reader.streamLastRun = world.tick
          return succeeded
        }
      }
      for (const condition of system.spec.pauseWhile as ReadonlyArray<Machine.Condition>) {
        if (boundHost.evaluateCondition(condition)) {
          const paused = boundHost.slotOf(system, true)
          if (tracing) traceSkipped(system, condition, paused.reader, true)
          return succeeded
        }
      }
      const { context, commands, reader, queried } = boundHost.slotOf(system, true)
      queried.accessed = false
      ranSystems.add(system.name)
      runningSystem = system.name
      noteConsumed(system, schedule, index)
      const currentPhase = boundHost.getPhase()
      const outsidePhase = currentPhase === undefined || undecidedWritesPhase !== currentPhase
      if (outsidePhase) {
        undecidedWrites.length = 0
        undecidedWritesPhase = currentPhase
      }
      colBeginRun(outsidePhase)
      undecidedWritesOfRun = undecidedWrites.length
      runningRuns = watchedSystems.size === 0 ? undefined : watchedSystems.get(system.name)
      runningKeepsLocal = system.spec.local !== undefined
      boundHost.journalReader(reader)
      reader.since = reader.lastRun
      reader.streamSince = reader.streamLastRun
      const thisRun = world_advanceTick(world)
      const started = tracing ? now() : 0
      boundHost.beginSystemTransaction()
      world.debugCtrl?.watchTransaction()
      let outcome: Result.Result<unknown, unknown>
      world_beginRun(world)
      try {
        outcome = system.run(context) ?? succeeded
        if ((world.exhausted !== undefined)) outcome = Result.failure({ _tag: "EntityIdExhausted" })
      } catch (defect) {
        if (!(world.exhausted !== undefined && world.exhausted === defect)) {
          world_endRun(world)
          if (tracing) emit(traceSystem(system, reader, thisRun, started, "defect", defect, commands?.buffer.tags() ?? []))
          boundHost.rollbackSystemTransaction()
          commands?.discard()
          dropUndecidedWrites(undecidedWritesOfRun)
          throw defect
        }
        outcome = Result.failure({ _tag: "EntityIdExhausted" })
      }
      world_endRun(world)
      if (!outcome.ok) {
        if (tracing) emit(traceSystem(system, reader, thisRun, started, "failed", outcome.error, commands?.buffer.tags() ?? []))
        boundHost.rollbackSystemTransaction()
        commands?.discard()
        dropUndecidedWrites(undecidedWritesOfRun)
        return Result.failure({ kind: "SystemFailure", system: system.name, error: outcome.error })
      }
      const traced = tracing ? traceSystem(system, reader, thisRun, started, "ok", undefined, commands?.buffer.tags() ?? []) : undefined
      colCommitRun()
      boundHost.commitSystemTransaction()
      if (runningRuns !== undefined) runningRuns.completed += 1
      reader.lastRun = thisRun
      reader.streamLastRun = thisRun
      reader.reverts = undefined
      if (commands !== undefined) {
        const pending = boundHost.getPendingCommands()
        const drained = pending !== undefined ? commands.buffer.drainInto(pending) : 0
        commands.resetSpawns()
        if (drained > 0) {
          for (let i = 0; i < drained; i++) pendingOrigins.push(system.name)
        }
      }
      if (traced !== undefined) emit(traced)
      return succeeded
    }

    const runSteps = (schedule: { readonly steps: ReadonlyArray<Schedule.ScheduleStep> }): Result.Result<void, SystemFailure> => {
      const steps = schedule.steps
      for (let index = 0; index < steps.length; index++) {
        const step = steps[index]!
        if (Schedule.isSystemStep(step)) {
          const result = runSystem(step as SystemDefinition<any, any, any>, schedule, index)
          if (!result.ok) return result
          continue
        }
        switch (step.kind) {
          case "applyDeferred":
            boundHost.applyDeferred()
            break
          case "applyStateTransitions": {
            const result = boundHost.applyStateTransitions(step.bundle as never)
            if (!result.ok) return result
            break
          }
        }
      }
      return succeeded
    }

    const applyDeferredDebug = (
      batch: CommandBuffer<S>,
      count: number,
      marker: Debug.DeferredEvent["marker"]
    ): void => {
      const commandWorld = boundHost.getCommandWorld()!
      const kinds = batch.kinds
      const ids = batch.ids
      const argA = batch.argA
      const argB = batch.argB
      const origins = pendingOrigins.splice(0, pendingOrigins.length)
      if (!tracing) {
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
        emit({ type: "deferred", frame: boundHost.getFrameCount(), tick: world.tick, schedule: currentSchedule(), marker, commands: applied })
      }
    }

    const traceSchedule = (name: string, run: () => Result.Result<void, SystemFailure>): Result.Result<void, SystemFailure> => {
      schedulePath.push(name)
      const scheduleLabel = currentSchedule()
      emit({ type: "schedule.start", frame: boundHost.getFrameCount(), schedule: scheduleLabel })
      const started = now()
      let result: Result.Result<void, SystemFailure>
      try {
        result = run()
      } finally {
        schedulePath.pop()
      }
      emit({ type: "schedule.end", frame: boundHost.getFrameCount(), schedule: scheduleLabel, ok: result.ok, ms: HostClockModule.elapsed(started, now()) })
      return result
    }

    const traceTransition = (
      machineKey: symbol,
      snapshot: Machine.TransitionSnapshot,
      outcome: Debug.TransitionEvent["outcome"]
    ): void => {
      emit({
        type: "transition",
        frame: boundHost.getFrameCount(),
        tick: world.tick,
        schedule: currentSchedule(),
        machine: debugNames.machines.get(machineKey) ?? "?",
        from: snapshot.from,
        to: snapshot.to,
        outcome
      })
    }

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
      if (result.ok) return result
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
          frame: boundHost.getFrameCount(),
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

    const observedTick = (
      schedules: ReadonlyArray<ExecutableScheduleDefinition<S, any, any, any, any>>,
      run: () => Result.Result<void, SystemFailure>
    ): Result.Result<void, SystemFailure> => {
      if (hostListeners.size === 0) return run()
      emitHost({ type: "tick.start", schedules, frame: boundHost.getFrameCount(), tick: world.tick })
      let result: Result.Result<void, SystemFailure>
      try {
        result = run()
      } catch (defect) {
        boundHost.setInTick(false)
        emitHost({ type: "tick.end", schedules, frame: boundHost.getFrameCount(), outcome: "defect", error: defect })
        throw defect
      }
      boundHost.setInTick(false)
      emitHost(result.ok
        ? { type: "tick.end", schedules, frame: boundHost.getFrameCount(), outcome: "ok" }
        : { type: "tick.end", schedules, frame: boundHost.getFrameCount(), outcome: "failed", error: result.error })
      return result
    }

    const worldHooks: WorldHooks = {
      spawned: (entity, components) => recordEffect({ kind: "spawn", entity, components }),
      despawned: (entity) => recordEffect({ kind: "despawn", entity }),
      inserted: (entity, ordinal, value) =>
        recordEffect({ kind: "insert", entity, component: world.descriptors[ordinal]!.name, value }),
      overwritten: (entity, ordinal, before, after) =>
        recordEffect({ kind: "overwrite", entity, component: world.descriptors[ordinal]!.name, before, after }),
      removed: (entity, ordinal) => recordEffect({ kind: "remove", entity, component: world.descriptors[ordinal]!.name }),
      related: (entity, relation, target) => recordEffect({ kind: "relate", entity, relation: relation.name, target }),
      unrelated: (entity, relation) => recordEffect({ kind: "unrelate", entity, relation: relation.name })
    }

    const dump = (filter?: Debug.DumpFilter<S>): Debug.WorldDump => {
      const required = (filter?.with ?? []).map((descriptor) => world_ordinalOf(world, descriptor))
      const only = filter?.entities === undefined ? undefined : new Set(filter.entities)
      const limit = filter?.limit ?? Number.POSITIVE_INFINITY
      const entities: Array<Debug.EntityDump> = []
      forEachLiveChunkRow(world, (chunk, row, id) => {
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
          components[world.descriptors[ord]!.name] = world_readChunkValue(world, chunk, row, ord)
        }
        const relations: Record<string, number> = {}
        const rels = world.relations
        if (rels !== undefined) {
          for (const relation of rels.definitions) {
            const target = rels.target(relation, id)
            if (target !== undefined) relations[relation.name] = target
          }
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
      if (machines !== undefined) {
        for (const [name, machine] of machinesByName) {
          const current = machines.get(machine.key)
          if (current === undefined) continue
          const pending = machines.pendingMachines.get(machine.key)
          const previous = machines.previousMachines.get(machine.key)
          dumpedMachines[name] = {
            current: current as Machine.AnyValue,
            ...(pending === undefined ? {} : { pending: pending.value as Machine.AnyValue }),
            ...(previous === undefined ? {} : { previous: previous as Machine.AnyValue })
          }
        }
      }
      const pendingCommands = boundHost.getPendingCommands()
      const pendingLen = pendingCommands?.length ?? 0
      const pendingList = new Array<{ readonly tag: string; readonly system: string }>(pendingLen)
      if (pendingCommands !== undefined) {
        for (let i = 0; i < pendingLen; i++) {
          pendingList[i] = { tag: commandTag(pendingCommands.kinds[i]!), system: pendingOrigins[i] ?? "(unknown)" }
        }
      }
      return {
        version: 1,
        frame: boundHost.getFrameCount(),
        tick: world.tick,
        entityCount: world.liveEntityCount,
        entities,
        resources: dumpedResources,
        machines: dumpedMachines,
        pendingCommands: pendingList
      }
    }

    const streams = (): ReadonlyArray<Debug.StreamStatus> => {
      const result: Array<Debug.StreamStatus> = []
      const windowBoundary = world.retainedAfter
      const inspectStore = (
        kind: Debug.StreamStatus["kind"],
        store: Streams.Streams<unknown>,
        names: ReadonlyMap<symbol, string>
      ): void => {
        for (const entry of Streams.inspectStreams(store)) {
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
      if (events !== undefined) inspectStore("event", events, debugNames.events)
      if (machines?.transitionEvents !== undefined) inspectStore("transitionEvent", machines.transitionEvents, debugNames.machines)
      if (relationFailures !== undefined) inspectStore("relationFailure", relationFailures as Streams.Streams<unknown>, debugNames.relations)
      if (droppedRelations !== undefined) inspectStore("droppedRelation", droppedRelations as Streams.Streams<unknown>, debugNames.relations)
      return result
    }

    const beginFrame = (
      schedule: ExecutableScheduleDefinition<S, any, any, any, any>
    ): Result.Result<Debug.FrameCursor<SystemFailure>, MissingRuntimeRequirements | TickOrderViolation> => {
      if (frameOpen) throw boundHost.openFrameDefect("debug.beginFrame")
      if (boundHost.getInTick() || boundHost.getTicking()) throw new Error("debug.beginFrame was called while a schedule is running: begin a frame between ticks")
      reportUnread("next-tick")
      const missing = schedule.requirements
        .filter((requirement) => !boundHost.hasRequirement(requirement))
        .map(({ kind, name }) => ({ kind, name }))
      if (missing.length > 0) {
        return watchResult(Result.failure({ kind: "MissingRuntimeRequirements" as const, requirements: missing }), [schedule])
      }
      const issues = OrderInternal.tickOrderIssues(schedule.steps)
      if (issues.length > 0) {
        return watchResult(Result.failure({ kind: "TickOrderViolation" as const, issues }), [schedule])
      }
      const steps = schedule.steps
      boundHost.setInTick(true)
      try {
        boundHost.advanceFrame()
      } finally {
        boundHost.setInTick(false)
      }
      const frame = boundHost.getFrameCount()
      const hosted = hostListeners.size > 0
      if (hosted) emitHost({ type: "tick.start", schedules: [schedule], frame, tick: world.tick })
      if (machines !== undefined) machines.changedMachines = new Set()
      const label = scheduleName(schedule)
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
          boundHost.applyDeferred()
          return succeeded
        }
        return boundHost.applyStateTransitions(step.bundle as never)
      }
      const cursor: Debug.FrameCursor<SystemFailure> = {
        frame,
        remaining: () => ended ? [] : steps.slice(index).map(DebugInternal.describeStep),
        next: () => {
          if (ended) throw new Error("FrameCursor.next was called after the frame ended: begin another frame")
          if (boundHost.getInTick()) throw new Error("FrameCursor.next was called while a step is running: step the frame from the host, between steps")
          const at = index
          const step = steps[at]!
          index += 1
          boundHost.setInTick(true)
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
            boundHost.setInTick(false)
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

    const handle: Debug.Handle<S, Root> = {
      beginFrame: beginFrame as Debug.Handle<S, Root>["beginFrame"],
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
        schema,
        machines: [...new Set(machinesByName.values())],
        currentMachine: (machine) => machines?.get(machine.key) as Machine.AnyValue | undefined,
        providesMachine: (machine) => machines?.providedMachineKeys.has(machine.key) === true,
        scopes: scopeDefinitions,
        providedServices: Object.keys(providedServices),
        serviceLints: Object.entries(providedServices).flatMap(([name, value]) => {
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
        writesPastCount: [...pastCount.values()].map(({ run: _run, ...counted }) => counted),
        nonNumberWrites: [...nonNumbers.values()].map((counted) => ({ ...counted })),
        streamLosses: [...streamLosses.values()],
        hasResource: (descriptor) => hasResourceKey(descriptor.key),
        schedules: [...scheduleNames].map(([schedule, name]) => [name, schedule as ExecutableScheduleDefinition<S>] as const),
        describeOnlySchedules,
        declaredSaveSchema: boundHost.saves?.schema,
        declaredSaveVersion: boundHost.saves?.latest
      }),
      dump,
      observe(listener) {
        traceListeners.add(listener)
        tracing = true
        world.hooks = worldHooks
        world.hookDepth = 0
        return () => {
          traceListeners.delete(listener)
          if (traceListeners.size === 0) {
            tracing = false
            world.hooks = undefined
            world.hookDepth = 0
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
        for (const descriptor of Object.values(schema.components) as ReadonlyArray<Descriptor<"component", string, unknown>>) {
          components[descriptor.name] = world.memberCounts[world_ordinalOf(world, descriptor)]!
        }
        return { entities: world.liveEntityCount, components }
      },
      frame: () => boundHost.getFrameCount()
    }

    return {
      handle,
      freeze: deepFreeze,
      isTracing: () => tracing,
      hasHostListeners: () => hostListeners.size > 0,
      isFrameOpen: () => frameOpen,
      recordEffect,
      noteCommand,
      noteRelationMutation,
      violateRequirement,
      reportStaleTarget,
      watchAppliedValues,
      watchStreamLoss,
      registerStreamReader: (system, reader) => { streamReaders.set(reader, { system: system.name, reader }) },
      unregisterStreamReader: (reader) => { streamReaders.delete(reader) },
      onNextStateQueued: (stateMachine, previous, value) => {
        deepFreeze(value)
        if (previous?.by !== undefined && previous.by !== runningSystem && !sameValue(previous.value, value) && (machines === undefined || machines.activeTransitions.size === 0)) {
          const key = `${stateMachine.name}/${previous.by}/${runningSystem}/${JSON.stringify(previous.value)}/${JSON.stringify(value)}`
          const seen = nextStateReplacements.get(key)
          nextStateReplacements.set(key, {
            machine: stateMachine.name,
            replaced: { system: previous.by, value: previous.value as Machine.AnyValue },
            by: { system: runningSystem, value: value as Machine.AnyValue },
            count: (seen?.count ?? 0) + 1
          })
        }
        return runningSystem
      },
      onPhaseBegin: () => pendingOrigins.length,
      onPhaseRollback: (openedPhase, savedOrigins) => {
        if (undecidedWritesPhase === openedPhase) {
          dropUndecidedWrites(0)
          colDropUndecided()
        }
        pendingOrigins.length = savedOrigins
      },
      runSteps,
      applyDeferredDebug,
      traceSchedule,
      traceTransitionSchedule: (schedule, run) =>
        tracing ? traceSchedule(DebugInternal.transitionScheduleName(schedule), run) : run(),
      traceNamedSchedule: (schedule, run) =>
        tracing ? traceSchedule(scheduleName(schedule), run) : run(),
      traceTransition,
      despawnScopeWithTrace: (origin, scope, applied) => {
        const effects: Array<Debug.Effect> = []
        commandEffects = tracing ? effects : undefined
        commandOrigin = origin
        try {
          noteCommand("despawnsScope", scope.name)
          world.scopes?.destroy(scope.key)
        } finally {
          commandEffects = undefined
        }
        if (tracing) applied.push({ tag: `despawnScope ${scope.name}`, system: origin, effects })
      },
      emitDeferredScopeCommands: (applied) => {
        if (applied.length > 0) {
          emit({ type: "deferred", frame: boundHost.getFrameCount(), tick: world.tick, schedule: currentSchedule(), marker: "applyStateTransitions", commands: applied })
        }
      },
      onSend: (eventName, publishedTick, value) => {
        externallyWrittenEvents.add(eventName)
        if (hostListeners.size > 0) emitHost({ type: "send", event: eventName, value })
        if (tracing) emit({ type: "runtime.sent", frame: boundHost.getFrameCount(), tick: publishedTick, event: eventName, value })
      },
      onFrame: () => {
        if (tracing) emit({ type: "frame", frame: boundHost.getFrameCount(), tick: world.tick })
      },
      reportUnread,
      watchResult,
      observedTick,
      onRestore: (ok) => {
        if (ok) forgetUnreadWrites()
        if (tracing) emit({ type: "restore", frame: boundHost.getFrameCount(), tick: world.tick, ok })
      },
      onRewind: (fromTick, toTick, ok) => {
        if (ok) forgetUnreadWrites()
        if (tracing || hostListeners.size > 0) {
          const event: Debug.RewindEvent = { type: "rewind", frame: boundHost.getFrameCount(), tick: fromTick, toTick, ok }
          if (tracing) emit(event)
          emitHost(event)
        }
      },
      clearPendingOrigins: () => { pendingOrigins.length = 0 },
      snapshotPendingOrigins: () => pendingOrigins.length === 0 ? undefined : pendingOrigins.slice(),
      restorePendingOrigins: (saved) => {
        if (pendingOrigins.length > 0 || saved !== undefined) {
          pendingOrigins.length = 0
          if (saved !== undefined) {
            for (let i = 0; i < saved.length; i++) pendingOrigins.push(saved[i]!)
          }
        }
      }
    }
  }

  return {
    worldDebugConfig,
    watchWrite,
    freeze: deepFreeze,
    bind
  }
}

export const makeDebugCapability = (option: Debug.Option): Debug.Enabled => {
  const cap: DebugCapability = {
    [attachDebugSymbol]: () => createDebugSession(option.hostClock),
    hostClock: option.hostClock
  }
  return cap as unknown as Debug.Enabled
}
