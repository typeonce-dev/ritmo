/**
 * Opt-in state machine storage, transition application, and sub-state
 * lifecycle engine.
 *
 * Self-attached onto `Game` and `Runtime` when `Machine.make` is imported.
 * Games without state machines never bundle this module or `internal/states.ts`
 * (for machines). `transitionEvents` streams are separately self-attached by
 * `Machine.readTransitionEvent`.
 */
import * as Result from "../Result.ts"
import type * as Debug from "../Debug.ts"
import type * as Machine from "./modules/Machine.ts"
import type { ReadonlyValue } from "./modules/Query.ts"
import * as Schedule from "./modules/Schedule.ts"
import type {
  MachineReadView,
  MachineUpdateView,
  NextMachineWriteView,
  SystemFailure,
  TransitionEventReadView,
  TransitionReadView
} from "./modules/System.ts"
import { sameValue } from "./equal.ts"
import { emptyStates } from "./states.ts"
import type * as Streams from "./streams.ts"
import type { PendingMachine, ReaderState } from "./runtimeSymbol.ts"
import type { Phase, PhaseAttachFn, PhaseRuntimeHost } from "./worldPhase.ts"
import { phaseAttachSymbol, transitionEventAttachSymbol } from "./featureSymbols.ts"
import { advanceTick } from "./world.ts"
import type { WorldState } from "./world.ts"

export type TransitionEventAttachFn = (capacity: number) => Streams.Streams<Machine.TransitionSnapshot>

export type MachineAttachFn = (options: MachineRuntimeOptions) => RuntimeMachinesController

export interface MachineRuntimeDebug {
  readonly isTracing: () => boolean
  readonly freeze: (value: unknown) => void
  readonly onNextStateQueued: (stateMachine: Machine.StateMachine.Any, previous: PendingMachine | undefined, value: unknown) => string | undefined
  readonly traceTransition: (machineKey: symbol, snapshot: Machine.TransitionSnapshot, outcome: "applied" | "stale" | "unchanged" | "failed" | "enterFailed") => void
  readonly traceTransitionSchedule: (schedule: Machine.StateMachine.AnyTransitionSchedule<any, any>, run: () => Result.Result<void, SystemFailure>) => Result.Result<void, SystemFailure>
}

export interface MachineRuntimeOptions {
  readonly world: WorldState
  readonly machineDefinitions: ReadonlyArray<Machine.StateMachine.Any>
  readonly machineEntries: ReadonlyArray<{ readonly machine: Machine.StateMachine.Any; readonly initial: unknown }>
  readonly streamCapacity: number
  readonly transitionEventAttach: TransitionEventAttachFn | undefined
  readonly phaseAttach: PhaseAttachFn | undefined
  readonly initialFreeze: ((value: unknown) => void) | undefined
  readonly getDebug: () => MachineRuntimeDebug | undefined
  readonly getTxId: () => number
  readonly getPhase: () => Phase | undefined
  readonly phaseHost: PhaseRuntimeHost
  readonly applyDeferred: (marker?: Debug.DeferredEvent["marker"]) => void
  readonly runSteps: (schedule: { readonly steps: ReadonlyArray<Schedule.ScheduleStep> }) => Result.Result<void, SystemFailure>
  readonly despawnTriggeredScopes: (machineKey: symbol, snapshot: Machine.TransitionSnapshot) => void
  readonly succeeded: Result.Success<void>
}

