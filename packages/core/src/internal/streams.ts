/**
 * Keyed append-only message logs read per reader, like change detection.
 *
 * Each batch is stamped with the change tick at which it was published. A
 * reader asks for the batches stamped after its previous completed run, so
 * every reader sees every message once, in publish order, without a schedule
 * marker.
 *
 * Retention: a batch is kept for at least the current and previous frame, and
 * beyond that until every registered reader of its key has read past it. So a
 * system in a schedule ticked less often than others (a fixed update driven
 * at a lower rate than rendering) still receives everything. Readers register
 * on their first run, so a host message (`surviveRestore`) of a key no reader
 * has registered for yet is kept for the first one. A reader that
 * stops running would keep batches alive forever, so each key also has a
 * capacity; past it the oldest batches are dropped and the readers that had
 * not seen them report `lagged`.
 */
export interface StreamGrave<T> {
  readonly positions: Array<number>
  readonly ticks: Array<number>
  readonly batches: Array<ReadonlyArray<T>>
  readonly surviveRestore: Array<boolean>
  end: number
}

export interface StreamLog<T> {
  readonly ticks: Array<number>
  /** Batches are never mutated after `append`, so single-batch reads return them uncopied. */
  readonly batches: Array<ReadonlyArray<T>>
  readonly surviveRestore: Array<boolean>
  /** Index of the first active batch in `ticks`/`batches`/`surviveRestore` (avoids front `splice`). */
  head: number
  size: number
  /** Newest tick of any dropped batch. */
  droppedThrough: number
  /** How many batches were ever dropped from the front: the position of `batches[head]` among all batches. */
  base: number
  /** While a checkpoint is held: the dropped batches a rewind can put back. */
  grave: StreamGrave<T> | undefined
}

/**
 * A registered reader's position: the tick of its previous completed run.
 */
export interface Cursor {
  readonly streamLastRun: number
}

const noValues: ReadonlyArray<never> = []

/** Debug view of one stream key. */
export interface StreamInspection {
  readonly key: symbol
  readonly size: number
  /** Tick of the oldest retained batch. */
  readonly oldestTick: number | undefined
  readonly readers: ReadonlyArray<Cursor>
}

export interface Streams<T> {
  /** Makes `cursor` hold `key`'s batches until it has read them. */
  register(key: symbol, cursor: Cursor): void
  /** Stops `cursor` holding any key's batches: a rewind took back the run that registered it. */
  unregister(cursor: Cursor): void
  /** Publishes `values` as one batch; the array must not be mutated afterwards. */
  append(key: symbol, tick: number, values: ReadonlyArray<T>, surviveRestore?: boolean): void
  /** Values for `key` stamped after `since`, oldest first. */
  since(key: symbol, since: number): ReadonlyArray<T>
  /** Visits each batch for `key` stamped after `since`, oldest first, with whether the host published it (`runtime.send`). */
  eachBatch(key: symbol, since: number, visit: (values: ReadonlyArray<T>, host: boolean) => void): void
  /**
   * Whether values for `key` stamped after `since` (and after `registeredAt`,
   * when the reader started) were dropped before being read.
   */
  lagged(key: symbol, since: number, registeredAt: number): boolean
  /**
   * Drops batches stamped at or before `windowBoundary` that every registered
   * reader has read, then enforces the capacity.
   */
  trim(windowBoundary: number): void
  /** Drops every batch stamped after `tick` (what a rolled-back phase published). */
  retract(tick: number): void
  /**
   * Clears simulation messages for a world restore at `tick`; unread host
   * messages survive it. Every reader that ran before `tick` reports lagged.
   */
  clear(tick: number): void
  /** Whether any log key has been created on this stream store. */
  hasLogs(): boolean
  readonly capacity: number
  /** Internal backing maps, accessed by optional checkpoint and debug modules. */
  readonly _logs: Map<symbol, StreamLog<T>>
  readonly _readers: Map<symbol, Set<Cursor>>
}

export const firstAfterTick = (ticks: ReadonlyArray<number>, head: number, since: number): number => {
  let low = head
  let high = ticks.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (ticks[middle]! > since) high = middle
    else low = middle + 1
  }
  return low
}

/** Every key with retained entries or registered readers. Tree-shaken unless debug calls it. */
export const inspectStreams = <T>(streams: Streams<T>): ReadonlyArray<StreamInspection> => {
  const keys = new Set<symbol>([...streams._logs.keys(), ...streams._readers.keys()])
  return [...keys].map((key) => {
    const log = streams._logs.get(key)
    return {
      key,
      size: log?.size ?? 0,
      oldestTick: log !== undefined && log.head < log.ticks.length ? log.ticks[log.head] : undefined,
      readers: [...(streams._readers.get(key) ?? [])]
    }
  })
}

