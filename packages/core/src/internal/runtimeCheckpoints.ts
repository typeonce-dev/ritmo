/**
 * Standalone `Checkpoint.make(runtime, options?)` implementation, imported
 * only by `Checkpoint.ts`. A game without rollback netcode or client
 * prediction never bundles this module, `worldCheckpoints.ts`,
 * `streamsCheckpoints.ts`, `checkpoint.ts`, or `rewindable.ts`.
 */
import type * as Checkpoint from "../Checkpoint.ts"
import * as Result from "../Result.ts"
import * as CheckpointInternal from "./checkpoint.ts"
import type { CommandSnapshot } from "./commands.ts"
import * as Schedule from "./modules/Schedule.ts"
import type { ExecutableScheduleDefinition } from "./modules/Schedule.ts"
import type { SystemDefinition } from "./modules/System.ts"
import * as RewindableInternal from "./rewindable.ts"
import { internalsOf, type PendingMachine, type ReaderState, type SystemSlot } from "./runtimeSymbol.ts"
import { markStream, releaseStream, rewindStream, type StreamMark } from "./streamsCheckpoints.ts"
import type { WorldMark, WorldRewind } from "./world.ts"
import { attachWorldCheckpoints } from "./worldCheckpoints.ts"

interface CheckpointBuffers {
  readonly resourceNumbers: Float64Array
  readonly resourcePresent: Uint8Array
  readonly resourceChangedAt: Float64Array
  readonly readerPositions: Float64Array
}

interface RuntimeMark {
  readonly handle: object
  readonly owner: object
  readonly world: WorldMark
  readonly frame: number
  readonly resourceValues: Array<unknown>
  readonly buffers: CheckpointBuffers
  readonly currentMachines: Array<unknown>
  readonly pendingMachines: ReadonlyMap<symbol, PendingMachine> | undefined
  readonly previousMachines: ReadonlyMap<symbol, unknown> | undefined
  readonly pendingCommands: CommandSnapshot | undefined
  readonly pendingOrigins: ReadonlyArray<string> | undefined
  readonly events: StreamMark | undefined
  readonly transitionEvents: StreamMark | undefined
  readonly relationFailures: StreamMark | undefined
  readonly rewindables: ReadonlyArray<unknown> | undefined
  readonly droppedRelations: StreamMark | undefined
  readonly readerSystems: ReadonlyArray<SystemDefinition<any, any, any>>
  readonly released: undefined
}

interface ReleasedMark {
  readonly owner: object
  readonly world: Pick<WorldMark, "tick">
  readonly released: Checkpoint.Released["reason"]
}

const emptyAnyArray: Array<unknown> = []

const addAll = (into: Map<number, Set<number>>, from: ReadonlyMap<number, ReadonlySet<number>>): void => {
  for (const [ordinal, ids] of from) {
    let set = into.get(ordinal)
    if (set === undefined) into.set(ordinal, set = new Set<number>())
    for (const id of ids) set.add(id)
  }
}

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
      if (addedAt > reader.lastRun) continue
      if (seen === undefined) reverts.seen.set(ordinal, seen = new Set<number>())
      seen.add(id)
    }
  }
  for (const id of rewound.despawned) reverts.despawned.add(id)
  for (const slot of putBack) reverts.resources.add(slot)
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