export interface RuntimeMachinesController {
  readonly machineSlotByKey: Map<symbol, number>
  readonly machineBySlot: Array<Machine.StateMachine.Any>
  machineCurrent: Array<unknown>
  machineSavedIn: Int32Array
  committedMachineOriginals: Array<unknown>
  machineDirty: Int32Array
  machineDirtyCount: number
  readonly pendingMachines: Map<symbol, PendingMachine>
  readonly discardedPending: WeakSet<object>
  readonly previousMachines: Map<symbol, unknown>
  readonly activeTransitions: Map<symbol, Machine.TransitionSnapshot>
  readonly machineOriginals: Map<symbol, { value: unknown; skipIfSame: boolean } | typeof absentMachineValue>
  readonly subStateEntry: Map<symbol, unknown>
  readonly opts: MachineRuntimeOptions
  changedMachines: Set<symbol>
  readonly initialMachines: Map<symbol, unknown>
  readonly providedMachineKeys: Set<symbol>
  transitionEvents: Streams.Streams<Machine.TransitionSnapshot> | undefined
  ensureSlot(machine: Machine.StateMachine.Any): number
  get(key: symbol): unknown
  has(key: symbol): boolean
  set(key: symbol, value: unknown): void
  del(key: symbol): void
  sharedValue(machine: Machine.StateMachine.Any, value: unknown): unknown
  commitTx(phase: Phase | undefined): void
  rollbackTx(): void
  makeReadView<M extends Machine.StateMachine.Any>(stateMachine: M): MachineReadView<M>
  makeUpdateView<M extends Machine.StateMachine.Any>(stateMachine: M): MachineUpdateView<M>
  makeNextWriteView<M extends Machine.StateMachine.Any>(stateMachine: M): NextMachineWriteView<M>
  makeTransitionReadView<M extends Machine.StateMachine.Any>(stateMachine: M): TransitionReadView<M>
  makeTransitionEventReadView<M extends Machine.StateMachine.Any>(
    stateMachine: M,
    reader: ReaderState,
    attach?: TransitionEventAttachFn
  ): TransitionEventReadView<M>
  applyStateTransitions(
    bundle?: Schedule.TransitionBundleDefinition<any, ReadonlyArray<Machine.StateMachine.AnyTransitionSchedule<any, any>>, any, any, any, any>
  ): Result.Result<void, SystemFailure>
}

const stateOf = (value: unknown): string | undefined =>
  value !== undefined && typeof value === "object" && value !== null && "_tag" in value
    ? String((value as { readonly _tag: unknown })._tag)
    : undefined

export const absentMachineValue = /*#__PURE__*/ Symbol.for("ritmo/absent-value")

const subStateInactive = (stateMachine: Machine.StateMachine.Any): Result.Result<never, Machine.SubStateInactiveError> =>
  Result.failure({
    _tag: "SubStateInactive",
    machine: stateMachine.name,
    parent: stateMachine.within!.machine.name,
    requires: stateMachine.within!.state
  })