export const make = <T>(capacity: number): Streams<T> => {
  const logs = new Map<symbol, StreamLog<T>>()
  const readers = new Map<symbol, Set<Cursor>>()
  /** The tick of the last `clear`: a reader that ran before it missed what it dropped. */
  let clearedAt = 0

  const logFor = (key: symbol): StreamLog<T> => {
    let log = logs.get(key)
    if (log === undefined) {
      log = { ticks: [], batches: [], surviveRestore: [], head: 0, size: 0, droppedThrough: 0, base: 0, grave: undefined }
      logs.set(key, log)
    }
    return log
  }

  const compact = (log: StreamLog<T>): void => {
    const head = log.head
    if (head === 0) return
    if (head === log.ticks.length) {
      log.ticks.length = 0
      log.batches.length = 0
      log.surviveRestore.length = 0
      log.head = 0
      return
    }
    if (head >= 64 && head * 2 >= log.ticks.length) {
      log.ticks.splice(0, head)
      log.batches.splice(0, head)
      log.surviveRestore.splice(0, head)
      log.head = 0
    }
  }

  const dropFront = (log: StreamLog<T>, count: number): void => {
    if (count === 0) return
    const head = log.head
    for (let index = 0; index < count; index++) log.size -= log.batches[head + index]!.length
    log.droppedThrough = Math.max(log.droppedThrough, log.ticks[head + count - 1]!)
    const grave = log.grave
    if (grave !== undefined) {
      for (let index = 0; index < count && log.base + index < grave.end; index++) {
        grave.positions.push(log.base + index)
        grave.ticks.push(log.ticks[head + index]!)
        grave.batches.push(log.batches[head + index]!)
        grave.surviveRestore.push(log.surviveRestore[head + index]!)
      }
    }
    log.head = head + count
    log.base += count
    compact(log)
  }

  return {
    register(key, cursor) {
      let set = readers.get(key)
      if (set === undefined) {
        set = new Set()
        readers.set(key, set)
      }
      set.add(cursor)
    },
    unregister(cursor) {
      for (const set of readers.values()) set.delete(cursor)
    },
    append(key, tick, values, surviveRestore = false) {
      if (values.length === 0) return
      const log = logFor(key)
      log.ticks.push(tick)
      log.batches.push(values)
      log.surviveRestore.push(surviveRestore)
      log.size += values.length
    },
    since(key, since) {
      const log = logs.get(key)
      if (log === undefined || log.head === log.batches.length) return noValues
      const start = firstAfterTick(log.ticks, log.head, since)
      const count = log.batches.length - start
      if (count === 0) return noValues
      if (count === 1) return log.batches[start]!
      const values: Array<T> = []
      for (let index = start; index < log.batches.length; index++) {
        const batch = log.batches[index]!
        for (let offset = 0; offset < batch.length; offset++) values.push(batch[offset]!)
      }
      return values
    },
    eachBatch(key, since, visit) {
      const log = logs.get(key)
      if (log === undefined || log.head === log.batches.length) return
      for (let index = firstAfterTick(log.ticks, log.head, since); index < log.batches.length; index++) {
        visit(log.batches[index]!, log.surviveRestore[index]!)
      }
    },
    lagged(key, since, registeredAt) {
      return Math.max(logs.get(key)?.droppedThrough ?? 0, clearedAt) > Math.max(since, registeredAt)
    },
    trim(windowBoundary) {
      if (logs.size === 0) return
      for (const [key, log] of logs) {
        const head = log.head
        if (head === log.batches.length) continue
        let boundary = windowBoundary
        const cursors = readers.get(key)
        if (cursors !== undefined) {
          for (const cursor of cursors) boundary = Math.min(boundary, cursor.streamLastRun)
        }
        let count = firstAfterTick(log.ticks, head, boundary) - head
        // No reader has run yet: a host message waits for the first one.
        if (count > 0 && (cursors === undefined || cursors.size === 0)) {
          for (let index = 0; index < count; index++) {
            if (log.surviveRestore[head + index]) {
              count = index
              break
            }
          }
        }
        if (count > 0) dropFront(log, count)
        if (log.size > capacity) {
          let overflow = 0
          let size = log.size
          const nextHead = log.head
          const activeLen = log.batches.length - nextHead
          while (size > capacity && overflow < activeLen) {
            size -= log.batches[nextHead + overflow]!.length
            overflow++
          }
          dropFront(log, overflow)
        }
      }
    },
    retract(tick) {
      if (logs.size === 0) return
      for (const log of logs.values()) {
        if (log.head === log.batches.length) continue
        const start = firstAfterTick(log.ticks, log.head, tick)
        for (let index = start; index < log.batches.length; index++) log.size -= log.batches[index]!.length
        log.ticks.length = start
        log.batches.length = start
        log.surviveRestore.length = start
        if (log.head === log.ticks.length) {
          log.ticks.length = 0
          log.batches.length = 0
          log.surviveRestore.length = 0
          log.head = 0
        }
      }
    },
    clear(tick) {
      clearedAt = tick
      if (logs.size === 0) return
      for (const [key, log] of logs) {
        const ticks: Array<number> = []
        const batches: Array<ReadonlyArray<T>> = []
        for (let index = log.head; index < log.ticks.length; index++) {
          if (!log.surviveRestore[index]) continue
          ticks.push(log.ticks[index]!)
          batches.push(log.batches[index]!)
        }
        if (ticks.length === 0) logs.delete(key)
        else logs.set(key, {
          ticks,
          batches,
          surviveRestore: ticks.map(() => true),
          head: 0,
          size: batches.reduce((size, batch) => size + batch.length, 0),
          droppedThrough: log.droppedThrough,
          base: 0,
          grave: undefined
        })
      }
    },
    hasLogs() {
      return logs.size > 0
    },
    capacity,
    _logs: logs,
    _readers: readers
  }
}
