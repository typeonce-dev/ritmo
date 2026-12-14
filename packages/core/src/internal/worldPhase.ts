/**
 * Opt-in exit-phase transaction rollback for `Machine.onExit` and
 * `Machine.onTransition` schedules.
 *
 * Self-attached onto `Game` and `WorldState.phaseCtrl` only when `Machine.onExit`
 * or `Machine.onTransition` is imported. Games without exit/transition phases
 * never bundle this module.
 */
import * as Cells from "./cells.ts"
import type { CommandBuffer } from "./commands.ts"
import type { RuntimeEvents } from "./runtimeEvents.ts"
import type { ReaderState, Reverts } from "./runtimeSymbol.ts"
import type { SystemFailure } from "./modules/System.ts"
import type * as Result from "../Result.ts"
import { phaseAttachSymbol } from "./featureSymbols.ts"
import { SLOW_PHASE, copyColumn, ensureChangedArray } from "./world.ts"
import type { Chunk, WorldState } from "./world.ts"

export { phaseAttachSymbol }

export interface Phase {
  readonly tick: number
  readonly commands: number
  readonly origins: number
  readonly resources: Map<number, readonly [present: number, value: unknown]>
  readonly resourceChangedAt: Map<number, number>
  readonly machines: Map<symbol, { value: unknown; skipIfSame: boolean } | symbol>
  readonly committedMachines: Map<number, unknown>
  readonly readers: Map<ReaderState, readonly [since: number, lastRun: number, streamSince: number, streamLastRun: number, reverts: Reverts | undefined]>
}

export interface PhaseRuntimeHost {
  readonly world: WorldState
  readonly resourceStore: Cells.SlotStore
  readonly resourceChangedAt: Float64Array
  readonly getPendingCommands: () => CommandBuffer<any> | undefined
  readonly getRuntimeEvents: () => RuntimeEvents | undefined
  readonly getMachineCurrent: () => Array<unknown>
  readonly pendingMachines: Map<symbol, any>
  readonly absentValue: symbol
  readonly setPhase: (phase: Phase | undefined) => void
  readonly onPhaseBegin: () => number
  readonly onPhaseRollback: (phase: Phase, origins: number) => void
}

export interface WorldPhase {
  saveChunkFromTx(chunk: Chunk): void
  begin(): void
  clear(): void
  rollback(): void
  runAsPhase(host: PhaseRuntimeHost, run: () => Result.Result<void, SystemFailure>): Result.Result<void, SystemFailure>
}

export type PhaseAttachFn = (w: WorldState) => WorldPhase

export const attachWorldPhase: PhaseAttachFn = (w) => {
  if (w.phaseCtrl !== undefined) return w.phaseCtrl
  let phase = 0
  const phaseChunks: Array<Chunk> = []
  const phaseColSnapshots: Array<Array<Float64Array | Array<unknown>>> = []
  const phaseChangedSnapshots: Array<Array<Float64Array | undefined>> = []
  let phaseReservationStart = 1

  const begin = (): void => {
    phaseReservationStart = w.nextEntity
    phase += 1
    w.inPhase = true
    w.slowCommitMask |= SLOW_PHASE
  }
  const clear = (): void => {
    w.inPhase = false
    w.slowCommitMask &= ~SLOW_PHASE
    phaseChunks.length = 0
    phaseColSnapshots.length = 0
    phaseChangedSnapshots.length = 0
  }
  const rollback = (): void => {
    w.nextEntity = phaseReservationStart
    for (let i = 0; i < phaseChunks.length; i++) {
      const chunk = phaseChunks[i]!
      const colsSnap = phaseColSnapshots[i]!
      const chSnap = phaseChangedSnapshots[i]!
      for (let c = 0; c < colsSnap.length; c++) {
        chunk.cols[c] = copyColumn(colsSnap[c]!, chunk.arch.colRepr[c]!, chunk.len, chunk.cap, chunk.cols[c])
      }
      for (let k = 0; k < chSnap.length; k++) {
        const saved = chSnap[k]
        if (saved === undefined) chunk.changed[k] = undefined
        else ensureChangedArray(w, chunk, k).set(saved)
      }
    }
    clear()
    w.timeline += 1
  }

  return (w.phaseCtrl = {
    saveChunkFromTx(chunk) {
      if (chunk.phaseIn === phase) return
      chunk.phaseIn = phase
      const arch = chunk.arch
      const colCount = arch.colCount
      const len = chunk.len
      const cap = chunk.cap
      const tx = w.transaction
      const colsSnap = new Array<Float64Array | Array<unknown>>(colCount)
      for (let c = 0; c < colCount; c++) {
        const src = chunk.colSavedIn[c] === tx && chunk.before[c] !== undefined ? chunk.before[c]! : chunk.cols[c]!
        colsSnap[c] = copyColumn(src, arch.colRepr[c]!, len, cap)
      }
      if (w.sparseCount > 0) {
        for (let i = w.sparseCount - 1; i >= 0; i--) {
          if (w.sparseChunks[i] === chunk) {
            const c = w.sparseCols[i]!
            if (chunk.colSavedIn[c] !== tx) {
              ;(colsSnap[c] as Array<unknown>)[w.sparseRows[i]!] = w.sparseOlds[i]
            }
          }
        }
      }
      const chSnap = new Array<Float64Array | undefined>(arch.ordinals.length)
      for (let k = 0; k < arch.ordinals.length; k++) {
        const ch = chunk.changed[k]
        chSnap[k] = ch === undefined ? undefined : ch.slice()
      }
      phaseChunks.push(chunk)
      phaseColSnapshots.push(colsSnap)
      phaseChangedSnapshots.push(chSnap)
    },
    begin,
    clear,
    rollback,
    runAsPhase(host, run) {
      const opened: Phase = {
        tick: host.world.tick,
        commands: host.getPendingCommands()?.length ?? 0,
        origins: host.onPhaseBegin(),
        resources: new Map(),
        resourceChangedAt: new Map(),
        machines: new Map(),
        committedMachines: new Map(),
        readers: new Map()
      }
      host.setPhase(opened)
      begin()
      let result: Result.Result<void, SystemFailure> | undefined
      try {
        result = run()
      } finally {
        host.setPhase(undefined)
        if (result?.ok === true) {
          clear()
        } else {
          rollback()
          host.onPhaseRollback(opened, opened.origins)
          const resourceStore = host.resourceStore
          for (const [slot, [present, value]] of opened.resources) {
            if (present === 0) {
              resourceStore.present[slot] = 0
              resourceStore.numericTx[slot] = 0
              resourceStore.values[slot] = undefined
            } else {
              Cells.writeSlotDirect(resourceStore, slot, value)
            }
          }
          const pendingMachines = host.pendingMachines
          for (const [key, value] of opened.machines) {
            if (value === host.absentValue) pendingMachines.delete(key)
            else pendingMachines.set(key, value)
          }
          const machineCurrent = host.getMachineCurrent()
          for (const [slot, value] of opened.committedMachines) {
            machineCurrent[slot] = value
          }
          for (const [slot, tickVal] of opened.resourceChangedAt) {
            host.resourceChangedAt[slot] = tickVal
          }
          for (const [reader, [since, lastRun, streamSince, streamLastRun, reverts]] of opened.readers) {
            reader.since = since
            reader.lastRun = lastRun
            reader.streamSince = streamSince
            reader.streamLastRun = streamLastRun
            reader.reverts = reverts
          }
          host.getRuntimeEvents()?.streams.retract(opened.tick)
          host.getPendingCommands()?.truncate(opened.commands)
        }
      }
      return result
    }
  })
}