export const attachRuntimeMachines: MachineAttachFn = (opts) => {
  const { world, streamCapacity, succeeded } = opts
  const machineSlotByKey = new Map<symbol, number>()
  const machineBySlot: Array<Machine.StateMachine.Any> = []
  const pendingMachines = new Map<symbol, PendingMachine>()
  const discardedPending = new WeakSet()
  const previousMachines = new Map<symbol, unknown>()
  const emptyMachineStates = new Map<symbol, ReadonlyMap<string, { readonly _tag: string }>>()
  const activeTransitions = new Map<symbol, Machine.TransitionSnapshot>()
  const machineOriginals = new Map<symbol, { value: unknown; skipIfSame: boolean } | typeof absentMachineValue>()
  const subStates = new Map<symbol, Array<Machine.StateMachine.Any>>()
  const subStateEntry = new Map<symbol, unknown>()
  const initialMachines = new Map<symbol, unknown>()
  const providedMachineKeys = new Set<symbol>()

  let teAttach = opts.transitionEventAttach
  if (teAttach === undefined) {
    for (const machine of opts.machineDefinitions) {
      const fn = (machine as unknown as Record<symbol, TransitionEventAttachFn | undefined>)[transitionEventAttachSymbol]
      if (fn !== undefined) {
        teAttach = fn
        break
      }
    }
  }
  let transitionEvents: Streams.Streams<Machine.TransitionSnapshot> | undefined = teAttach?.(streamCapacity)
  let transitionHistory: Array<{ readonly key: symbol; readonly tick: number; readonly snapshot: Machine.TransitionSnapshot }> | undefined
  if (opts.phaseAttach !== undefined) opts.phaseAttach(world)

  const registerSlot = (machine: Machine.StateMachine.Any): number => {
    let slot = machineSlotByKey.get(machine.key)
    if (slot === undefined) {
      slot = machineBySlot.length
      machineSlotByKey.set(machine.key, slot)
      machineBySlot.push(machine)
    }
    return slot
  }
  for (const machine of opts.machineDefinitions) registerSlot(machine)
  for (const provision of opts.machineEntries) registerSlot(provision.machine)

  const machineCurrent = new Array<unknown>(machineBySlot.length)
  let machineSavedIn = new Int32Array(machineBySlot.length)
  const committedMachineOriginals = new Array<unknown>(machineBySlot.length)
  let machineDirty = new Int32Array(machineBySlot.length)
  const machineDefinitionOrder = new Map(
    opts.machineDefinitions.map((machine, index) => [machine.key, index] as const)
  )

  const get = (key: symbol): unknown => {
    const slot = machineSlotByKey.get(key)
    return slot === undefined ? undefined : machineCurrent[slot]
  }
  const has = (key: symbol): boolean => {
    const slot = machineSlotByKey.get(key)
    return slot !== undefined && machineCurrent[slot] !== undefined
  }
  const set = (key: symbol, value: unknown): void => {
    const slot = machineSlotByKey.get(key)
    if (slot !== undefined) machineCurrent[slot] = value
  }
  const del = (key: symbol): void => {
    const slot = machineSlotByKey.get(key)
    if (slot !== undefined) machineCurrent[slot] = undefined
  }
  const sharedValue = (machine: Machine.StateMachine.Any, value: unknown): unknown => {
    let empty = emptyMachineStates.get(machine.key)
    if (empty === undefined) {
      empty = emptyStates(machine.states)
      emptyMachineStates.set(machine.key, empty)
    }
    return empty.get(stateOf(value)!) ?? value
  }

  for (const provision of opts.machineEntries) {
    const initial = sharedValue(provision.machine, provision.initial)
    if (opts.initialFreeze !== undefined) opts.initialFreeze(initial)
    set(provision.machine.key, initial)
    providedMachineKeys.add(provision.machine.key)
  }
  for (const machine of opts.machineDefinitions) {
    if (machine.within === undefined) continue
    const siblings = subStates.get(machine.within.machine.key)
    if (siblings === undefined) subStates.set(machine.within.machine.key, [machine])
    else siblings.push(machine)
    if (has(machine.key)) subStateEntry.set(machine.key, get(machine.key))
  }
  for (const machine of opts.machineDefinitions) {
    if (machine.within !== undefined && stateOf(get(machine.within.machine.key)) !== machine.within.state) {
      del(machine.key)
    }
  }
  for (let slot = 0; slot < machineBySlot.length; slot++) {
    const value = machineCurrent[slot]
    if (value !== undefined) initialMachines.set(machineBySlot[slot]!.key, value)
  }

  const ensureSlot = (machine: Machine.StateMachine.Any): number => {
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

  const journalPending = (key: symbol): void => {
    if (!machineOriginals.has(key)) {
      machineOriginals.set(key, pendingMachines.get(key) ?? absentMachineValue)
    }
  }

  const queueMachine = <M extends Machine.StateMachine.Any>(
    stateMachine: M,
    value: unknown,
    skipIfSame: boolean,
    from?: string
  ): Machine.SetResult<M> => {
    const within = stateMachine.within
    if (within !== undefined && !has(stateMachine.key)) {
      return subStateInactive(stateMachine) as Machine.SetResult<M>
    }
    journalPending(stateMachine.key)
    value = sharedValue(stateMachine, value)
    const previous = pendingMachines.get(stateMachine.key)
    const first = previous === undefined ? undefined : previous.first ?? previous
    const dbg = opts.getDebug()
    if (dbg !== undefined) {
      const by = dbg.onNextStateQueued(stateMachine, previous, value)
      pendingMachines.set(stateMachine.key, { value, skipIfSame, ...(by === undefined ? {} : { by }), ...(from === undefined ? {} : { from }), ...(first === undefined ? {} : { first }) })
    } else {
      pendingMachines.set(stateMachine.key, { value, skipIfSame, ...(from === undefined ? {} : { from }), ...(first === undefined ? {} : { first }) })
    }
    return (within === undefined ? undefined : succeeded) as Machine.SetResult<M>
  }

  const runTransitionSchedule = (
    schedule: Machine.StateMachine.AnyTransitionSchedule<any, any>,
    snapshot: Machine.TransitionSnapshot
  ): Result.Result<void, SystemFailure> => {
    if (schedule.steps.some((step) => !Schedule.isSystemStep(step) && step.kind === "applyStateTransitions")) {
      throw new Error("Transition schedules cannot contain applyStateTransitions() steps")
    }
    activeTransitions.set(schedule.transition.machine.key, snapshot)
    try {
      const dbg = opts.getDebug()
      return dbg !== undefined
        ? dbg.traceTransitionSchedule(schedule, () => opts.runSteps(schedule))
        : opts.runSteps(schedule)
    } finally {
      activeTransitions.delete(schedule.transition.machine.key)
    }
  }

  const commitMachine = (machineKey: symbol, from: unknown, to: unknown): void => {
    const snapshot = { from: stateOf(from), to: stateOf(to) } as unknown as Machine.TransitionSnapshot
    if (from !== undefined) previousMachines.set(machineKey, from)
    if (to === undefined) {
      del(machineKey)
      const discarded = pendingMachines.get(machineKey)
      if (discarded !== undefined) discardedPending.add(discarded)
      pendingMachines.delete(machineKey)
    } else {
      set(machineKey, to)
    }
    controller.changedMachines.add(machineKey)
    const tick = advanceTick(world)
    if (transitionEvents !== undefined) {
      transitionEvents.append(machineKey, tick, [snapshot])
    } else {
      if (transitionHistory === undefined) transitionHistory = []
      if (transitionHistory.length >= streamCapacity) transitionHistory.shift()
      transitionHistory.push({ key: machineKey, tick, snapshot })
    }
    const dbg = opts.getDebug()
    if (dbg !== undefined && dbg.isTracing()) dbg.traceTransition(machineKey, snapshot, "applied")
    opts.despawnTriggeredScopes(machineKey, snapshot)
  }

  const runPhase = (
    machineKey: symbol,
    phase: "enter" | "exit",
    state: string | undefined,
    snapshot: Machine.TransitionSnapshot,
    schedules: ReadonlyArray<Machine.StateMachine.AnyTransitionSchedule<any, any>>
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

  const activeSubStatesIn = (parentKey: symbol, state: string): Array<Machine.StateMachine.Any> => {
    const result: Array<Machine.StateMachine.Any> = []
    for (const sub of subStates.get(parentKey) ?? []) {
      const value = get(sub.key)
      if (sub.within!.state !== state || value === undefined) continue
      result.push(...activeSubStatesIn(sub.key, stateOf(value)!), sub)
    }
    return result
  }

  const commitSubStates = (parentKey: symbol, state: string): Array<readonly [symbol, unknown]> => {
    const entered: Array<readonly [symbol, unknown]> = []
    for (const sub of subStates.get(parentKey) ?? []) {
      if (sub.within!.state !== state || has(sub.key) || !subStateEntry.has(sub.key)) continue
      const value = subStateEntry.get(sub.key)
      commitMachine(sub.key, undefined, value)
      entered.push([sub.key, value], ...commitSubStates(sub.key, stateOf(value)!))
    }
    return entered
  }

  const runEnters = (
    machineKey: symbol,
    state: string | undefined,
    snapshot: Machine.TransitionSnapshot,
    schedules: ReadonlyArray<Machine.StateMachine.AnyTransitionSchedule<any, any>>
  ): Result.Result<void, SystemFailure> => {
    let first: Result.Result<void, SystemFailure> = succeeded
    for (const schedule of schedules) {
      const transition = schedule.transition
      if (transition.phase === "enter" && transition.machine.key === machineKey && transition.state === state) {
        const result = runTransitionSchedule(schedule, snapshot)
        if (!result.ok && first.ok) {
          first = result
          const dbg = opts.getDebug()
          if (dbg !== undefined && dbg.isTracing()) dbg.traceTransition(machineKey, snapshot, "enterFailed")
        }
      }
    }
    return first
  }

  let unchangedRequests = true
  const checkRequest = (request: PendingMachine, key: symbol): void => {
    if (!request.skipIfSame || request.from !== undefined || discardedPending.has(request)
      || !Object.is(get(key), request.value)) unchangedRequests = false
  }

  const controller: RuntimeMachinesController = {
    machineSlotByKey,
    machineBySlot,
    machineCurrent,
    get machineSavedIn() { return machineSavedIn },
    set machineSavedIn(v) { machineSavedIn = v },
    committedMachineOriginals,
    get machineDirty() { return machineDirty },
    set machineDirty(v) { machineDirty = v },
    machineDirtyCount: 0,
    pendingMachines,
    discardedPending,
    previousMachines,
    activeTransitions,
    machineOriginals,
    subStateEntry,
    opts,
    changedMachines: new Set<symbol>(),
    initialMachines,
    providedMachineKeys,
    get transitionEvents() { return transitionEvents },
    set transitionEvents(v) { transitionEvents = v },
    ensureSlot,
    get,
    has,
    set,
    del,
    sharedValue,
    commitTx(phase) {
      const count = controller.machineDirtyCount
      if (count > 0) {
        if (phase !== undefined) {
          const pMac = phase.committedMachines
          for (let i = 0; i < count; i++) {
            const slot = machineDirty[i]!
            if (!pMac.has(slot)) pMac.set(slot, committedMachineOriginals[slot])
          }
        }
        controller.machineDirtyCount = 0
      }
      if (machineOriginals.size > 0) {
        if (phase !== undefined) {
          for (const [key, before] of machineOriginals) {
            if (!phase.machines.has(key)) phase.machines.set(key, before)
          }
        }
        machineOriginals.clear()
      }
    },
    rollbackTx() {
      const count = controller.machineDirtyCount
      if (count > 0) {
        for (let i = 0; i < count; i++) {
          const slot = machineDirty[i]!
          machineSavedIn[slot] = 0
          machineCurrent[slot] = committedMachineOriginals[slot]
        }
        controller.machineDirtyCount = 0
      }
      if (machineOriginals.size > 0) {
        for (const [key, value] of machineOriginals) {
          if (value === absentMachineValue) pendingMachines.delete(key)
          else pendingMachines.set(key, value)
        }
        machineOriginals.clear()
      }
    },
    makeReadView<M extends Machine.StateMachine.Any>(stateMachine: M): MachineReadView<M> {
      const slot = ensureSlot(stateMachine)
      return {
        get: () => machineCurrent[slot] as ReadonlyValue<Machine.CurrentValue<M>>,
        is: (state) => {
          const value = machineCurrent[slot]
          return value !== undefined && (value as { readonly _tag: string })._tag === state
        }
      }
    },
    makeUpdateView<M extends Machine.StateMachine.Any>(stateMachine: M): MachineUpdateView<M> {
      const slot = ensureSlot(stateMachine)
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
          opts.getDebug()?.freeze(next)
          const tx = opts.getTxId()
          if (machineSavedIn[slot] !== tx) {
            machineSavedIn[slot] = tx
            committedMachineOriginals[slot] = current
            machineDirty[controller.machineDirtyCount++] = slot
          }
          machineCurrent[slot] = next
          return succeeded
        }
      } as MachineUpdateView<M>
    },
    makeNextWriteView<M extends Machine.StateMachine.Any>(stateMachine: M): NextMachineWriteView<M> {
      const slot = ensureSlot(stateMachine)
      return {
        getPending: () => pendingMachines.get(stateMachine.key)?.value as ReadonlyValue<Machine.StateOf<M>> | undefined,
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
          journalPending(stateMachine.key)
          pendingMachines.delete(stateMachine.key)
        }
      }
    },
    makeTransitionReadView<M extends Machine.StateMachine.Any>(stateMachine: M): TransitionReadView<M> {
      return { get: () => activeTransitions.get(stateMachine.key) }
    },
    makeTransitionEventReadView<M extends Machine.StateMachine.Any>(
      stateMachine: M,
      reader: ReaderState,
      attach?: TransitionEventAttachFn
    ): TransitionEventReadView<M> {
      if (transitionEvents === undefined && attach !== undefined) {
        const stream = attach(streamCapacity)
        if (transitionHistory !== undefined) {
          for (let i = 0; i < transitionHistory.length; i++) {
            const item = transitionHistory[i]!
            stream.append(item.key, item.tick, [item.snapshot])
          }
          transitionHistory = undefined
        }
        transitionEvents = stream
      }
      const stream = transitionEvents!
      return {
        all: () => stream.since(stateMachine.key, reader.streamSince),
        lagged: () => stream.lagged(stateMachine.key, reader.streamSince, reader.registeredAt)
      }
    },
    applyStateTransitions(bundle) {
      opts.applyDeferred("applyStateTransitions")
      if (controller.changedMachines.size > 0) controller.changedMachines.clear()
      if (pendingMachines.size === 0) return succeeded
      const dbg = opts.getDebug()
      if (dbg === undefined || !dbg.isTracing()) {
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
        if (discardedPending.has(scheduled)) continue
        const queued = pendingMachines.get(machineKey)
        if (queued === undefined) continue
        const pending = (queued.first ?? queued) === (scheduled.first ?? scheduled) ? scheduled : queued.first ?? queued
        if (queued === pending) pendingMachines.delete(machineKey)
        const requeue = () => {
          if (!pendingMachines.has(machineKey)) pendingMachines.set(machineKey, pending)
        }
        const current = get(machineKey)
        if (current === undefined) continue
        if (pending.from !== undefined && stateOf(current) !== pending.from) {
          if (dbg !== undefined && dbg.isTracing()) dbg.traceTransition(machineKey, { from: stateOf(current)!, to: stateOf(pending.value)! }, "stale")
          continue
        }
        if (pending.skipIfSame && sameValue(current, pending.value)) {
          if (dbg !== undefined && dbg.isTracing()) dbg.traceTransition(machineKey, { from: stateOf(current)!, to: stateOf(current)! }, "unchanged")
          continue
        }
        const snapshot: Machine.TransitionSnapshot = { from: stateOf(current)!, to: stateOf(pending.value)! }
        const leaving = activeSubStatesIn(machineKey, snapshot.from)
        if (schedules.length > 0) {
          let phaseCtrl = world.phaseCtrl
          if (phaseCtrl === undefined) {
            for (let s = 0; s < schedules.length; s++) {
              const attach = (schedules[s] as unknown as Record<symbol, PhaseAttachFn | undefined>)[phaseAttachSymbol]
              if (attach !== undefined) {
                phaseCtrl = attach(world)
                break
              }
            }
          }
          if (phaseCtrl !== undefined) {
            const exited = phaseCtrl.runAsPhase(opts.phaseHost, () => {
              for (const sub of leaving) {
                const state = stateOf(get(sub.key))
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
              if (dbg !== undefined && dbg.isTracing()) dbg.traceTransition(machineKey, snapshot, "failed")
              return exited
            }
          }
        }
        for (const sub of leaving) commitMachine(sub.key, get(sub.key), undefined)
        commitMachine(machineKey, current, pending.value)
        const entered = commitSubStates(machineKey, snapshot.to)
        if (schedules.length > 0) {
          const enteredState = runEnters(machineKey, snapshot.to, snapshot, schedules)
          let enteredSubStates: Result.Result<void, SystemFailure> = succeeded
          for (const [key, value] of entered) {
            const subSnapshot = { from: undefined, to: stateOf(value) } as unknown as Machine.TransitionSnapshot
            const result = runEnters(key, stateOf(value), subSnapshot, schedules)
            if (!result.ok && enteredSubStates.ok) enteredSubStates = result
          }
          if (!enteredState.ok) return enteredState
          if (!enteredSubStates.ok) return enteredSubStates
        }
      }
      return succeeded
    }
  }
  return controller
}