export const attachRuntimeCheckpoints = (
  runtime: unknown,
  checkpointWindow: number
): Checkpoint.Controller<any, any, any> => {
  const internals = internalsOf(runtime)
  if (internals.getCp() !== undefined) {
    throw new Error("Checkpoint.make was already called on this runtime: create one controller per runtime and share it")
  }
  if (!Number.isSafeInteger(checkpointWindow) || checkpointWindow < 1) {
    throw new Error(`Checkpoint.make: window must be a positive whole number, got ${checkpointWindow}`)
  }

  const worldCp = attachWorldCheckpoints(internals.world)
  const {
    world,
    providedServices,
    resourceStore,
    resourceChangedAt,
    machines,
    runtimeEvents,
    runtimeRelations,
    slots,
    allReaders,
    stateKey,
    forgetSlot,
    succeeded
  } = internals

  let spareBuffers: CheckpointBuffers | undefined
  const checkpointOwner = {}
  const runtimeMarks: Array<RuntimeMark> = []
  const rewindables = RewindableInternal.collect(providedServices)
  let rewindEpoch = 0

  const releaseMark = (mark: RuntimeMark, released: Checkpoint.Released["reason"]): void => {
    const expired: ReleasedMark = { owner: checkpointOwner, world: { tick: mark.world.tick }, released }
    CheckpointInternal.bind(mark.handle, expired)
  }

  const events = runtimeEvents?.streams
  const transitionEvents = () => machines?.transitionEvents
  const relationFailures = runtimeRelations?.relationFailures
  const droppedRelations = runtimeRelations?.droppedRelations

  const releaseStreams = (evicted?: RuntimeMark): void => {
    if (events !== undefined && events.hasLogs() && (evicted === undefined || evicted.events?.logs !== undefined)) {
      releaseStream(events, runtimeMarks.map((mark) => mark.events!))
    }
    const te = transitionEvents()
    if (te !== undefined && te.hasLogs() && (evicted === undefined || evicted.transitionEvents?.logs !== undefined)) {
      releaseStream(te, runtimeMarks.map((mark) => mark.transitionEvents!))
    }
    if (relationFailures !== undefined && relationFailures.hasLogs() && (evicted === undefined || evicted.relationFailures?.logs !== undefined)) {
      releaseStream(relationFailures, runtimeMarks.map((mark) => mark.relationFailures!))
    }
    if (droppedRelations !== undefined && droppedRelations.hasLogs() && (evicted === undefined || evicted.droppedRelations?.logs !== undefined)) {
      releaseStream(droppedRelations, runtimeMarks.map((mark) => mark.droppedRelations!))
    }
  }

  const releaseMarks = (from: number, reason: Checkpoint.Released["reason"]): void => {
    if (runtimeMarks.length === 0) return
    for (let index = from; index < runtimeMarks.length; index++) releaseMark(runtimeMarks[index]!, reason)
    if (from === 0) {
      runtimeMarks.length = 0
      worldCp.dropMarks()
    } else {
      runtimeMarks.length = from
    }
    releaseStreams()
  }

  internals.setCp({
    releaseAll: (reason) => releaseMarks(0, reason)
  })

  const collectRewoundSystems = (steps: ReadonlyArray<Schedule.ScheduleStep>, into: Set<SystemDefinition<any, any, any>>): void => {
    for (const step of steps) {
      if (Schedule.isSystemStep(step)) {
        const system = step as SystemDefinition<any, any, any>
        if (system.spec.local !== undefined) {
          throw new Error(`Checkpoint.take: ${system.name} keeps local state, which a rewind cannot put back: keep it in a resource or a component`)
        }
        into.add(stateKey(system))
      } else if (step.kind === "applyStateTransitions" && step.bundle !== undefined) {
        for (const schedule of (step.bundle as { readonly entries: ReadonlyArray<{ readonly steps: ReadonlyArray<Schedule.ScheduleStep> }> }).entries) {
          collectRewoundSystems(schedule.steps, into)
        }
      }
    }
  }

  interface CachedRewoundSystems {
    readonly systems: ReadonlyArray<SystemDefinition<any, any, any>>
    readonly slots: Array<SystemSlot | undefined>
    slotEpoch: number
    allResolved: boolean
  }
  const rewoundSystemsCache = new WeakMap<object, CachedRewoundSystems>()
  let lastRewoundSchedule: object | undefined
  let lastRewoundEntry: CachedRewoundSystems | undefined
  const rewoundSystemsOf = (schedule: ExecutableScheduleDefinition<any, any, any, any, any>): CachedRewoundSystems => {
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
    const slotEpoch = internals.getSlotEpoch()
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

  const take = (schedule: ExecutableScheduleDefinition<any, any, any, any, any>): Checkpoint.Checkpoint<any> => {
    internals.assertBetweenTicks(
      "Checkpoint.take",
      "Checkpoint.take was called while a schedule is running: the running systems' writes are not committed yet; take it between ticks"
    )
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
    const machineCurrent = machines?.machineCurrent
    const pendingCommands = internals.getPendingCommands()
    const pendingOrigins = internals.getDebug()?.snapshotPendingOrigins()
    const te = transitionEvents()
    const mark: RuntimeMark = {
      handle,
      owner: checkpointOwner,
      world: worldCp.takeMark(),
      frame: internals.getFrameCount(),
      resourceValues: snapshotBoxedResources(),
      buffers,
      currentMachines: machineCurrent === undefined || machineCurrent.length === 0 ? emptyAnyArray : machineCurrent.slice(),
      pendingMachines: machines === undefined || machines.pendingMachines.size === 0 ? undefined : new Map(machines.pendingMachines),
      previousMachines: machines === undefined || machines.previousMachines.size === 0 ? undefined : new Map(machines.previousMachines),
      pendingCommands: pendingCommands === undefined || pendingCommands.length === 0 ? undefined : pendingCommands.snapshot(),
      pendingOrigins,
      events: events === undefined ? undefined : markStream(events),
      transitionEvents: te === undefined ? undefined : markStream(te),
      relationFailures: relationFailures === undefined ? undefined : markStream(relationFailures),
      rewindables: rewindables === undefined ? undefined : RewindableInternal.saveAll(rewindables),
      droppedRelations: droppedRelations === undefined ? undefined : markStream(droppedRelations),
      readerSystems: systems,
      released: undefined
    }
    CheckpointInternal.bind(handle, mark)
    runtimeMarks.push(mark)
    if (runtimeMarks.length > checkpointWindow) {
      const evicted = runtimeMarks.shift()!
      releaseMark(evicted, "window")
      if (rewindables === undefined) spareBuffers = evicted.buffers
      worldCp.releaseOldestMark()
      releaseStreams(evicted)
    }
    return handle as Checkpoint.Checkpoint<any>
  }

  const doRewind = (value: Checkpoint.Checkpoint<any>): Result.Result<void, Checkpoint.RewindError> => {
    internals.assertBetweenTicks(
      "Checkpoint.rewind",
      "Checkpoint.rewind was called while a schedule is running: the running systems' queued commands would land on the rewound world; rewind between ticks"
    )
    const mark = CheckpointInternal.internalOf(value) as RuntimeMark | ReleasedMark | undefined
    if (mark === undefined || mark.owner !== checkpointOwner) return Result.failure({ _tag: "OtherRuntime" })
    if (mark.released !== undefined) return Result.failure({ _tag: "Released", reason: mark.released })
    if (rewindables !== undefined) {
      const failed = RewindableInternal.restoreAll(rewindables, mark.rewindables!)
      if (failed !== undefined) return Result.failure({ _tag: "RestoreFailed", service: failed.service, error: failed.error })
    }
    const index = runtimeMarks.length === 1 && runtimeMarks[0] === mark ? 0 : runtimeMarks.indexOf(mark)

    rewindEpoch += 1
    const epoch = rewindEpoch
    const systems = mark.readerSystems
    const positions = mark.buffers.readerPositions
    const slotEpoch = internals.getSlotEpoch()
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
    const rewound = worldCp.rewindToMark(mark.world, needsDiff)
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
    if (machines !== undefined) {
      const machineCurrent = machines.machineCurrent
      if (machineCurrent.length > 0) {
        const savedMachines = mark.currentMachines
        for (let slot = 0; slot < machineCurrent.length; slot++) {
          machineCurrent[slot] = slot < savedMachines.length ? savedMachines[slot] : undefined
        }
      }
      if (machines.pendingMachines.size > 0 || mark.pendingMachines !== undefined) restoreOptionalMap(machines.pendingMachines, mark.pendingMachines)
      if (machines.previousMachines.size > 0 || mark.previousMachines !== undefined) restoreOptionalMap(machines.previousMachines, mark.previousMachines)
    }
    const pendingCommands = internals.getPendingCommands()
    if (pendingCommands !== undefined && (pendingCommands.length > 0 || mark.pendingCommands !== undefined)) pendingCommands.restore(mark.pendingCommands)
    internals.getDebug()?.restorePendingOrigins(mark.pendingOrigins)
    const hostReaders = internals.getHostReaders()
    if (hostReaders !== undefined && hostReaders.active()) {
      hostReaders.pull()
      hostReaders.rewound(mark.frame)
    }
    const te = transitionEvents()
    const hasStreams = (events !== undefined && events.hasLogs()) || (te !== undefined && te.hasLogs()) || (relationFailures !== undefined && relationFailures.hasLogs()) || (droppedRelations !== undefined && droppedRelations.hasLogs())
    if (hasStreams) {
      if (events !== undefined && events.hasLogs()) rewindStream(events, mark.events!, mark.world.tick)
      if (te !== undefined && te.hasLogs()) rewindStream(te, mark.transitionEvents!, mark.world.tick)
      if (relationFailures !== undefined && relationFailures.hasLogs()) rewindStream(relationFailures, mark.relationFailures!, mark.world.tick)
      if (droppedRelations !== undefined && droppedRelations.hasLogs()) rewindStream(droppedRelations, mark.droppedRelations!, mark.world.tick)
      releaseStreams()
    }

    if (needsDiff) {
      for (const reader of allReaders) {
        if (reader.rewindMark !== epoch && reader.lastRun > mark.world.tick) revert(reader, rewound, putBack!)
      }
    }
    return succeeded
  }

  const rewind = (value: Checkpoint.Checkpoint<any>): Result.Result<void, Checkpoint.RewindError> => {
    const debug = internals.getDebug()
    if (debug === undefined) return doRewind(value)
    const from = world.tick
    const mark = CheckpointInternal.internalOf(value) as RuntimeMark | ReleasedMark | undefined
    const result = doRewind(value)
    const toTick = mark?.owner === checkpointOwner ? mark.world.tick : from
    debug.onRewind(from, toTick, result.ok)
    return result
  }

  return { take, rewind }
}
