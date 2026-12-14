/**
 * Opt-in component removal and entity despawn logs (`System.readRemoved`,
 * `System.readDespawned`).
 *
 * Self-attached onto `WorldState.lifecycle` when a system or inspector reads
 * removed/despawned records. Games without lifecycle readers skip all removal
 * and despawn log tracking and never bundle this module.
 */
import type { Descriptor } from "../Descriptor.ts"
import type * as Entity from "./modules/Entity.ts"
import type { DespawnedReadView, RemovedReadView } from "./modules/System.ts"
import type { ReaderState } from "./runtimeSymbol.ts"
import { lifecycleAttachSymbol } from "./featureSymbols.ts"
import {
  appendLog,
  appendLogBatch,
  entriesSince,
  entityIdOf,
  forgetLog,
  has,
  isLive,
  makeLog,
  ordinalOf,
  trimHeldLog
} from "./world.ts"
import type { LifecycleCursor, TickLog, WorldState } from "./world.ts"

export { lifecycleAttachSymbol }

export interface WorldLifecycle {
  anyRemovedLog: boolean
  readonly removedLogs: Array<TickLog | undefined>
  readonly despawnedLog: TickLog
  removedLogFor(ordinal: number): TickLog
  recordRemoved(ordinal: number, id: number, tick: number): void
  recordRemovedBatch(ordinal: number, ids: ReadonlyArray<number>, count: number, tick: number): void
  recordDespawned(id: number, tick: number): void
  recordDespawnedBatch(ids: ReadonlyArray<number>, count: number, tick: number): void
  removedSince(ordinal: number, since: number): ReadonlyArray<number>
  despawnedSince(since: number): ReadonlyArray<number>
  removedLagged(ordinal: number, since: number, registeredAt: number): boolean
  despawnedLagged(since: number, registeredAt: number): boolean
  registerRemovedReader(ordinal: number, reader: LifecycleCursor): void
  registerDespawnedReader(reader: LifecycleCursor): void
  unregisterReader(reader: LifecycleCursor): void
  trim(frameStart: number, capacity: number): void
  forgetAll(): void
  makeRemovedReadView<Root>(descriptor: Descriptor<"component", string, any>, reader: ReaderState): RemovedReadView<Root>
  makeDespawnedReadView<Root>(reader: ReaderState): DespawnedReadView<Root>
}

export type LifecycleAttachFn = (w: WorldState) => WorldLifecycle

export const attachWorldLifecycle: LifecycleAttachFn = (w) => {
  if (w.lifecycle !== undefined) return w.lifecycle
  let anyRemovedLog = false
  const removedLogs: Array<TickLog | undefined> = []
  const despawnedLog: TickLog = makeLog()
  const removedReaders: Array<Set<LifecycleCursor> | undefined> = []
  const despawnedReaders = new Set<LifecycleCursor>()

  const removedLogFor = (ordinal: number): TickLog => {
    let log = removedLogs[ordinal]
    if (log === undefined) {
      log = makeLog()
      removedLogs[ordinal] = log
      anyRemovedLog = true
    }
    return log
  }
  const removedSince = (ordinal: number, since: number): ReadonlyArray<number> => entriesSince(removedLogs[ordinal], since)
  const despawnedSince = (since: number): ReadonlyArray<number> => entriesSince(despawnedLog, since)
  const removedLagged = (ordinal: number, since: number, registeredAt: number): boolean =>
    Math.max(removedLogs[ordinal]?.droppedThrough ?? 0, w.replacedAt) > Math.max(since, registeredAt)
  const despawnedLagged = (since: number, registeredAt: number): boolean =>
    Math.max(despawnedLog.droppedThrough, w.replacedAt) > Math.max(since, registeredAt)

  return (w.lifecycle = {
    get anyRemovedLog() { return anyRemovedLog },
    set anyRemovedLog(v) { anyRemovedLog = v },
    removedLogs,
    despawnedLog,
    removedLogFor,
    recordRemoved: (ordinal, id, tick) => appendLog(removedLogFor(ordinal), id, tick),
    recordRemovedBatch: (ordinal, ids, count, tick) => appendLogBatch(removedLogFor(ordinal), ids, count, tick),
    recordDespawned: (id, tick) => appendLog(despawnedLog, id, tick),
    recordDespawnedBatch: (ids, count, tick) => appendLogBatch(despawnedLog, ids, count, tick),
    removedSince,
    despawnedSince,
    removedLagged,
    despawnedLagged,
    registerRemovedReader(ordinal, reader) {
      let readers = removedReaders[ordinal]
      if (readers === undefined) removedReaders[ordinal] = readers = new Set()
      readers.add(reader)
    },
    registerDespawnedReader: (reader) => { despawnedReaders.add(reader) },
    unregisterReader(reader) {
      for (const readers of removedReaders) readers?.delete(reader)
      despawnedReaders.delete(reader)
    },
    trim(frameStart, capacity) {
      if (anyRemovedLog) {
        for (let ordinal = 0; ordinal < removedLogs.length; ordinal++) {
          const log = removedLogs[ordinal]
          if (log !== undefined) trimHeldLog(log, frameStart, removedReaders[ordinal], capacity)
        }
      }
      if (despawnedLog.base !== despawnedLog.tailPos) {
        trimHeldLog(despawnedLog, frameStart, despawnedReaders, capacity)
      }
    },
    forgetAll() {
      for (let i = 0; i < removedLogs.length; i++) {
        if (removedLogs[i] !== undefined) forgetLog(removedLogs[i]!)
      }
      forgetLog(despawnedLog)
    },
    makeRemovedReadView<Root>(descriptor: Descriptor<"component", string, any>, reader: ReaderState): RemovedReadView<Root> {
      const ordinal = ordinalOf(w, descriptor)
      const entityId = (id: number): Entity.EntityId<Root> => entityIdOf(id)
      return {
        all() {
          const logged = removedSince(ordinal, reader.since)
          const reverted = reader.reverts?.removed.get(ordinal)
          if (reverted === undefined) return logged.map(entityId)
          const ids = [...logged]
          const seen = new Set(logged)
          for (const id of [...reverted].sort((left, right) => left - right)) {
            if (seen.has(id) || has(w, id, ordinal)) continue
            seen.add(id)
            ids.push(id)
          }
          return ids.map(entityId)
        },
        lagged: () => removedLagged(ordinal, reader.since, reader.registeredAt)
      }
    },
    makeDespawnedReadView<Root>(reader: ReaderState): DespawnedReadView<Root> {
      const entityId = (id: number): Entity.EntityId<Root> => entityIdOf(id)
      return {
        all() {
          const logged = despawnedSince(reader.since)
          const reverted = reader.reverts?.despawned
          if (reverted === undefined) return logged.map(entityId)
          const ids = [...logged]
          const seen = new Set(logged)
          for (const id of [...reverted].sort((left, right) => left - right)) {
            if (seen.has(id) || isLive(w, id)) continue
            seen.add(id)
            ids.push(id)
          }
          return ids.map(entityId)
        },
        lagged: () => despawnedLagged(reader.since, reader.registeredAt)
      }
    }
  })
}
