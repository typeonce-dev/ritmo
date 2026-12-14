/**
 * Debug-only world checks and value freezing, imported only when `Debug.enable`
 * is used. A release runtime never bundles this module or `freeze.ts`.
 */
import { deepFreeze } from "./freeze.ts"
import { COMP_SCALAR, COMP_STRUCT, REPR_F64 } from "./world.ts"
import type { Chunk, ColumnWatch, StagedWrite } from "./world.ts"

/**
 * Index of the first element in `[from, end)` where `before` and `after` hold
 * different values (`Object.is`), or `-1` when every element matches.
 */
const firstRowChanged = (before: Float64Array, after: Float64Array, from: number, end: number): number => {
  let i = from
  const limit = end - 3
  for (; i < limit; i += 4) {
    const a0 = before[i]!
    const b0 = after[i]!
    const a1 = before[i + 1]!
    const b1 = after[i + 1]!
    const a2 = before[i + 2]!
    const b2 = after[i + 2]!
    const a3 = before[i + 3]!
    const b3 = after[i + 3]!
    if (
      (a0 !== b0 && (a0 === a0 || b0 === b0))
      || (a1 !== b1 && (a1 === a1 || b1 === b1))
      || (a2 !== b2 && (a2 === a2 || b2 === b2))
      || (a3 !== b3 && (a3 === a3 || b3 === b3))
    ) {
      break
    }
    if (
      (a0 === 0 && !Object.is(a0, b0))
      || (a1 === 0 && !Object.is(a1, b1))
      || (a2 === 0 && !Object.is(a2, b2))
      || (a3 === 0 && !Object.is(a3, b3))
    ) {
      break
    }
  }
  for (; i < end; i++) {
    if (!Object.is(before[i], after[i])) return i
  }
  return -1
}

/** Host access `debugWorld` needs from `world.ts`. */
export interface WorldDebugHost {
  readonly compKinds: ReadonlyArray<number>
  readonly compProvenNumeric: ReadonlyArray<boolean>
  readonly compStructFieldNumeric: ReadonlyArray<ReadonlyArray<boolean> | undefined>
  readonly compStructFields: ReadonlyArray<ReadonlyArray<string> | undefined>
  readonly stagedWrites: ReadonlyArray<StagedWrite>
  readonly dirtyChunks: ReadonlyArray<Chunk>
  readonly dirtyCols: ReadonlyArray<number>
  readonly getDirtyColCount: () => number
  readonly getTransaction: () => number
  readonly getStructEpoch: () => number
  readonly saveChunkColumn: (chunk: Chunk, colIdx: number) => void
}

/** Attached debug controller held by a debug world; `undefined` on release worlds. */
export interface WorldDebugController {
  readonly freeze: (value: unknown) => void
  readonly columnWatch: ColumnWatch | undefined
  readonly saveGenericColumn: (chunk: Chunk, colIdx: number) => void
  readonly watchTransaction: () => void
  readonly reportWritesPastCount: () => void
  readonly watchNumberWrite: (ordinal: number, value: unknown, inRun: boolean) => void
  readonly notedColumnLengths: () => number
}

export interface WorldDebugConfig {
  readonly freezesValues: boolean
  readonly columnWatch?: ColumnWatch | undefined
  readonly attach: (host: WorldDebugHost) => WorldDebugController
}

export const makeWorldDebugConfig = (columnWatch?: ColumnWatch): WorldDebugConfig => ({
  freezesValues: true,
  columnWatch,
  attach: (host) => attachWorldDebug(host, columnWatch)
})

const attachWorldDebug = (host: WorldDebugHost, columnWatch: ColumnWatch | undefined): WorldDebugController => {
  const savedLengths: Array<number> = []
  const savedLengthTx: Array<number> = []
  let watchedStructEpoch = -1

  const saveGenericColumn = columnWatch === undefined
    ? host.saveChunkColumn
    : (chunk: Chunk, colIdx: number): void => {
        if (chunk.arch.colRepr[colIdx] !== REPR_F64) {
          const idx = host.getDirtyColCount()
          savedLengths[idx] = chunk.cols[colIdx]!.length
          savedLengthTx[idx] = host.getTransaction()
        }
        host.saveChunkColumn(chunk, colIdx)
      }

  const watchTransaction = (): void => {
    watchedStructEpoch = host.getStructEpoch()
  }

  const reportWritesPastCount = (): void => {
    const watch = columnWatch
    if (watch === undefined) return
    const staged = host.stagedWrites
    for (let i = 0; i < staged.length; i++) staged[i]!.reportPastCount(watch)
    const dirtyColCount = host.getDirtyColCount()
    if (dirtyColCount === 0) return
    if (watchedStructEpoch !== host.getStructEpoch()) return
    const tx = host.getTransaction()
    const dirtyChunks = host.dirtyChunks
    const dirtyCols = host.dirtyCols
    for (let d = 0; d < dirtyColCount; d++) {
      const chunk = dirtyChunks[d]!
      const c = dirtyCols[d]!
      const col = chunk.cols[c]!
      const rows = chunk.len
      const arch = chunk.arch
      if (arch.colRepr[c] === REPR_F64) {
        const before = chunk.before[c] as Float64Array
        const end = col.length
        const after = col as Float64Array
        const first = firstRowChanged(before, after, rows, end)
        if (first === -1) continue
        let written = 1
        for (let i = first + 1; i < end; i++) {
          if (!Object.is(before[i], after[i])) written += 1
        }
        watch.pastCount(arch.colOrdinal[c]!, arch.colFieldIdx[c]!, first, rows, written)
      } else {
        if (savedLengthTx[d] !== tx) continue
        const from = savedLengths[d]!
        const end = col.length
        if (end <= from) continue
        let written = 0
        let first = -1
        for (let i = from; i < end; i++) {
          if (i in col) {
            if (written === 0) first = i
            written += 1
          }
        }
        if (written > 0) watch.pastCount(arch.colOrdinal[c]!, arch.colFieldIdx[c]!, first, rows, written)
      }
    }
  }

  const watchNumberWrite = (ordinal: number, value: unknown, inRun: boolean): void => {
    const watch = columnWatch
    if (watch === undefined) return
    const kind = host.compKinds[ordinal]!
    if (kind === COMP_SCALAR) {
      if (host.compProvenNumeric[ordinal] === true && typeof value !== "number") watch.nonNumber(ordinal, -1, value, value, inRun)
      return
    }
    if (kind !== COMP_STRUCT) return
    const numeric = host.compStructFieldNumeric[ordinal]!
    const fields = host.compStructFields[ordinal]!
    if (typeof value !== "object" || value === null) return
    const rec = value as Record<string, unknown>
    for (let f = 0; f < fields.length; f++) {
      if (numeric[f] === true && typeof rec[fields[f]!] !== "number") watch.nonNumber(ordinal, f, rec[fields[f]!], value, inRun)
    }
  }

  return {
    freeze: deepFreeze,
    columnWatch,
    saveGenericColumn,
    watchTransaction,
    reportWritesPastCount,
    watchNumberWrite,
    notedColumnLengths: () => savedLengths.length
  }
}
