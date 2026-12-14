/**
 * Checkpoint mark/rewind/release support for `Streams`, imported only when
 * `Checkpoint` is used. A release game without rollback never bundles this.
 */
import type { StreamGrave, Streams } from "./streams.ts"
import { firstAfterTick } from "./streams.ts"

/** Where each stream's log stood when a checkpoint was taken. */
export interface StreamMark {
  readonly logs: ReadonlyMap<symbol, { readonly base: number; readonly end: number; readonly droppedThrough: number }> | undefined
}

const emptyStreamMark: StreamMark = { logs: undefined }

const makeGrave = <T>(end: number): StreamGrave<T> => ({ positions: [], ticks: [], batches: [], surviveRestore: [], end })

/** Forgets the entries of `grave` from `index` on. */
const truncateGrave = (grave: StreamGrave<unknown>, index: number): void => {
  grave.positions.length = index
  grave.ticks.length = index
  grave.batches.length = index
  grave.surviveRestore.length = index
}

/** Index of the first entry of `grave` at or past `position`. */
const graveIndexOf = (grave: StreamGrave<unknown>, position: number): number => {
  let low = 0
  let high = grave.positions.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (grave.positions[middle]! >= position) high = middle
    else low = middle + 1
  }
  return low
}

/** Marks where every log stands; until the mark is released, dropped batches are kept for {@link rewindStream}. */
export const markStream = <T>(streams: Streams<T>): StreamMark => {
  const logs = streams._logs
  if (logs.size === 0) return emptyStreamMark
  const marked = new Map<symbol, { readonly base: number; readonly end: number; readonly droppedThrough: number }>()
  for (const [key, log] of logs) {
    const end = log.base + (log.batches.length - log.head)
    log.grave ??= makeGrave(end)
    log.grave.end = end
    marked.set(key, { base: log.base, end, droppedThrough: log.droppedThrough })
  }
  return { logs: marked }
}

/**
 * Puts every log back to what it held at `mark`. Host messages published
 * after `tick` (the mark's tick) are kept: the host sent them, and nothing
 * re-sends them.
 */
export const rewindStream = <T>(streams: Streams<T>, mark: StreamMark, tick: number): void => {
  const logs = streams._logs
  if (logs.size === 0) return
  for (const [key, log] of logs) {
    const kept = mark.logs?.get(key)
    const head = log.head
    const activeLen = log.batches.length - head
    const ticks: Array<number> = []
    const batches: Array<ReadonlyArray<T>> = []
    const surviveRestore: Array<boolean> = []
    if (kept !== undefined) {
      const grave = log.grave
      // Batches dropped since the mark come back from the grave, the rest from the log.
      if (grave !== undefined) {
        for (let index = graveIndexOf(grave, kept.base); index < grave.positions.length && grave.positions[index]! < kept.end; index++) {
          ticks.push(grave.ticks[index]!)
          batches.push(grave.batches[index]!)
          surviveRestore.push(grave.surviveRestore[index]!)
        }
      }
      for (let index = Math.max(kept.base, log.base) - log.base; index < kept.end - log.base; index++) {
        ticks.push(log.ticks[head + index]!)
        batches.push(log.batches[head + index]!)
        surviveRestore.push(log.surviveRestore[head + index]!)
      }
    }
    const from = firstAfterTick(log.ticks, head, tick)
    for (let index = from; index < log.ticks.length; index++) {
      if (!log.surviveRestore[index]) continue
      ticks.push(log.ticks[index]!)
      batches.push(log.batches[index]!)
      surviveRestore.push(true)
    }
    if (log.grave !== undefined && kept !== undefined) {
      // What came back is in the log again, and the mark is the newest held.
      truncateGrave(log.grave, graveIndexOf(log.grave, kept.base))
      log.grave.end = kept.end
    }
    log.ticks.length = 0
    log.batches.length = 0
    log.surviveRestore.length = 0
    log.head = 0
    for (let index = 0; index < ticks.length; index++) {
      log.ticks.push(ticks[index]!)
      log.batches.push(batches[index]!)
      log.surviveRestore.push(surviveRestore[index]!)
    }
    log.size = batches.reduce((size, batch) => size + batch.length, 0)
    if (kept !== undefined) {
      log.base = kept.base
      log.droppedThrough = kept.droppedThrough
    } else {
      // Every batch of a log made after the mark was published after it.
      log.base += activeLen
      if (log.grave !== undefined) {
        truncateGrave(log.grave, 0)
        log.grave.end = log.base
      }
    }
  }
}

/** Forgets the dropped batches no mark in `held` (the marks still held) can bring back. */
export const releaseStream = <T>(streams: Streams<T>, held: ReadonlyArray<StreamMark>): void => {
  const logs = streams._logs
  if (logs.size === 0) return
  for (const [key, log] of logs) {
    const grave = log.grave
    if (grave === undefined) continue
    let from = log.base
    let end = 0
    let marked = false
    for (const mark of held) {
      const kept = mark.logs?.get(key)
      if (kept === undefined) continue
      marked = true
      from = Math.min(from, kept.base)
      end = Math.max(end, kept.end)
    }
    if (!marked) {
      log.grave = held.length === 0 ? undefined : makeGrave(log.base)
      continue
    }
    // Past the newest mark still held: released with the newer ones.
    truncateGrave(grave, graveIndexOf(grave, end))
    grave.end = end
    const drop = graveIndexOf(grave, from)
    grave.positions.splice(0, drop)
    grave.ticks.splice(0, drop)
    grave.batches.splice(0, drop)
    grave.surviveRestore.splice(0, drop)
  }
}

/** How many dropped batches of `key` are kept for a rewind to a held mark. */
export const keptStream = <T>(streams: Streams<T>, key: symbol): number =>
  streams._logs.get(key)?.grave?.positions.length ?? 0
