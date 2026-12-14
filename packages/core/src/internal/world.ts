/**
 * Chunked Ordered Archetype Columnar World Engine.
 *
 * Layout:
 *
 * - Entities with the same set of component ordinals live in one `Archetype`,
 *   split into fixed-capacity `Chunk`s (`CHUNK_CAP = 4096`) ordered strictly by
 *   ascending entity id (`chunk.ids[0] < ... < chunk.ids[len - 1]`, and
 *   `chunks[k].maxId < chunks[k + 1].minId`).
 * - Each component ordinal is one of:
 *   - `COMP_TAG` (`Descriptor.Tag`): zero value storage; presence is encoded in
 *     the archetype.
 *   - `COMP_SCALAR`: one physical column per chunk. Proven-numeric columns
 *     use contiguous `Float64Array` for native `memcpy` undo, zero GC write
 *     barriers, and minimal JS heap footprint; general values use dense arrays.
 *   - `COMP_STRUCT` (`Descriptor.ConstructedComponent({ ... })` or
 *     `Descriptor.TransientComponent({ ... })`): one physical column per field
 *     (Structure-of-Arrays) with the same numeric/object specialization.
 * - Entity directory: zero `EntityRecord` objects. Dense ids (`< 2^30`) index
 *   4096-entry `Int32Array` pages (`locChunkPages`, `locRowPages`), released
 *   when empty; sparse 53-bit ids (`>= 2^30`) fall back to `sparseLoc`.
 *   Batch compaction marks `chunk.rowDirDirty` lazily (binary-searching
 *   `chunk.ids` on demand and repairing after 16 lookups).
 * - Transactions: writable batch columns lazily snapshot their chunk column
 *   into a reusable `chunk.before[c]` buffer right before the user's inner
 *   loop (warming L1/L2 cache); single-entity writes (`single()`/`get(id)`)
 *   use a flat sparse undo log so touching 1 entity never copies 4096 rows.
 *   On commit with no change reader / checkpoint / phase, zero per-element
 *   work runs.
 * - Checkpoints & exit phases snapshot touched chunks lazily (value-only
 *   checkpoints swap/copy column buffers without touching archetype structure).
 * - Run ownership uses an explicit stack so nested inspector ticks preserve
 *   outer run lifetimes cleanly.
 */
import type { Descriptor } from "../Descriptor.ts"
import * as Entity from "./modules/Entity.ts"
import { makeEntityId } from "./entity.ts"
import * as Relation from "./modules/Relation.ts"
import * as RelationErrors from "./relations.ts"
import * as Result from "../Result.ts"
import type { Schema } from "../Schema.ts"
import type { WatchFailure } from "./cells.ts"
import type { WorldCheckpointController, WorldCheckpointHost } from "./worldCheckpoints.ts"
import type { WorldDebugConfig, WorldDebugController } from "./debugWorld.ts"
import type { WorldSnapshotHost } from "./worldSnapshot.ts"
import { isProvenNumeric, isTag, structFieldNumericOf, structFieldsOf } from "./schema.ts"

/** Marks a component slot that an entity does not hold. */
export const ABSENT: unique symbol = /*#__PURE__*/ Symbol("ritmo/absent")

/** Singleton value returned for `Descriptor.Tag` components. */
export const TAG_VALUE: Readonly<Record<string, never>> = /*#__PURE__*/ Object.freeze({})

/** Maximum rows per archetype chunk (4096 rows = 32 KiB per Float64 column; cuts chunk overhead 4x at 100k–5M entities and keeps <=4k entity worlds single-chunk). */
export const CHUNK_CAP = 4096

/** Initial chunk capacity (grows by powers of two up to `CHUNK_CAP`). */
const MIN_CHUNK_CAP = 16

/** Shared read-only column returned for `Descriptor.Tag` selections in batches. */
export const TAG_COLUMN: ReadonlyArray<Readonly<Record<string, never>>> = /*#__PURE__*/ new Array(CHUNK_CAP).fill(TAG_VALUE)

/** Component storage kinds. */
export const COMP_TAG = 0
export const COMP_SCALAR = 1
export const COMP_STRUCT = 2

/** Physical column backing representations (uniform across all chunks of an archetype). */
export const REPR_F64 = 1
export const REPR_OBJ = 2

const LOC_PAGE_BITS = 12
const LOC_PAGE_SIZE = 1 << LOC_PAGE_BITS
const LOC_PAGE_MASK = LOC_PAGE_SIZE - 1
const DENSE_ID_LIMIT = 0x4000_0000 // 2^30
const INT32_ID_LIMIT = 0x8000_0000 // 2^31

/** Smallest power of two in `[MIN_CHUNK_CAP, CHUNK_CAP]` >= `needed`. */
export const nextChunkCap = (needed: number): number => {
  if (needed <= MIN_CHUNK_CAP) return MIN_CHUNK_CAP
  if (needed >= CHUNK_CAP) return CHUNK_CAP
  return 1 << (32 - Math.clz32(needed - 1))
}

/** Bucket index `0..8` for power-of-two chunk capacities `16..4096`. */
const capBucket = (cap: number): number => 27 - Math.clz32(cap)

/** Whether two values differ (`NaN` equals `NaN`). */
export const differs = (before: unknown, after: unknown): boolean =>
  before !== after && (before === before || after === after)

export interface TransactionState {
  id: number
  active: boolean
}

/**
 * One write column of a staged batch: a copy of one component's values for the rows the batch holds, which the
 * world compares with the values it last wrote to find the rows a system assigned.
 */
export interface StagedWrite {
  /** The component the column belongs to. */
  readonly ordinal: number
  /** Writes every row whose value differs from the one last written. */
  flush(): void
  /** Does the same if the column holds cells of physical column `colIdx` of `arch`. */
  flushColumn(arch: Archetype, colIdx: number): void
  /** Does the same for the row of entity `id`, if the batch holds it. */
  flushRow(id: number): void
  /** Copies the row of entity `id` from its chunk again, if the batch holds it: the cell was just written there. */
  refreshRow(id: number): void
  /** Tells a debug runtime's `watch` the rows past the batch's `count` that the system assigned in the copy. Called once, as the transaction commits. */
  reportPastCount(watch: ColumnWatch): void
}

/**
 * What a debug runtime is told about column writes the types cannot rule out.
 * A release runtime passes none, and then nothing here is called, noted, or
 * allocated.
 */
export interface ColumnWatch {
  /**
   * The run that is committing assigned `written` rows at or past the `rows`
   * rows of a batch, in a column of component `ordinal` (`field` is the
   * struct field's index, or -1); `index` is the lowest of them.
   */
  pastCount(ordinal: number, field: number, index: number, rows: number, written: number): void
  /**
   * A value that is not a number is about to be stored in a number column of
   * component `ordinal` (`field` as above), by `queries.x.write` or `update`
   * when `inRun`, by a spawn or an insert otherwise. `whole` is the value
   * given for the component: `value` itself, or the struct that holds it.
   */
  nonNumber(ordinal: number, field: number, value: unknown, whole: unknown, inRun: boolean): void
}

export interface Archetype {
  readonly id: number
  readonly key: string
  /** Canonical deterministic key derived from sorted component descriptor names (independent of registration order). */
  readonly canonicalNameKey: string
  /** Sorted component ordinals held by every entity in this archetype. */
  readonly ordinals: Int32Array
  /** 32-bit mask for ordinals 0..31. */
  readonly mask0: number
  /** Overflow 32-bit words for ordinals >= 32, or `undefined`. */
  readonly maskExtra: Uint32Array | undefined
  /** Maps component ordinal -> index in `ordinals` (`-1` if absent). */
  readonly ordToLocal: Int32Array
  /** Maps component ordinal -> starting physical column index (`-1` if absent, `-2` if Tag). */
  readonly compStartCol: Int32Array
  /** Number of physical value columns per chunk. */
  readonly colCount: number
  /** Physical column -> owning component ordinal. */
  readonly colOrdinal: Int32Array
  /** Physical column -> local component index in `ordinals`. */
  readonly colLocalComp: Int32Array
  /** Physical column -> field index (`-1` for scalar, `0..k-1` for struct field). */
  readonly colFieldIdx: Int32Array
  /** Physical column -> current backing representation across all chunks of this archetype. */
  readonly colRepr: Uint8Array
  /** Physical column -> `1` if statically proven numeric-only. */
  readonly colProvenNumeric: Uint8Array
  /** Cached single-component transition edges. */
  readonly addEdges: Map<number, Archetype>
  readonly removeEdges: Map<number, Archetype>
  /** Chunks ordered strictly by ascending entity id ranges. */
  chunks: Array<Chunk>
  /** Total live entities across all chunks of this archetype. */
  entityCount: number
  /** Bumped whenever `chunks` list or any chunk's membership changes. */
  chunkEpoch: number
}

export interface Chunk {
  readonly id: number
  readonly arch: Archetype
  len: number
  /** Current allocated capacity (power of two in `[MIN_CHUNK_CAP, CHUNK_CAP]`). */
  cap: number
  /** Entity ids in strictly ascending order; widens from Int32Array to Float64Array if an id >= 2^31. */
  ids: Int32Array | Float64Array
  wideIds: boolean
  /** Physical columns, length = `arch.colCount`. */
  cols: Array<Float64Array | Array<unknown>>
  /** Reusable pre-transaction column copies, lazily allocated on first write. */
  before: Array<Float64Array | Array<unknown> | undefined>
  /** Transaction id when column `c` was bulk-saved into `before[c]`. */
  colSavedIn: Int32Array
  /** Default added tick per local component index when `added[k]` is not materialized. */
  defaultAddedTick: Float64Array
  /** Per-local-component added tick arrays (materialized lazily when tracking or checkpointing). */
  added: Array<Float64Array | undefined>
  /** Per-local-component changed tick arrays (materialized lazily when tracking, checkpointing, or in phase). */
  changed: Array<Float64Array | undefined>
  /** Copy-on-write flag per local component for `added[k]` shared with a checkpoint mark. */
  addedShared: Uint8Array
  /** Newest checkpoint mark id that saved this chunk's values (`0` = none). */
  valueKeptIn: number
  /** Newest checkpoint mark id that saved this chunk's structure (`0` = none). */
  structKeptIn: number
  /** Active phase id when this chunk's values were saved (`0` = none). */
  phaseIn: number
  /** Structural version bumped whenever rows are inserted/removed/split in this chunk. */
  structVersion: number
  /** `false` once retired or cleared by `replaceAll`; restored to `true` on rewind. */
  live: boolean
  /** `true` after compaction/coalescing skipped writing `locRowPages` for shifted survivors. */
  rowDirDirty: boolean
  /** Random lookups served via binary search while `rowDirDirty`; repairs directory once >= 16. */
  rowDirLookups: number
}

/**
 * An append-only list of entity ids with per-tick runs (`runTicks`, `runEnds`
 * in absolute log positions) and a `head` cursor so front trims are O(1)
 * amortized and never push a tick per entity.
 */
export interface TickLog {
  readonly ids: Array<number>
  head: number
  readonly runTicks: Array<number>
  readonly runEnds: Array<number>
  runHead: number
  droppedThrough: number
  base: number
  tailPos: number
  grave: Grave | undefined
}

export interface Grave {
  readonly positions: Array<number>
  readonly ids: Array<number>
  readonly ticks: Array<number>
  end: number
}

const makeLog = (): TickLog => ({
  ids: [],
  head: 0,
  runTicks: [],
  runEnds: [],
  runHead: 0,
  droppedThrough: 0,
  base: 0,
  tailPos: 0,
  grave: undefined
})

export const appendLog = (log: TickLog, id: number, tick: number): void => {
  const nextEnd = log.tailPos + 1
  log.tailPos = nextEnd
  log.ids.push(id)
  const runLen = log.runTicks.length
  if (runLen > log.runHead && log.runTicks[runLen - 1] === tick) {
    log.runEnds[runLen - 1] = nextEnd
  } else {
    log.runTicks.push(tick)
    log.runEnds.push(nextEnd)
  }
}

const appendLogBatch = (log: TickLog, ids: ReadonlyArray<number>, count: number, tick: number): void => {
  if (count === 0) return
  const out = log.ids
  let base = out.length
  for (let i = 0; i < count; i++) out[base++] = ids[i]!
  const nextEnd = log.tailPos + count
  log.tailPos = nextEnd
  const runLen = log.runTicks.length
  if (runLen > log.runHead && log.runTicks[runLen - 1] === tick) {
    log.runEnds[runLen - 1] = nextEnd
  } else {
    log.runTicks.push(tick)
    log.runEnds.push(nextEnd)
  }
}

export const forgetLog = (log: TickLog): void => {
  log.base = log.tailPos
  log.ids.length = 0
  log.head = 0
  log.runTicks.length = 0
  log.runEnds.length = 0
  log.runHead = 0
  log.grave = undefined
}

const firstAfterPos = (log: TickLog, since: number): number => {
  let low = log.runHead
  const len = log.runTicks.length
  if (low === len) return log.tailPos
  if (log.runTicks[len - 1]! <= since) return log.tailPos
  if (log.runTicks[low]! > since) return log.base
  let high = len
  while (low < high) {
    const middle = (low + high) >>> 1
    if (log.runTicks[middle]! > since) high = middle
    else low = middle + 1
  }
  return low === log.runHead ? log.base : log.runEnds[low - 1]!
}

const tickAtPos = (log: TickLog, pos: number): number => {
  let low = log.runHead
  let high = log.runEnds.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (log.runEnds[middle]! > pos) high = middle
    else low = middle + 1
  }
  return log.runTicks[low]!
}

const compactLog = (log: TickLog): void => {
  const head = log.head
  if (head === 0) return
  if (head === log.ids.length) {
    log.ids.length = 0
    log.head = 0
    log.runTicks.length = 0
    log.runEnds.length = 0
    log.runHead = 0
    return
  }
  if (head >= 512 && head * 2 >= log.ids.length) {
    log.ids.splice(0, head)
    log.head = 0
  }
  if (log.runHead >= 64 && log.runHead * 2 >= log.runTicks.length) {
    log.runTicks.splice(0, log.runHead)
    log.runEnds.splice(0, log.runHead)
    log.runHead = 0
  }
}

const dropFront = (log: TickLog, count: number): void => {
  if (count <= 0) return
  const oldBase = log.base
  const newBase = oldBase + count
  const lastDroppedTick = tickAtPos(log, newBase - 1)
  if (lastDroppedTick > log.droppedThrough) log.droppedThrough = lastDroppedTick
  const grave = log.grave
  if (grave !== undefined) {
    let run = log.runHead
    const head = log.head
    for (let index = 0; index < count && oldBase + index < grave.end; index++) {
      const pos = oldBase + index
      while (log.runEnds[run]! <= pos) run++
      grave.positions.push(pos)
      grave.ids.push(log.ids[head + index]!)
      grave.ticks.push(log.runTicks[run]!)
    }
  }
  log.head += count
  log.base = newBase
  while (log.runHead < log.runEnds.length && log.runEnds[log.runHead]! <= newBase) log.runHead++
  compactLog(log)
}

const trimLog = (log: TickLog, boundary: number): void => {
  const after = firstAfterPos(log, boundary)
  if (after > log.base) dropFront(log, after - log.base)
}

export interface LifecycleCursor {
  readonly lastRun: number
}

const trimHeldLog = (
  log: TickLog,
  windowBoundary: number,
  readers: ReadonlySet<LifecycleCursor> | undefined,
  capacity: number
): void => {
  if (log.base === log.tailPos) return
  let boundary = windowBoundary
  if (readers !== undefined) {
    for (const reader of readers) boundary = Math.min(boundary, reader.lastRun)
  }
  trimLog(log, boundary)
  const active = log.tailPos - log.base
  if (active > capacity) dropFront(log, active - capacity)
}

export interface KeptLog {
  readonly base: number
  readonly end: number
  readonly droppedThrough: number
}

/** Sparse value-only snapshot of a chunk's modified columns and changed ticks for a checkpoint mark. */
export interface KeptChunkValues {
  readonly cols: Array<Float64Array | Array<unknown> | undefined>
  reprs: Uint8Array
  readonly changed: Array<Float64Array | null | undefined>
}

/** Full structural snapshot of a chunk for a checkpoint mark. */
export interface KeptChunkStruct {
  readonly len: number
  readonly ids: Int32Array | Float64Array
  readonly wideIds: boolean
  readonly cols: Array<Float64Array | Array<unknown>>
  readonly reprs: Uint8Array
  readonly defaultAddedTick: Float64Array
  readonly added: Array<Float64Array | undefined>
  readonly changed: Array<Float64Array | undefined>
}

export interface KeptArch {
  readonly chunks: Array<Chunk>
  readonly entityCount: number
}

export interface WorldMark {
  readonly id: number
  readonly tick: number
  readonly frameStart: number
  readonly nextEntity: number
  singleChunk: Chunk | undefined
  singleKept: KeptChunkValues | undefined
  valueChunks: Map<Chunk, KeptChunkValues> | undefined
  structChunks: Map<Chunk, KeptChunkStruct> | undefined
  archs: Map<Archetype, KeptArch> | undefined
  targets: Map<symbol, Map<number, number | undefined>> | undefined
  sources: Map<symbol, Map<number, ReadonlyArray<number> | undefined>> | undefined
  scopes: Map<symbol, ReadonlySet<number> | undefined> | undefined
  entityScopes: Map<number, symbol | undefined> | undefined
  readonly removedLogs: ReadonlyArray<KeptLog | undefined> | undefined
  readonly despawnedLog: KeptLog
}

export interface WorldRewind {
  readonly tick: number
  readonly written: ReadonlyMap<number, ReadonlySet<number>>
  readonly back: ReadonlyMap<number, ReadonlySet<number>>
  readonly gone: ReadonlyMap<number, ReadonlyMap<number, number>>
  readonly despawned: ReadonlySet<number>
  readonly removedAfter: ReadonlyArray<readonly [ordinal: number, id: number, tick: number]>
  readonly despawnedAfter: ReadonlyArray<readonly [id: number, tick: number]>
}

const emptyArray: ReadonlyArray<never> = []
const noSources: ReadonlyArray<number> = /*#__PURE__*/ Object.freeze([])

export const addTo = (map: Map<number, Set<number>>, ordinal: number, id: number): void => {
  let set = map.get(ordinal)
  if (set === undefined) {
    set = new Set()
    map.set(ordinal, set)
  }
  set.add(id)
}

export type ComponentDescriptor = Descriptor<"component", string, any>

export interface CandidateSlice {
  readonly ids: ReadonlyArray<number>
  readonly start: number
  readonly end: number
}

export interface WorldHooks {
  spawned(id: number, components: Readonly<Record<string, unknown>>): void
  despawned(id: number): void
  inserted(id: number, ordinal: number, value: unknown): void
  overwritten(id: number, ordinal: number, before: unknown, after: unknown): void
  removed(id: number, ordinal: number): void
  related(sourceId: number, relation: Relation.Relation.Any, targetId: number): void
  unrelated(sourceId: number, relation: Relation.Relation.Any): void
}

export type World = ReturnType<typeof makeWorld>

export const copyColumn = (
  src: Float64Array | Array<unknown>,
  repr: number,
  len: number,
  cap: number,
  reuse?: Float64Array | Array<unknown>
): Float64Array | Array<unknown> => {
  if (repr === REPR_F64) {
    const dst = reuse instanceof Float64Array && reuse.length === cap ? reuse : new Float64Array(cap)
    if (src instanceof Float64Array) {
      if (src.length <= cap) {
        dst.set(src)
      } else if (len <= 32) {
        for (let i = 0; i < len; i++) dst[i] = src[i]!
      } else {
        dst.set(src.subarray(0, len))
      }
    } else {
      for (let i = 0; i < len; i++) dst[i] = src[i] as number
    }
    return dst
  }
  if (src instanceof Float64Array) {
    const out: Array<unknown> = []
    for (let i = 0; i < len; i++) out.push(src[i]!)
    return out
  }
  if (repr === REPR_OBJ && reuse !== undefined && !(reuse instanceof Float64Array)) {
    for (let i = 0; i < len; i++) reuse[i] = src[i]
    if (reuse.length > len) reuse.length = len
    return reuse
  }
  return src.slice(0, len)
}


export const copyIds = (src: Int32Array | Float64Array, wide: boolean, len: number, cap: number): Int32Array | Float64Array => {
  if (wide) {
    const dst = new Float64Array(cap)
    if (src.length <= cap) dst.set(src)
    else dst.set(src.subarray(0, len))
    return dst
  }
  const dst = new Int32Array(cap)
  if (src.length <= cap) dst.set(src)
  else dst.set(src.subarray(0, len))
  return dst
}

export const getAddedTick = (chunk: Chunk, localComp: number, row: number): number => {
  const arr = chunk.added[localComp]
  return arr === undefined ? chunk.defaultAddedTick[localComp]! : arr[row]!
}

export const getChangedTick = (chunk: Chunk, localComp: number, row: number): number => {
  const ch = chunk.changed[localComp]
  if (ch !== undefined) return ch[row]!
  const ad = chunk.added[localComp]
  return ad === undefined ? chunk.defaultAddedTick[localComp]! : ad[row]!
}

/**
 * Creates a new chunked ordered archetype world for `schema`.
 */
export const makeWorld = <S extends Schema.Any>(
  schema: S,
  lifecycleCapacity: number,
  debugConfig: WorldDebugConfig | undefined = undefined,
  failedWrite: WatchFailure | undefined = undefined
) => {
  const freezesValues = debugConfig?.freezesValues === true
  let nextEntity = 1
  let liveEntityCount = 0

  // --- Component metadata ---
  const ordinals = new Map<symbol, number>()
  const descriptors: Array<ComponentDescriptor> = []
  const compKinds: Array<number> = []
  const compStructFields: Array<ReadonlyArray<string> | undefined> = []
  const compProvenNumeric: Array<boolean> = []
  const compStructFieldNumeric: Array<ReadonlyArray<boolean> | undefined> = []
  const memberCounts: Array<number> = []
  const componentVersions: Array<number> = []

  const ordinalOf = (descriptor: ComponentDescriptor): number => {
    const known = ordinals.get(descriptor.key)
    if (known !== undefined) return known
    const ordinal = descriptors.length
    ordinals.set(descriptor.key, ordinal)
    descriptors.push(descriptor)
    const fields = structFieldsOf(descriptor)
    if (isTag(descriptor)) {
      compKinds.push(COMP_TAG)
      compStructFields.push(undefined)
      compProvenNumeric.push(false)
      compStructFieldNumeric.push(undefined)
    } else if (fields !== undefined) {
      compKinds.push(COMP_STRUCT)
      compStructFields.push(fields)
      compProvenNumeric.push(false)
      compStructFieldNumeric.push(structFieldNumericOf(descriptor) ?? fields.map(() => false))
    } else {
      compKinds.push(COMP_SCALAR)
      compStructFields.push(undefined)
      compProvenNumeric.push(isProvenNumeric(descriptor))
      compStructFieldNumeric.push(undefined)
    }
    memberCounts.push(0)
    componentVersions.push(0)
    // Extend existing archetypes' ordToLocal & compStartCol if a dynamic component appeared after archetype creation.
    if (archetypes.length > 0) {
      for (let a = 0; a < archetypes.length; a++) {
        const arch = archetypes[a]!
        const nextLocal = new Int32Array(descriptors.length).fill(-1)
        nextLocal.set(arch.ordToLocal)
        const nextCol = new Int32Array(descriptors.length).fill(-1)
        nextCol.set(arch.compStartCol)
        ;(arch as { ordToLocal: Int32Array }).ordToLocal = nextLocal
        ;(arch as { compStartCol: Int32Array }).compStartCol = nextCol
      }
    }
    return ordinal
  }

  // Register all schema components up front so archetypes have stable table widths.
  const archetypes: Array<Archetype> = []
  const archetypesByKey = new Map<string, Archetype>()
  let archetypeEpoch = 0
  let structEpoch = 0
  let entitiesVersion = 0
  let timeline = 0

  for (const descriptor of Object.values(schema.components) as ReadonlyArray<ComponentDescriptor>) {
    ordinalOf(descriptor)
  }

  const nameAt = (ordinal: number): string => descriptors[ordinal]?.name ?? `component #${ordinal}`

  // --- Entity directory (zero EntityRecord objects) ---
  const locChunkPages: Array<Int32Array | undefined> = []
  const locRowPages: Array<Int32Array | undefined> = []
  const locPageCounts: Array<number> = []
  const freeLocChunkPages: Array<Int32Array> = []
  const freeLocRowPages: Array<Int32Array> = []
  const sparseLoc = new Map<number, { chunkId: number; row: number }>()

  const chunksById: Array<Chunk | undefined> = []
  const freeChunkIds: Array<number> = []
  /** Chunk ids retired while a checkpoint mark is open, freed when oldest mark passes them. */
  const retiredChunkIds = new Map<number, number>()

  const getChunkId = (id: number): number => {
    if (id < DENSE_ID_LIMIT) {
      if (id < 0) return -1
      const page = locChunkPages[id >>> LOC_PAGE_BITS]
      return page === undefined ? -1 : page[id & LOC_PAGE_MASK]!
    }
    const entry = sparseLoc.get(id)
    return entry === undefined ? -1 : entry.chunkId
  }

  /** Number of live chunks whose `locRowPages` entries are lazily deferred after compaction/coalescing. */
  let dirtyRowChunkCount = 0

  const binarySearchRow = (ids: Int32Array | Float64Array, lo: number, hi: number, target: number): number => {
    let l = lo
    let r = hi - 1
    while (l <= r) {
      const m = (l + r) >>> 1
      const v = ids[m]!
      if (v === target) return m
      if (v < target) l = m + 1
      else r = m - 1
    }
    return -1
  }

  const repairChunkRowDir = (ch: Chunk): void => {
    if (!ch.rowDirDirty) return
    const ids = ch.ids
    const len = ch.len
    let lastPageIdx = -1
    let lastRowPage: Int32Array | undefined
    for (let r = 0; r < len; r++) {
      const id = ids[r]!
      if (id < DENSE_ID_LIMIT) {
        const pIdx = id >>> LOC_PAGE_BITS
        if (pIdx !== lastPageIdx) {
          lastPageIdx = pIdx
          lastRowPage = locRowPages[pIdx]!
        }
        lastRowPage![id & LOC_PAGE_MASK] = r
      } else {
        const entry = sparseLoc.get(id)
        if (entry !== undefined) entry.row = r
      }
    }
    ch.rowDirDirty = false
    ch.rowDirLookups = 0
    dirtyRowChunkCount -= 1
  }

  const resolveDirtyRow = (ch: Chunk, id: number): number => {
    if (ch.rowDirLookups >= 16) {
      repairChunkRowDir(ch)
      if (id < DENSE_ID_LIMIT) return locRowPages[id >>> LOC_PAGE_BITS]![id & LOC_PAGE_MASK]!
      return sparseLoc.get(id)!.row
    }
    ch.rowDirLookups += 1
    return binarySearchRow(ch.ids, 0, ch.len, id)
  }

  const getRowSlow = (id: number): number => {
    if (id < DENSE_ID_LIMIT) {
      if (id < 0) return -1
      const pIdx = id >>> LOC_PAGE_BITS
      const page = locChunkPages[pIdx]
      if (page === undefined) return -1
      const slot = id & LOC_PAGE_MASK
      const cid = page[slot]!
      if (cid < 0) return -1
      const ch = chunksById[cid]!
      return ch.rowDirDirty ? resolveDirtyRow(ch, id) : locRowPages[pIdx]![slot]!
    }
    const entry = sparseLoc.get(id)
    if (entry === undefined) return -1
    if (dirtyRowChunkCount === 0) return entry.row
    const ch = chunksById[entry.chunkId]!
    return ch.rowDirDirty ? resolveDirtyRow(ch, id) : entry.row
  }

  const getRow = (id: number): number => {
    if (dirtyRowChunkCount === 0 && id >= 0 && id < DENSE_ID_LIMIT) {
      const pIdx = id >>> LOC_PAGE_BITS
      const page = locChunkPages[pIdx]
      if (page === undefined) return -1
      const slot = id & LOC_PAGE_MASK
      return page[slot]! < 0 ? -1 : locRowPages[pIdx]![slot]!
    }
    return getRowSlow(id)
  }

  const chunkOfSlow = (id: number): Chunk | undefined => {
    const cid = getChunkId(id)
    return cid < 0 ? undefined : chunksById[cid]
  }

  const chunkOf = (id: number): Chunk | undefined => {
    if (id >= 0 && id < DENSE_ID_LIMIT) {
      const page = locChunkPages[id >>> LOC_PAGE_BITS]
      if (page === undefined) return undefined
      const cid = page[id & LOC_PAGE_MASK]!
      return cid < 0 ? undefined : chunksById[cid]
    }
    return chunkOfSlow(id)
  }

  const isLive = (id: number): boolean => getChunkId(id) >= 0

  const setLoc = (id: number, chunkId: number, row: number): void => {
    if (id < DENSE_ID_LIMIT) {
      const pIdx = id >>> LOC_PAGE_BITS
      let cPage = locChunkPages[pIdx]
      let rPage = locRowPages[pIdx]
      if (cPage === undefined) {
        cPage = freeLocChunkPages.length > 0 ? freeLocChunkPages.pop()! : new Int32Array(LOC_PAGE_SIZE).fill(-1)
        rPage = freeLocRowPages.length > 0 ? freeLocRowPages.pop()! : new Int32Array(LOC_PAGE_SIZE)
        while (locChunkPages.length < pIdx) {
          locChunkPages.push(undefined)
          locRowPages.push(undefined)
          locPageCounts.push(0)
        }
        locChunkPages[pIdx] = cPage
        locRowPages[pIdx] = rPage
        locPageCounts[pIdx] = 0
      }
      const slot = id & LOC_PAGE_MASK
      if (cPage[slot] === -1) {
        locPageCounts[pIdx] = locPageCounts[pIdx]! + 1
        liveEntityCount += 1
      }
      cPage[slot] = chunkId
      rPage![slot] = row
      return
    }
    const prev = sparseLoc.get(id)
    if (prev === undefined) {
      liveEntityCount += 1
      sparseLoc.set(id, { chunkId, row })
    } else {
      prev.chunkId = chunkId
      prev.row = row
    }
  }

  const updateLocRow = (id: number, chunkId: number, row: number): void => {
    if (id < DENSE_ID_LIMIT) {
      const pIdx = id >>> LOC_PAGE_BITS
      const slot = id & LOC_PAGE_MASK
      locChunkPages[pIdx]![slot] = chunkId
      locRowPages[pIdx]![slot] = row
      return
    }
    const entry = sparseLoc.get(id)!
    entry.chunkId = chunkId
    entry.row = row
  }

  const clearLoc = (id: number): void => {
    if (id < DENSE_ID_LIMIT) {
      const pIdx = id >>> LOC_PAGE_BITS
      const cPage = locChunkPages[pIdx]
      if (cPage === undefined) return
      const slot = id & LOC_PAGE_MASK
      if (cPage[slot] === -1) return
      cPage[slot] = -1
      liveEntityCount -= 1
      const next = locPageCounts[pIdx]! - 1
      locPageCounts[pIdx] = next
      if (next === 0) {
        const rPage = locRowPages[pIdx]!
        locChunkPages[pIdx] = undefined
        locRowPages[pIdx] = undefined
        if (freeLocChunkPages.length < 32) {
          freeLocChunkPages.push(cPage)
          freeLocRowPages.push(rPage)
        }
      }
      return
    }
    if (sparseLoc.delete(id)) liveEntityCount -= 1
  }

  // --- Archetypes & Chunks ---
  const makeArchetypeKey = (ords: ReadonlyArray<number>): string => {
    if (ords.length === 0) return ""
    if (ords.length === 1) return `${ords[0]}`
    if (ords.length === 2) return `${ords[0]},${ords[1]}`
    if (ords.length === 3) return `${ords[0]},${ords[1]},${ords[2]}`
    if (ords.length === 4) return `${ords[0]},${ords[1]},${ords[2]},${ords[3]}`
    return ords.join(",")
  }

  const getOrCreateArchetype = (sortedOrds: ReadonlyArray<number>): Archetype => {
    const key = makeArchetypeKey(sortedOrds)
    const existing = archetypesByKey.get(key)
    if (existing !== undefined) return existing

    const numComps = descriptors.length
    const ordinalsArr = new Int32Array(sortedOrds.length)
    const ordToLocal = new Int32Array(numComps).fill(-1)
    const compStartCol = new Int32Array(numComps).fill(-1)
    let mask0 = 0
    let maxExtraWord = -1
    let colCount = 0

    for (let i = 0; i < sortedOrds.length; i++) {
      const ord = sortedOrds[i]!
      ordinalsArr[i] = ord
      ordToLocal[ord] = i
      if (ord < 32) {
        mask0 |= 1 << ord
      } else {
        const w = (ord >>> 5) - 1
        if (w > maxExtraWord) maxExtraWord = w
      }
      const kind = compKinds[ord]!
      if (kind === COMP_TAG) {
        compStartCol[ord] = -2
      } else if (kind === COMP_SCALAR) {
        compStartCol[ord] = colCount
        colCount += 1
      } else {
        compStartCol[ord] = colCount
        colCount += compStructFields[ord]!.length
      }
    }

    let maskExtra: Uint32Array | undefined
    if (maxExtraWord >= 0) {
      maskExtra = new Uint32Array(maxExtraWord + 1)
      for (let i = 0; i < sortedOrds.length; i++) {
        const ord = sortedOrds[i]!
        if (ord >= 32) {
          const w = (ord >>> 5) - 1
          maskExtra[w] = maskExtra[w]! | (1 << (ord & 31))
        }
      }
    }

    const colOrdinal = new Int32Array(colCount)
    const colLocalComp = new Int32Array(colCount)
    const colFieldIdx = new Int32Array(colCount)
    const colRepr = new Uint8Array(colCount)
    const colProvenNumeric = new Uint8Array(colCount)
    let c = 0
    for (let i = 0; i < sortedOrds.length; i++) {
      const ord = sortedOrds[i]!
      const kind = compKinds[ord]!
      if (kind === COMP_SCALAR) {
        const numeric = compProvenNumeric[ord]!
        colOrdinal[c] = ord
        colLocalComp[c] = i
        colFieldIdx[c] = -1
        colRepr[c] = numeric ? REPR_F64 : REPR_OBJ
        colProvenNumeric[c] = numeric ? 1 : 0
        c += 1
      } else if (kind === COMP_STRUCT) {
        const fields = compStructFields[ord]!
        const numFlags = compStructFieldNumeric[ord]!
        for (let f = 0; f < fields.length; f++) {
          const numeric = numFlags[f]!
          colOrdinal[c] = ord
          colLocalComp[c] = i
          colFieldIdx[c] = f
          colRepr[c] = numeric ? REPR_F64 : REPR_OBJ
          colProvenNumeric[c] = numeric ? 1 : 0
          c += 1
        }
      }
    }

    const nameList = new Array<string>(sortedOrds.length)
    for (let i = 0; i < sortedOrds.length; i++) nameList[i] = descriptors[sortedOrds[i]!]!.name
    nameList.sort()
    const canonicalNameKey = nameList.join("\0")

    const arch: Archetype = {
      id: archetypes.length,
      key,
      canonicalNameKey,
      ordinals: ordinalsArr,
      mask0,
      maskExtra,
      ordToLocal,
      compStartCol,
      colCount,
      colOrdinal,
      colLocalComp,
      colFieldIdx,
      colRepr,
      colProvenNumeric,
      addEdges: new Map(),
      removeEdges: new Map(),
      chunks: [],
      entityCount: 0,
      chunkEpoch: 0
    }
    archetypes.push(arch)
    archetypesByKey.set(key, arch)
    archetypeEpoch += 1
    return arch
  }

  const emptyArchetype = getOrCreateArchetype([])

  const archetypeAddOrdinal = (arch: Archetype, ord: number): Archetype => {
    if (arch.ordToLocal[ord] !== -1) return arch
    const cached = arch.addEdges.get(ord)
    if (cached !== undefined) return cached
    const old = arch.ordinals
    const next = new Array<number>(old.length + 1)
    let i = 0
    while (i < old.length && old[i]! < ord) {
      next[i] = old[i]!
      i++
    }
    next[i] = ord
    while (i < old.length) {
      next[i + 1] = old[i]!
      i++
    }
    const target = getOrCreateArchetype(next)
    arch.addEdges.set(ord, target)
    target.removeEdges.set(ord, arch)
    return target
  }

  const archetypeRemoveOrdinal = (arch: Archetype, ord: number): Archetype => {
    const local = arch.ordToLocal[ord]
    if (local === -1) return arch
    const cached = arch.removeEdges.get(ord)
    if (cached !== undefined) return cached
    const old = arch.ordinals
    const next = new Array<number>(old.length - 1)
    for (let i = 0; i < local!; i++) next[i] = old[i]!
    for (let i = local! + 1; i < old.length; i++) next[i - 1] = old[i]!
    const target = getOrCreateArchetype(next)
    arch.removeEdges.set(ord, target)
    target.addEdges.set(ord, arch)
    return target
  }

  const spareF64ByCap: Array<Array<Float64Array>> = [[], [], [], [], [], [], [], [], []]
  const spareArrCols: Array<Array<unknown>> = []

  const popF64 = (cap: number): Float64Array => {
    const bucket = spareF64ByCap[capBucket(cap)]!
    return bucket.length > 0 ? bucket.pop()! : new Float64Array(cap)
  }

  const pushF64 = (col: Float64Array): void => {
    const bucket = spareF64ByCap[capBucket(col.length)]
    if (bucket !== undefined && bucket.length < 32) bucket.push(col)
  }

  const allocChunk = (arch: Archetype, wideIds = false, initialCap = MIN_CHUNK_CAP): Chunk => {
    const cap = arch.chunks.length > 0 && initialCap < CHUNK_CAP ? CHUNK_CAP : nextChunkCap(initialCap)
    const id = freeChunkIds.length > 0 ? freeChunkIds.pop()! : chunksById.length
    const colCount = arch.colCount
    const cols = new Array<Float64Array | Array<unknown>>(colCount)
    const reprs = arch.colRepr
    for (let c = 0; c < colCount; c++) {
      cols[c] = reprs[c] === REPR_F64 ? popF64(cap) : []
    }
    const localCompCount = arch.ordinals.length
    const chunk: Chunk = {
      id,
      arch,
      len: 0,
      cap,
      ids: wideIds ? new Float64Array(cap) : new Int32Array(cap),
      wideIds,
      cols,
      before: new Array(colCount),
      colSavedIn: new Int32Array(colCount),
      defaultAddedTick: new Float64Array(localCompCount),
      added: new Array(localCompCount),
      changed: new Array(localCompCount),
      addedShared: new Uint8Array(localCompCount),
      valueKeptIn: 0,
      structKeptIn: 0,
      phaseIn: 0,
      structVersion: 0,
      live: true,
      rowDirDirty: false,
      rowDirLookups: 0
    }
    chunksById[id] = chunk
    return chunk
  }

  const growChunk = (chunk: Chunk, needed: number): void => {
    const targetCap = nextChunkCap(needed)
    if (targetCap <= chunk.cap) return
    const len = chunk.len
    if (chunk.wideIds) {
      const nextIds = new Float64Array(targetCap)
      nextIds.set(chunk.ids)
      chunk.ids = nextIds
    } else {
      const nextIds = new Int32Array(targetCap)
      nextIds.set(chunk.ids)
      chunk.ids = nextIds
    }
    const arch = chunk.arch
    const reprs = arch.colRepr
    for (let c = 0; c < arch.colCount; c++) {
      if (reprs[c] === REPR_F64) {
        const oldCol = chunk.cols[c] as Float64Array
        const nextCol = popF64(targetCap)
        nextCol.set(oldCol)
        chunk.cols[c] = nextCol
        pushF64(oldCol)
        const oldBefore = chunk.before[c] as Float64Array | undefined
        if (oldBefore !== undefined) {
          pushF64(oldBefore)
          chunk.before[c] = undefined
        }
      }
    }
    for (let k = 0; k < arch.ordinals.length; k++) {
      const ad = chunk.added[k]
      if (ad !== undefined) {
        const nextAd = new Float64Array(targetCap)
        nextAd.set(ad.subarray(0, len))
        chunk.added[k] = nextAd
        chunk.addedShared[k] = 0
      }
      const ch = chunk.changed[k]
      if (ch !== undefined) {
        const nextCh = new Float64Array(targetCap)
        nextCh.set(ch.subarray(0, len))
        chunk.changed[k] = nextCh
      }
    }
    chunk.cap = targetCap
  }

  const retireChunk = (chunk: Chunk): void => {
    chunk.live = false
    if (chunk.rowDirDirty) {
      chunk.rowDirDirty = false
      chunk.rowDirLookups = 0
      dirtyRowChunkCount -= 1
    }
    chunksById[chunk.id] = undefined
    if (newestMark === undefined) {
      freeChunkIds.push(chunk.id)
      const reprs = chunk.arch.colRepr
      for (let c = 0; c < reprs.length; c++) {
        if (reprs[c] === REPR_F64) {
          const col = chunk.cols[c] as Float64Array | undefined
          if (col !== undefined) pushF64(col)
          const bef = chunk.before[c] as Float64Array | undefined
          if (bef !== undefined) {
            pushF64(bef)
            chunk.before[c] = undefined
          }
        }
      }
    } else {
      retiredChunkIds.set(chunk.id, newestMark.id)
    }
  }

  const widenChunkIds = (chunk: Chunk): void => {
    if (chunk.wideIds) return
    const old = chunk.ids as Int32Array
    const next = new Float64Array(chunk.cap)
    for (let i = 0; i < chunk.len; i++) next[i] = old[i]!
    chunk.ids = next
    chunk.wideIds = true
  }

  // --- Lifecycle ticks & logs ---
  let tick = 0
  const changedLogs: Array<TickLog | undefined> = []
  const changedLogFrom: Array<number | undefined> = []
  let anyChangedLog = false
  let anyRemovedLog = false
  const removedLogs: Array<TickLog | undefined> = []
  const despawnedLog = makeLog()
  const removedReaders: Array<Set<LifecycleCursor> | undefined> = []
  const despawnedReaders = new Set<LifecycleCursor>()
  let replacedAt = 0
  let recording = true
  let retainedAfter = 0
  let frameStart = 0

  const logFor = (logs: Array<TickLog | undefined>, ordinal: number, isRemoved: boolean): TickLog => {
    let log = logs[ordinal]
    if (log === undefined) {
      log = makeLog()
      logs[ordinal] = log
      if (isRemoved) anyRemovedLog = true
      else anyChangedLog = true
    }
    return log
  }

  const ensureAddedArray = (chunk: Chunk, localComp: number): Float64Array => {
    let arr = chunk.added[localComp]
    if (arr === undefined) {
      arr = new Float64Array(chunk.cap)
      const def = chunk.defaultAddedTick[localComp]!
      if (def !== 0 && chunk.len > 0) arr.fill(def, 0, chunk.len)
      chunk.added[localComp] = arr
      chunk.addedShared[localComp] = 0
    } else if (chunk.addedShared[localComp] === 1) {
      arr = new Float64Array(chunk.cap)
      arr.set(chunk.added[localComp]!.subarray(0, chunk.len))
      chunk.added[localComp] = arr
      chunk.addedShared[localComp] = 0
    }
    return arr
  }

  const ensureChangedArray = (chunk: Chunk, localComp: number): Float64Array => {
    let arr = chunk.changed[localComp]
    if (arr === undefined) {
      anyChangedArray = true
      const added = chunk.added[localComp]
      if (added !== undefined) {
        arr = new Float64Array(chunk.cap)
        arr.set(added.subarray(0, chunk.len))
      } else {
        arr = new Float64Array(chunk.cap)
        const def = chunk.defaultAddedTick[localComp]!
        if (def !== 0 && chunk.len > 0) arr.fill(def, 0, chunk.len)
      }
      chunk.changed[localComp] = arr
    }
    return arr
  }

  const setAddedTick = (chunk: Chunk, localComp: number, row: number, t: number): void => {
    const ord = chunk.arch.ordinals[localComp]!
    const existing = chunk.added[localComp]
    if (existing !== undefined) {
      if (chunk.addedShared[localComp] === 1) {
        const copy = existing.slice()
        chunk.added[localComp] = copy
        chunk.addedShared[localComp] = 0
        copy[row] = t
      } else {
        existing[row] = t
      }
    } else if (chunk.len <= 1 || chunk.defaultAddedTick[localComp] === t) {
      chunk.defaultAddedTick[localComp] = t
    } else if (changedLogFrom[ord] !== undefined || newestMark !== undefined || inPhase) {
      const arr = ensureAddedArray(chunk, localComp)
      arr[row] = t
    } else {
      chunk.defaultAddedTick[localComp] = t
    }
    const ch = chunk.changed[localComp]
    if (ch !== undefined) ch[row] = t
  }

  const stampChangedRow = (chunk: Chunk, localComp: number, row: number): void => {
    const ord = chunk.arch.ordinals[localComp]!
    const logged = changedLogFrom[ord] !== undefined
    if (!logged && newestMark === undefined && !inPhase && chunk.changed[localComp] === undefined) return
    const ch = ensureChangedArray(chunk, localComp)
    if (ch[row] === tick) return
    ch[row] = tick
    if (logged) appendLog(logFor(changedLogs, ord, false), chunk.ids[row]!, tick)
  }

  // --- Relations & Scopes ---
  const relationTargets = new Map<symbol, Map<number, number>>()
  const relatedSources = new Map<symbol, Map<number, Array<number>>>()
  const relationVersions = new Map<symbol, number>()
  const relationDefinitions = Object.values(schema.relations) as ReadonlyArray<Relation.Relation.Any>
  let activeRelations = 0
  const scopeByEntity = new Map<number, symbol>()
  const scopeMembers = new Map<symbol, Set<number>>()

  let hooks: WorldHooks | undefined
  let droppedEdge: ((sourceId: number, relation: Relation.Relation.Any, targetId: number) => void) | undefined
  let hookDepth = 0

  const bumpRelation = (key: symbol): void => {
    relationVersions.set(key, (relationVersions.get(key) ?? 0) + 1)
  }

  // --- Run ownership stack (fixes nested inspector ticks with zero array ops at depth 1!) ---
  let nextRunSerial = 1
  const runStack: Array<number> = []
  const invocation = { serial: 0, depth: 0 }

  const beginRun = (): number => {
    const serial = nextRunSerial++
    if (invocation.depth === 0) {
      invocation.serial = serial
      invocation.depth = 1
      return serial
    }
    if (invocation.depth === 1) runStack.push(invocation.serial)
    runStack.push(serial)
    invocation.serial = serial
    invocation.depth = runStack.length
    return serial
  }

  const endRun = (): void => {
    if (invocation.depth === 1) {
      invocation.depth = 0
      invocation.serial = 0
      return
    }
    runStack.pop()
    const d = runStack.length
    invocation.depth = d
    if (d === 1) {
      invocation.serial = runStack.pop()!
    } else {
      invocation.serial = d > 0 ? runStack[d - 1]! : 0
    }
  }

  const isRunActive = (serial: number): boolean => {
    if (serial === 0) return false
    if (invocation.serial === serial) return true
    for (let i = runStack.length - 1; i >= 0; i--) {
      if (runStack[i] === serial) return true
    }
    return false
  }

  // --- Transactions (chunk-column bulk undo + sparse single-row undo) ---
  let transaction = 0
  let inTransaction = false
  const transactionState: TransactionState = { id: 0, active: false }

  const dirtyChunks: Array<Chunk> = []
  const dirtyCols: Array<number> = []
  let dirtyColCount = 0

  // Sparse single-row write log for `single()` / `get(id)` / `setRaw()` writes.
  const sparseChunks: Array<Chunk> = []
  const sparseCols: Array<number> = []
  const sparseRows: Array<number> = []
  const sparseOlds: Array<unknown> = []
  let sparseCount = 0

  // Write columns of staged batches. A filtered or relation query hands a system copies of the rows it matched, and
  // the system writes into a copy with plain index assignment, which nothing observes. So every copy is compared
  // with what it last wrote, before anything else reads or writes the same component and at commit. A system may
  // keep a column for its whole run, so a column stays here until its transaction ends: dropping it after one
  // flush would lose every later write to it.
  const stagedWrites: Array<StagedWrite> = []
  // The same columns by component ordinal, so a flush for one component walks no column of another.
  const stagedByOrdinal: Array<Array<StagedWrite> | undefined> = []

  const registerStagedWrite = (write: StagedWrite): void => {
    stagedWrites.push(write)
    const ofOrdinal = stagedByOrdinal[write.ordinal]
    if (ofOrdinal === undefined) stagedByOrdinal[write.ordinal] = [write]
    else ofOrdinal.push(write)
  }

  /** Forgets every staged column, written or not: the transaction ended. */
  const dropStagedWrites = (): void => {
    for (let i = 0; i < stagedWrites.length; i++) stagedByOrdinal[stagedWrites[i]!.ordinal]!.length = 0
    stagedWrites.length = 0
  }

  /** Writes every staged row that differs. For code about to read columns of any component. */
  const flushStagedWrites = (): void => {
    for (let i = 0; i < stagedWrites.length; i++) stagedWrites[i]!.flush()
  }

  /** Writes the staged rows of one component that differ. For code about to read that component's columns. */
  const flushStagedComponent = (ordinal: number): void => {
    const ofOrdinal = stagedByOrdinal[ordinal]
    if (ofOrdinal === undefined) return
    for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.flush()
  }

  /**
   * Writes the staged rows of one physical column of one archetype that differ. For code about to copy that column's
   * cells for a staged batch: the other columns of the component (the other fields of a struct, and every column of
   * the other archetypes) hold none of those cells, and comparing them at every copy would make a batch of F
   * fields, or a query over F archetypes, compare F times F columns.
   */
  const flushStagedColumn = (ordinal: number, arch: Archetype, colIdx: number): void => {
    const ofOrdinal = stagedByOrdinal[ordinal]
    if (ofOrdinal === undefined) return
    for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.flushColumn(arch, colIdx)
  }

  /** Writes the staged value of one component of one entity, if it differs. For code about to read or write that cell. */
  const flushStagedRow = (ordinal: number, id: number): void => {
    const ofOrdinal = stagedByOrdinal[ordinal]
    if (ofOrdinal === undefined) return
    for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.flushRow(id)
  }

  /**
   * Shows the staged copies of one component of one entity the value just written to that cell by other means
   * (`queries.x.write`, `update`, `setRaw`, ...), after `flushStagedRow` and the write. Without it a held column
   * would still read the older value, and assigning that older value again would not differ from the copy, so the
   * assignment, the last write of the run, would be dropped.
   */
  const refreshStagedRow = (ordinal: number, id: number): void => {
    const ofOrdinal = stagedByOrdinal[ordinal]
    if (ofOrdinal === undefined) return
    for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.refreshRow(id)
  }

  const replaySparseIntoBefore = (chunk: Chunk, colIdx: number, before: Float64Array | Array<unknown>): void => {
    for (let i = sparseCount - 1; i >= 0; i--) {
      if (sparseChunks[i] === chunk && sparseCols[i] === colIdx) {
        ;(before as Array<unknown>)[sparseRows[i]!] = sparseOlds[i]
      }
    }
  }

  let anyChangedArray = false
  let dirtyHasObj = false

  /** Monomorphic Float64 column snapshot: exact `chunk.cap` C++ memcpy, zero `.subarray()` allocation. */
  const saveF64Column = (chunk: Chunk, colIdx: number): void => {
    const tx = transaction
    if (chunk.colSavedIn[colIdx] === tx) return
    chunk.colSavedIn[colIdx] = tx
    const src = chunk.cols[colIdx] as Float64Array
    let dst = chunk.before[colIdx] as Float64Array | undefined
    if (dst === undefined) chunk.before[colIdx] = dst = popF64(chunk.cap)
    dst.set(src)
    if (sparseCount > 0) replaySparseIntoBefore(chunk, colIdx, dst)
    dirtyChunks[dirtyColCount] = chunk
    dirtyCols[dirtyColCount] = colIdx
    dirtyColCount += 1
  }

  /** Lazily snapshots one physical column of `chunk` before a batch mutates it. */
  const saveChunkColumn = (chunk: Chunk, colIdx: number): void => {
    if (chunk.arch.colRepr[colIdx] === REPR_F64) {
      saveF64Column(chunk, colIdx)
      return
    }
    const tx = transaction
    if (chunk.colSavedIn[colIdx] === tx) return
    chunk.colSavedIn[colIdx] = tx
    const src = chunk.cols[colIdx] as Array<unknown>
    const len = chunk.len
    let before = chunk.before[colIdx] as Array<unknown> | undefined
    if (before === undefined) {
      before = src.slice(0, len)
      chunk.before[colIdx] = before
    } else {
      for (let i = 0; i < len; i++) before[i] = src[i]
      if (before.length > len) before.length = len
    }
    if (sparseCount > 0) replaySparseIntoBefore(chunk, colIdx, before)
    dirtyChunks[dirtyColCount] = chunk
    dirtyCols[dirtyColCount] = colIdx
    dirtyColCount += 1
    dirtyHasObj = true
  }

  // --- Optional debug controller (undefined in release builds) ---
  const debugCtrl: WorldDebugController | undefined = debugConfig === undefined
    ? undefined
    : debugConfig.attach({
        compKinds,
        compProvenNumeric,
        compStructFieldNumeric,
        compStructFields,
        stagedWrites,
        dirtyChunks,
        dirtyCols,
        getDirtyColCount: () => dirtyColCount,
        getTransaction: () => transaction,
        getStructEpoch: () => structEpoch,
        saveChunkColumn
      })
  const saveGenericColumn = debugCtrl === undefined ? saveChunkColumn : debugCtrl.saveGenericColumn
  const freezeValue = debugCtrl?.freeze

  /** Single-row write to one physical column inside or outside a transaction. */
  const writePhysicalCell = (chunk: Chunk, colIdx: number, row: number, value: unknown): void => {
    const arch = chunk.arch
    const col = chunk.cols[colIdx]!
    if (!inTransaction) {
      if (newestMark !== undefined) cp!.keepChunkColumnValue(chunk, colIdx, false)
      const old = col[row]
      ;(col as Array<unknown>)[row] = value
      if (differs(old, value)) stampChangedRow(chunk, arch.colLocalComp[colIdx]!, row)
      return
    }
    if (chunk.colSavedIn[colIdx] !== transaction) {
      const old = col[row]
      sparseChunks[sparseCount] = chunk
      sparseCols[sparseCount] = colIdx
      sparseRows[sparseCount] = row
      sparseOlds[sparseCount] = old
      sparseCount += 1
    }
    ;(col as Array<unknown>)[row] = value
  }

  const readChunkValue = (chunk: Chunk, row: number, ordinal: number): unknown => {
    const kind = compKinds[ordinal]!
    if (kind === COMP_TAG) return TAG_VALUE
    const startCol = chunk.arch.compStartCol[ordinal]!
    if (kind === COMP_SCALAR) return chunk.cols[startCol]![row]
    const fields = compStructFields[ordinal]!
    const out: Record<string, unknown> = {}
    for (let f = 0; f < fields.length; f++) {
      out[fields[f]!] = chunk.cols[startCol + f]![row]
    }
    return out
  }

  const writeChunkValueInTx = (chunk: Chunk, row: number, ordinal: number, value: unknown): void => {
    if (freezesValues) {
      freezeValue!(value)
      debugCtrl!.watchNumberWrite(ordinal, value, true)
    }
    const kind = compKinds[ordinal]!
    if (kind === COMP_TAG) return
    const startCol = chunk.arch.compStartCol[ordinal]!
    if (kind === COMP_SCALAR) {
      writePhysicalCell(chunk, startCol, row, value)
      return
    }
    const fields = compStructFields[ordinal]!
    const rec = value as Record<string, unknown>
    for (let f = 0; f < fields.length; f++) {
      writePhysicalCell(chunk, startCol + f, row, rec[fields[f]!])
    }
  }

  // --- Exit phases ---
  let phase = 0
  let inPhase = false
  const phaseChunks: Array<Chunk> = []
  const phaseColSnapshots: Array<Array<Float64Array | Array<unknown>>> = []
  const phaseReprSnapshots: Array<Uint8Array> = []
  const phaseChangedSnapshots: Array<Array<Float64Array | undefined>> = []

  const savePhaseChunkFromTx = (chunk: Chunk): void => {
    if (chunk.phaseIn === phase) return
    chunk.phaseIn = phase
    const arch = chunk.arch
    const colCount = arch.colCount
    const len = chunk.len
    const cap = chunk.cap
    const tx = transaction
    const colsSnap = new Array<Float64Array | Array<unknown>>(colCount)
    for (let c = 0; c < colCount; c++) {
      const src = chunk.colSavedIn[c] === tx && chunk.before[c] !== undefined ? chunk.before[c]! : chunk.cols[c]!
      colsSnap[c] = copyColumn(src, arch.colRepr[c]!, len, cap)
    }
    if (sparseCount > 0) {
      for (let i = sparseCount - 1; i >= 0; i--) {
        if (sparseChunks[i] === chunk) {
          const c = sparseCols[i]!
          if (chunk.colSavedIn[c] !== tx) {
            ;(colsSnap[c] as Array<unknown>)[sparseRows[i]!] = sparseOlds[i]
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
    phaseReprSnapshots.push(arch.colRepr.slice())
    phaseChangedSnapshots.push(chSnap)
  }

  let phaseReservationStart = nextEntity
  const beginPhase = (): void => {
    phaseReservationStart = nextEntity
    phase += 1
    inPhase = true
  }

  const clearPhase = (): void => {
    inPhase = false
    phaseChunks.length = 0
    phaseColSnapshots.length = 0
    phaseReprSnapshots.length = 0
    phaseChangedSnapshots.length = 0
  }

  const rollbackPhase = (): void => {
    nextEntity = phaseReservationStart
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
        else ensureChangedArray(chunk, k).set(saved)
      }
    }
    clearPhase()
    timeline += 1
  }

  // --- Checkpoints (attached lazily when `Checkpoint.make` is used) ---
  let newestMark: WorldMark | undefined
  let cp: WorldCheckpointController | undefined

  // --- Transaction lifecycle ---
  let exhausted: object | undefined
  let reservationStart = nextEntity

  const allocateEntity = (): Entity.EntityId<any> => {
    if (nextEntity >= Number.MAX_SAFE_INTEGER) {
      throw (exhausted ??= Object.freeze({ _tag: "EntityIdExhausted" }))
    }
    const id = makeEntityId(nextEntity)
    nextEntity += 1
    return id
  }

  const beginTransaction = (): void => {
    transaction += 1
    reservationStart = nextEntity
    inTransaction = true
    transactionState.id = transaction
    transactionState.active = true
  }

  const commitTransaction = (): void => {
    if (stagedWrites.length > 0) {
      flushStagedWrites()
      dropStagedWrites()
    }
    inTransaction = false
    transactionState.active = false
    const hasMark = newestMark !== undefined
    const trackingPhase = inPhase

    if (dirtyColCount > 0) {
      // O(1) ultra-fast commit for pure F64 steady-state ticks with no checkpoints, phases, debug freeze, or change logs!
      if (!hasMark && !trackingPhase && !freezesValues && !anyChangedLog && !anyChangedArray && !dirtyHasObj) {
        dirtyColCount = 0
      } else {
        const now = tick
        for (let d = 0; d < dirtyColCount; d++) {
          const chunk = dirtyChunks[d]!
          const c = dirtyCols[d]!
          const arch = chunk.arch
          const repr = arch.colRepr[c]!
          const ord = arch.colOrdinal[c]!
          const localComp = arch.colLocalComp[c]!
          const col = chunk.cols[c]!
          const before = chunk.before[c]!
          if (trackingPhase && chunk.phaseIn !== phase) savePhaseChunkFromTx(chunk)
          if (hasMark) cp!.keepChunkColumnValue(chunk, c, true)
          const len = chunk.len
          if (freezesValues && repr === REPR_OBJ) {
            for (let i = 0; i < len; i++) {
              const after = col[i]
              if (after !== before[i]) freezeValue!(after)
            }
          }
          const logged = changedLogFrom[ord] !== undefined
          if (logged || trackingPhase || chunk.changed[localComp] !== undefined) {
            const changed = ensureChangedArray(chunk, localComp)
            const log = logged ? logFor(changedLogs, ord, false) : undefined
            const ids = chunk.ids
            if (repr === REPR_F64) {
              const a = before as Float64Array
              const b = col as Float64Array
              for (let i = 0; i < len; i++) {
                const va = a[i]!
                const vb = b[i]!
                if (va !== vb && (va === va || vb === vb)) {
                  if (changed[i] !== now) {
                    changed[i] = now
                    if (log !== undefined) appendLog(log, ids[i]!, now)
                  }
                }
              }
            } else {
              const a = before as Array<unknown>
              const b = col as Array<unknown>
              const clearA = repr === REPR_OBJ && chunk.before[c] === a
              if (log !== undefined) {
                for (let i = 0; i < len; i++) {
                  const va = a[i]
                  const vb = b[i]
                  if (clearA) a[i] = undefined
                  if (va !== vb && (va === va || vb === vb)) {
                    if (changed[i] !== now) {
                      changed[i] = now
                      appendLog(log, ids[i]!, now)
                    }
                  }
                }
              } else {
                for (let i = 0; i < len; i++) {
                  const va = a[i]
                  const vb = b[i]
                  if (clearA) a[i] = undefined
                  if (va !== vb && (va === va || vb === vb)) {
                    changed[i] = now
                  }
                }
              }
            }
          } else if (repr === REPR_OBJ && chunk.before[c] !== undefined) {
            ;(chunk.before[c] as Array<unknown>).fill(undefined, 0, len)
          }
        }
        dirtyColCount = 0
        dirtyHasObj = false
      }
    }

    if (sparseCount > 0) {
      const tx = transaction
      for (let i = 0; i < sparseCount; i++) {
        const chunk = sparseChunks[i]!
        const c = sparseCols[i]!
        if (chunk.colSavedIn[c] === tx) continue
        const row = sparseRows[i]!
        if (sparseCount > 1) {
          let dup = false
          for (let j = 0; j < i; j++) {
            if (sparseChunks[j] === chunk && sparseCols[j] === c && sparseRows[j] === row) {
              dup = true
              break
            }
          }
          if (dup) continue
        }
        if (trackingPhase && chunk.phaseIn !== phase) savePhaseChunkFromTx(chunk)
        if (hasMark) cp!.keepChunkColumnValue(chunk, c, true)
        const before = sparseOlds[i]
        const after = chunk.cols[c]![row]
        if (differs(before, after)) {
          stampChangedRow(chunk, chunk.arch.colLocalComp[c]!, row)
        }
      }
      for (let i = 0; i < sparseCount; i++) sparseOlds[i] = undefined
      sparseCount = 0
    }
  }

  const rollbackTransaction = (): void => {
    // The copies are dropped unwritten; what earlier flushes wrote is undone below with every other write.
    if (stagedWrites.length > 0) dropStagedWrites()
    nextEntity = reservationStart
    exhausted = undefined
    inTransaction = false
    transactionState.active = false
    const tx = transaction
    if (dirtyColCount > 0) {
      for (let d = 0; d < dirtyColCount; d++) {
        const chunk = dirtyChunks[d]!
        const c = dirtyCols[d]!
        // O(1) swap `cols[c]` and `before[c]`!
        const saved = chunk.before[c]!
        chunk.before[c] = chunk.cols[c]!
        chunk.cols[c] = saved
        chunk.colSavedIn[c] = 0
      }
      dirtyColCount = 0
      dirtyHasObj = false
    }
    if (sparseCount > 0) {
      for (let i = sparseCount - 1; i >= 0; i--) {
        const chunk = sparseChunks[i]!
        const c = sparseCols[i]!
        if (chunk.colSavedIn[c] !== tx) {
          ;(chunk.cols[c] as Array<unknown>)[sparseRows[i]!] = sparseOlds[i]
        }
        sparseOlds[i] = undefined
      }
      sparseCount = 0
    }
  }

  const forEachJournaled = (visit: (id: number, ordinal: number, before: unknown, after: unknown) => void): void => {
    flushStagedWrites()
    const tx = transaction
    // Track visited (chunk, ordinal) pairs for multi-column structs so we emit one entry per entity+component.
    const visitedStruct = new Set<string>()
    for (let d = 0; d < dirtyColCount; d++) {
      const chunk = dirtyChunks[d]!
      const c = dirtyCols[d]!
      const arch = chunk.arch
      const ord = arch.colOrdinal[c]!
      const kind = compKinds[ord]!
      const len = chunk.len
      const ids = chunk.ids
      if (kind === COMP_SCALAR) {
        const beforeCol = chunk.before[c]!
        const afterCol = chunk.cols[c]!
        for (let i = 0; i < len; i++) {
          const b = beforeCol[i]
          const a = afterCol[i]
          if (differs(b, a)) visit(ids[i]!, ord, b, a)
        }
      } else if (kind === COMP_STRUCT) {
        const key = `${chunk.id}:${ord}`
        if (visitedStruct.has(key)) continue
        visitedStruct.add(key)
        const startCol = arch.compStartCol[ord]!
        const fields = compStructFields[ord]!
        const fLen = fields.length
        for (let i = 0; i < len; i++) {
          let changed = false
          for (let f = 0; f < fLen; f++) {
            const fc = startCol + f
            if (chunk.colSavedIn[fc] === tx && differs(chunk.before[fc]![i], chunk.cols[fc]![i])) {
              changed = true
              break
            }
          }
          if (!changed) continue
          const beforeObj: Record<string, unknown> = {}
          const afterObj: Record<string, unknown> = {}
          for (let f = 0; f < fLen; f++) {
            const fc = startCol + f
            const fn = fields[f]!
            beforeObj[fn] = chunk.colSavedIn[fc] === tx ? chunk.before[fc]![i] : chunk.cols[fc]![i]
            afterObj[fn] = chunk.cols[fc]![i]
          }
          visit(ids[i]!, ord, beforeObj, afterObj)
        }
      }
    }
    if (sparseCount > 0) {
      // Collect earliest `before` for each (chunk, ord, row) not already bulk-saved.
      const seenSparse = new Map<string, { chunk: Chunk; ord: number; row: number; beforeByField: Map<number, unknown> }>()
      for (let i = 0; i < sparseCount; i++) {
        const chunk = sparseChunks[i]!
        const c = sparseCols[i]!
        if (chunk.colSavedIn[c] === tx) continue
        const arch = chunk.arch
        const ord = arch.colOrdinal[c]!
        const row = sparseRows[i]!
        const key = `${chunk.id}:${ord}:${row}`
        let entry = seenSparse.get(key)
        if (entry === undefined) {
          entry = { chunk, ord, row, beforeByField: new Map() }
          seenSparse.set(key, entry)
        }
        if (!entry.beforeByField.has(c)) entry.beforeByField.set(c, sparseOlds[i])
      }
      for (const entry of seenSparse.values()) {
        const { chunk, ord, row, beforeByField } = entry
        const kind = compKinds[ord]!
        const startCol = chunk.arch.compStartCol[ord]!
        if (kind === COMP_SCALAR) {
          const b = beforeByField.get(startCol)
          const a = chunk.cols[startCol]![row]
          if (differs(b, a)) visit(chunk.ids[row]!, ord, b, a)
        } else if (kind === COMP_STRUCT) {
          const fields = compStructFields[ord]!
          let changed = false
          const beforeObj: Record<string, unknown> = {}
          const afterObj: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const fc = startCol + f
            const fn = fields[f]!
            const a = chunk.cols[fc]![row]
            const b = beforeByField.has(fc) ? beforeByField.get(fc) : a
            if (differs(b, a)) changed = true
            beforeObj[fn] = b
            afterObj[fn] = a
          }
          if (changed) visit(chunk.ids[row]!, ord, beforeObj, afterObj)
        }
      }
    }
  }

  // --- Chunk insertion, splitting, removal, compaction ---

  /** Binary search for the first index `i` in `0..len-1` where `ids[i] >= id`. */
  const lowerBoundIds = (ids: Int32Array | Float64Array, len: number, id: number): number => {
    let lo = 0
    let hi = len
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ids[mid]! < id) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /** Finds chunk index in `arch.chunks` where `id` belongs. */
  const findChunkIndex = (chunks: ReadonlyArray<Chunk>, id: number): number => {
    let lo = 0
    let hi = chunks.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const ch = chunks[mid]!
      if (ch.ids[ch.len - 1]! < id) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /** Splits full `chunk` at `cIdx` in `arch.chunks` into two half-full chunks. */
  const splitChunk = (arch: Archetype, cIdx: number): void => {
    const left = arch.chunks[cIdx]!
    if (newestMark !== undefined) cp!.keepChunkStruct(left)
    const half = left.len >>> 1
    const moveCount = left.len - half
    const right = allocChunk(arch, left.wideIds, moveCount)
    right.len = moveCount
    for (let i = 0; i < moveCount; i++) {
      const id = left.ids[half + i]!
      right.ids[i] = id
      updateLocRow(id, right.id, i)
    }
    for (let c = 0; c < arch.colCount; c++) {
      const lc = left.cols[c]!
      const rc = right.cols[c]!
      if (arch.colRepr[c] === REPR_F64) {
        ;(rc as Float64Array).set((lc as Float64Array).subarray(half, left.len))
      } else {
        const la = lc as Array<unknown>
        const ra = rc as Array<unknown>
        for (let i = 0; i < moveCount; i++) ra[i] = la[half + i]
        la.length = half
      }
    }
    for (let k = 0; k < arch.ordinals.length; k++) {
      right.defaultAddedTick[k] = left.defaultAddedTick[k]!
      const lad = left.added[k]
      if (lad !== undefined) {
        const rad = new Float64Array(right.cap)
        rad.set(lad.subarray(half, left.len))
        right.added[k] = rad
      }
      const lch = left.changed[k]
      if (lch !== undefined) {
        const rch = new Float64Array(right.cap)
        rch.set(lch.subarray(half, left.len))
        right.changed[k] = rch
      }
    }
    left.len = half
    left.structVersion += 1
    arch.chunks.splice(cIdx + 1, 0, right)
    arch.chunkEpoch += 1
    structEpoch += 1
  }

  /**
   * Reserves an ordered row slot for `id` inside `arch` and updates the entity
   * directory. Caller MUST fill all column slots and added/changed ticks at the
   * returned `(chunk, row)`.
   */
  const insertRowSlot = (arch: Archetype, id: number): { chunk: Chunk; row: number } => {
    const chunks = arch.chunks
    const nChunks = chunks.length
    if (nChunks === 0) {
      if (newestMark !== undefined) cp!.keepArch(arch)
      const ch = allocChunk(arch, id >= INT32_ID_LIMIT)
      chunks.push(ch)
      ch.ids[0] = id
      ch.len = 1
      ch.structVersion += 1
      arch.entityCount += 1
      arch.chunkEpoch += 1
      structEpoch += 1
      setLoc(id, ch.id, 0)
      return { chunk: ch, row: 0 }
    }
    // Fast path: strictly greater than current max id in archetype (99% of spawns!).
    const last = chunks[nChunks - 1]!
    if (id > last.ids[last.len - 1]!) {
      if (last.len < CHUNK_CAP) {
        if (newestMark !== undefined) cp!.keepChunkStruct(last)
        if (last.len === last.cap) growChunk(last, last.len + 1)
        if (id >= INT32_ID_LIMIT && !last.wideIds) widenChunkIds(last)
        const row = last.len++
        last.ids[row] = id
        last.structVersion += 1
        arch.entityCount += 1
        arch.chunkEpoch += 1
        structEpoch += 1
        setLoc(id, last.id, row)
        return { chunk: last, row }
      }
      if (newestMark !== undefined) cp!.keepArch(arch)
      const ch = allocChunk(arch, id >= INT32_ID_LIMIT)
      chunks.push(ch)
      ch.ids[0] = id
      ch.len = 1
      ch.structVersion += 1
      arch.entityCount += 1
      arch.chunkEpoch += 1
      structEpoch += 1
      setLoc(id, ch.id, 0)
      return { chunk: ch, row: 0 }
    }

    // General mid-range insertion: find owning chunk, split if full, shift tail by 1.
    let cIdx = findChunkIndex(chunks, id)
    let ch = chunks[cIdx]!
    if (ch.len === CHUNK_CAP) {
      splitChunk(arch, cIdx)
      if (id > chunks[cIdx]!.ids[chunks[cIdx]!.len - 1]!) {
        cIdx += 1
      }
      ch = chunks[cIdx]!
    }
    if (newestMark !== undefined) cp!.keepChunkStruct(ch)
    if (ch.len === ch.cap) growChunk(ch, ch.len + 1)
    if (id >= INT32_ID_LIMIT && !ch.wideIds) widenChunkIds(ch)
    const row = lowerBoundIds(ch.ids, ch.len, id)
    const len = ch.len
    // Shift rows [row..len-1] up by 1.
    for (let i = len; i > row; i--) {
      const movedId = ch.ids[i - 1]!
      ch.ids[i] = movedId
      updateLocRow(movedId, ch.id, i)
    }
    for (let c = 0; c < arch.colCount; c++) {
      const col = ch.cols[c]!
      if (arch.colRepr[c] === REPR_F64) {
        const f = col as Float64Array
        f.copyWithin(row + 1, row, len)
      } else {
        const a = col as Array<unknown>
        for (let i = len; i > row; i--) a[i] = a[i - 1]
      }
    }
    for (let k = 0; k < arch.ordinals.length; k++) {
      const ad = ch.added[k]
      if (ad !== undefined) {
        if (ch.addedShared[k] === 1) {
          const copy = new Float64Array(ch.cap)
          copy.set(ad.subarray(0, len))
          ch.added[k] = copy
          ch.addedShared[k] = 0
          copy.copyWithin(row + 1, row, len)
        } else {
          ad.copyWithin(row + 1, row, len)
        }
      }
      const chg = ch.changed[k]
      if (chg !== undefined) chg.copyWithin(row + 1, row, len)
    }
    ch.ids[row] = id
    ch.len = len + 1
    ch.structVersion += 1
    arch.entityCount += 1
    arch.chunkEpoch += 1
    structEpoch += 1
    setLoc(id, ch.id, row)
    return { chunk: ch, row }
  }

  /** Removes a single row from `chunk`, keeping remaining rows in ascending order. */
  const removeRowFromChunk = (chunk: Chunk, row: number): void => {
    const arch = chunk.arch
    if (newestMark !== undefined) cp!.keepChunkStruct(chunk)
    const last = chunk.len - 1
    if (last === 0) {
      chunk.len = 0
      chunk.structVersion += 1
      const cIdx = arch.chunks.indexOf(chunk)
      if (cIdx >= 0) arch.chunks.splice(cIdx, 1)
      retireChunk(chunk)
      arch.entityCount -= 1
      arch.chunkEpoch += 1
      structEpoch += 1
      return
    }
    if (row < last) {
      const ids = chunk.ids
      if (chunk.rowDirDirty) {
        if (chunk.wideIds) (ids as Float64Array).copyWithin(row, row + 1, last + 1)
        else (ids as Int32Array).copyWithin(row, row + 1, last + 1)
      } else {
        for (let i = row; i < last; i++) {
          const movedId = ids[i + 1]!
          ids[i] = movedId
          updateLocRow(movedId, chunk.id, i)
        }
      }
      for (let c = 0; c < arch.colCount; c++) {
        const col = chunk.cols[c]!
        if (arch.colRepr[c] === REPR_F64) {
          ;(col as Float64Array).copyWithin(row, row + 1, last + 1)
        } else {
          const a = col as Array<unknown>
          for (let i = row; i < last; i++) a[i] = a[i + 1]
          a.length = last
        }
      }
      for (let k = 0; k < arch.ordinals.length; k++) {
        const ad = chunk.added[k]
        if (ad !== undefined) {
          if (chunk.addedShared[k] === 1) {
            const copy = new Float64Array(chunk.cap)
            copy.set(ad.subarray(0, last + 1))
            chunk.added[k] = copy
            chunk.addedShared[k] = 0
            copy.copyWithin(row, row + 1, last + 1)
          } else {
            ad.copyWithin(row, row + 1, last + 1)
          }
        }
        const chg = chunk.changed[k]
        if (chg !== undefined) chg.copyWithin(row, row + 1, last + 1)
      }
    } else {
      for (let c = 0; c < arch.colCount; c++) {
        if (arch.colRepr[c] !== REPR_F64) {
          ;(chunk.cols[c] as Array<unknown>).length = last
        }
      }
    }
    chunk.len = last
    chunk.structVersion += 1
    arch.entityCount -= 1
    arch.chunkEpoch += 1
    structEpoch += 1
  }

  /**
   * Linear O(len) compaction of a chunk given a sorted list of row indices to delete.
   * Marks `chunk.rowDirDirty = true` instead of scattering `locRowPages` writes for
   * every surviving entity (lookups binary-search `chunk.ids` and lazily repair if hot).
   */
  const compactChunkRows = (chunk: Chunk, sortedDeadRows: ReadonlyArray<number>, deadCount = sortedDeadRows.length): void => {
    if (deadCount === 0) return
    const arch = chunk.arch
    if (newestMark !== undefined) cp!.keepChunkStruct(chunk)
    const oldLen = chunk.len
    if (deadCount === oldLen) {
      chunk.len = 0
      chunk.structVersion += 1
      const cIdx = arch.chunks.indexOf(chunk)
      if (cIdx >= 0) arch.chunks.splice(cIdx, 1)
      retireChunk(chunk)
      arch.entityCount -= oldLen
      arch.chunkEpoch += 1
      structEpoch += 1
      return
    }
    const ids = chunk.ids
    const colCount = arch.colCount
    const cols = chunk.cols
    const reprs = arch.colRepr
    const localComps = arch.ordinals.length
    let hasTickArrays = false
    for (let k = 0; k < localComps; k++) {
      const ad = chunk.added[k]
      if (ad !== undefined) {
        hasTickArrays = true
        if (chunk.addedShared[k] === 1) {
          const copy = new Float64Array(chunk.cap)
          copy.set(ad.subarray(0, oldLen))
          chunk.added[k] = copy
          chunk.addedShared[k] = 0
        }
      }
      if (chunk.changed[k] !== undefined) hasTickArrays = true
    }

    let write = sortedDeadRows[0]!
    let dIdx = 0
    if (write < oldLen - deadCount && !chunk.rowDirDirty) {
      chunk.rowDirDirty = true
      chunk.rowDirLookups = 0
      dirtyRowChunkCount += 1
    }
    if (!hasTickArrays && !chunk.wideIds && colCount === 2 && reprs[0] === REPR_F64 && reprs[1] === REPR_F64) {
      const i32 = ids as Int32Array
      const c0 = cols[0] as Float64Array
      const c1 = cols[1] as Float64Array
      let nextDead = sortedDeadRows[0]!
      for (let r = write; r < oldLen; r++) {
        if (r === nextDead) {
          dIdx++
          nextDead = dIdx < deadCount ? sortedDeadRows[dIdx]! : oldLen
          continue
        }
        i32[write] = i32[r]!
        c0[write] = c0[r]!
        c1[write] = c1[r]!
        write++
      }
    } else if (!hasTickArrays && !chunk.wideIds && colCount === 1 && reprs[0] === REPR_F64) {
      const i32 = ids as Int32Array
      const c0 = cols[0] as Float64Array
      let nextDead = sortedDeadRows[0]!
      for (let r = write; r < oldLen; r++) {
        if (r === nextDead) {
          dIdx++
          nextDead = dIdx < deadCount ? sortedDeadRows[dIdx]! : oldLen
          continue
        }
        i32[write] = i32[r]!
        c0[write] = c0[r]!
        write++
      }
    } else if (localComps === 1 && !chunk.wideIds && colCount === 2 && reprs[0] === REPR_F64 && reprs[1] === REPR_F64) {
      const i32 = ids as Int32Array
      const c0 = cols[0] as Float64Array
      const c1 = cols[1] as Float64Array
      const ad0 = chunk.added[0]
      const ch0 = chunk.changed[0]
      let nextDead = sortedDeadRows[0]!
      for (let r = write; r < oldLen; r++) {
        if (r === nextDead) {
          dIdx++
          nextDead = dIdx < deadCount ? sortedDeadRows[dIdx]! : oldLen
          continue
        }
        i32[write] = i32[r]!
        c0[write] = c0[r]!
        c1[write] = c1[r]!
        if (ad0 !== undefined) ad0[write] = ad0[r]!
        if (ch0 !== undefined) ch0[write] = ch0[r]!
        write++
      }
    } else {
      let nextDead = sortedDeadRows[0]!
      for (let read = write; read < oldLen; read++) {
        if (read === nextDead) {
          dIdx++
          nextDead = dIdx < deadCount ? sortedDeadRows[dIdx]! : oldLen
          continue
        }
        if (write !== read) {
          ids[write] = ids[read]!
          for (let c = 0; c < colCount; c++) {
            ;(cols[c] as Array<unknown>)[write] = cols[c]![read]
          }
          if (hasTickArrays) {
            for (let k = 0; k < localComps; k++) {
              const ad = chunk.added[k]
              if (ad !== undefined) ad[write] = ad[read]!
              const chg = chunk.changed[k]
              if (chg !== undefined) chg[write] = chg[read]!
            }
          }
        }
        write++
      }
      for (let c = 0; c < colCount; c++) {
        if (reprs[c] !== REPR_F64) (cols[c] as Array<unknown>).length = write
      }
    }
    chunk.len = write
    chunk.structVersion += 1
    arch.entityCount -= deadCount
    arch.chunkEpoch += 1
    structEpoch += 1
  }

  /** Writes one component's value into `(chunk, row)` during spawn/insert (handles struct unpacking). */
  const writeInitComponent = (chunk: Chunk, row: number, ord: number, value: unknown): void => {
    const kind = compKinds[ord]!
    if (kind === COMP_TAG) return
    const arch = chunk.arch
    const startCol = arch.compStartCol[ord]!
    if (kind === COMP_SCALAR) {
      ;(chunk.cols[startCol] as Array<unknown>)[row] = value
      return
    }
    const fields = compStructFields[ord]!
    const rec = value as Record<string, unknown>
    for (let f = 0; f < fields.length; f++) {
      ;(chunk.cols[startCol + f] as Array<unknown>)[row] = rec[fields[f]!]
    }
  }

  /** Copies all shared components & ticks from `(srcChunk, srcRow)` to `(dstChunk, dstRow)`. */
  const copySharedRow = (srcChunk: Chunk, srcRow: number, dstChunk: Chunk, dstRow: number): void => {
    const srcArch = srcChunk.arch
    const dstArch = dstChunk.arch
    const srcOrds = srcArch.ordinals
    for (let sk = 0; sk < srcOrds.length; sk++) {
      const ord = srcOrds[sk]!
      const dk = dstArch.ordToLocal[ord]!
      if (dk < 0) continue
      const kind = compKinds[ord]!
      if (kind === COMP_SCALAR) {
        const sc = srcArch.compStartCol[ord]!
        const dc = dstArch.compStartCol[ord]!
        ;(dstChunk.cols[dc] as Array<unknown>)[dstRow] = srcChunk.cols[sc]![srcRow]
      } else if (kind === COMP_STRUCT) {
        const sc = srcArch.compStartCol[ord]!
        const dc = dstArch.compStartCol[ord]!
        const fLen = compStructFields[ord]!.length
        for (let f = 0; f < fLen; f++) {
          ;(dstChunk.cols[dc + f] as Array<unknown>)[dstRow] = srcChunk.cols[sc + f]![srcRow]
        }
      }
      const addedT = getAddedTick(srcChunk, sk, srcRow)
      const changedT = getChangedTick(srcChunk, sk, srcRow)
      setAddedTick(dstChunk, dk, dstRow, addedT)
      if (changedT !== addedT) {
        ensureChangedArray(dstChunk, dk)[dstRow] = changedT
      }
    }
  }

  // --- Structural entity mutations ---

  // Scratch arrays for deduplicating spawn component lists without allocating per spawn.
  const scratchOrds: Array<number> = []
  const scratchVals: Array<unknown> = []

  const spawnEntity = (
    entityId: Entity.EntityId<any>,
    components: ReadonlyArray<Entity.StagedComponent>
  ): void => {
    const id = entityId as number
    if (isLive(id)) {
      // Rare path: already live -> insertComponents overwrites/adds.
      insertComponents(id, components)
      return
    }
    const count = components.length
    scratchOrds.length = 0
    scratchVals.length = 0
    let sorted = true
    let hasDup = false
    for (let i = 0; i < count; i++) {
      const entry = components[i]!
      const ord = ordinalOf(entry[0])
      if (i > 0) {
        const prev = scratchOrds[i - 1]!
        if (ord <= prev) {
          sorted = false
          if (ord === prev) hasDup = true
        }
      }
      scratchOrds.push(ord)
      scratchVals.push(entry[1])
    }
    // In-place insertion sort + deduplicate (last write wins) with zero allocations.
    if (!sorted) {
      let len = count
      if (hasDup) {
        // Stable last-write-wins dedup before sorting.
        let write = 0
        for (let i = 0; i < len; i++) {
          const ord = scratchOrds[i]!
          let dupLater = false
          for (let j = i + 1; j < len; j++) {
            if (scratchOrds[j] === ord) { dupLater = true; break }
          }
          if (!dupLater) {
            scratchOrds[write] = ord
            scratchVals[write] = scratchVals[i]
            write += 1
          }
        }
        len = write
        scratchOrds.length = len
        scratchVals.length = len
      }
      for (let i = 1; i < len; i++) {
        const ord = scratchOrds[i]!
        const val = scratchVals[i]
        let j = i - 1
        while (j >= 0 && scratchOrds[j]! > ord) {
          scratchOrds[j + 1] = scratchOrds[j]!
          scratchVals[j + 1] = scratchVals[j]
          j -= 1
        }
        scratchOrds[j + 1] = ord
        scratchVals[j + 1] = val
      }
    }

    const arch = getOrCreateArchetype(scratchOrds)
    const { chunk, row } = insertRowSlot(arch, id)
    for (let i = 0; i < scratchOrds.length; i++) {
      const ord = scratchOrds[i]!
      const val = scratchVals[i]
      writeInitComponent(chunk, row, ord, val)
      setAddedTick(chunk, i, row, tick)
      if (changedLogFrom[ord] !== undefined) {
        appendLog(logFor(changedLogs, ord, false), id, tick)
      }
      memberCounts[ord] = memberCounts[ord]! + 1
      componentVersions[ord] = componentVersions[ord]! + 1
    }
    entitiesVersion += 1

    if (hooks !== undefined) {
      const written: Record<string, unknown> = {}
      for (let i = 0; i < scratchOrds.length; i++) {
        written[descriptors[scratchOrds[i]!]!.name] = scratchVals[i]
      }
      hooks.spawned(id, written)
    }
  }

  /**
   * Bulk tail-fill batch spawn for runs of consecutive `CmdKind.Spawn` drafts
   * with no hooks or relations: resolves the archetype once for identical
   * component shapes, pre-sizes chunks to the target power-of-two capacity, and
   * fills contiguous rows in tight column loops with O(chunks) bookkeeping.
   */
  const spawnBatch = (
    ids: ReadonlyArray<number>,
    drafts: ReadonlyArray<Entity.EntityDraft<any, any, any>>,
    start: number,
    end: number
  ): void => {
    if (hooks !== undefined || end - start <= 1) {
      for (let i = start; i < end; i++) {
        spawnEntity(ids[i]! as Entity.EntityId<any>, drafts[i]!.components)
      }
      return
    }
    let i = start
    while (i < end) {
      const firstId = ids[i]!
      const firstComps = drafts[i]!.components
      if (isLive(firstId)) {
        insertComponents(firstId, firstComps)
        i++
        continue
      }
      const compCount = firstComps.length
      scratchOrds.length = 0
      let sorted = true
      for (let k = 0; k < compCount; k++) {
        const ord = ordinalOf(firstComps[k]![0])
        if (k > 0 && ord <= scratchOrds[k - 1]!) sorted = false
        scratchOrds.push(ord)
      }
      if (!sorted) {
        spawnEntity(firstId as Entity.EntityId<any>, firstComps)
        i++
        continue
      }
      const ords = scratchOrds.slice()
      const arch = getOrCreateArchetype(ords)

      // Determine how many consecutive drafts share this exact component descriptor list and strictly ascending fresh ids.
      const existingChunks = arch.chunks
      let prevId = existingChunks.length > 0
        ? existingChunks[existingChunks.length - 1]!.ids[existingChunks[existingChunks.length - 1]!.len - 1]!
        : -1
      let runEnd = i
      while (runEnd < end) {
        const curId = ids[runEnd]!
        if (curId <= prevId || isLive(curId)) break
        const c = drafts[runEnd]!.components
        if (c.length !== compCount) break
        let match = true
        for (let k = 0; k < compCount; k++) {
          if (c[k]![0] !== firstComps[k]![0]) {
            match = false
            break
          }
        }
        if (!match) break
        prevId = curId
        runEnd++
      }

      if (runEnd === i) {
        spawnEntity(firstId as Entity.EntityId<any>, firstComps)
        i++
        continue
      }

      // Fast bulk tail-append of `[i..runEnd)` into `arch`!
      const runTotal = runEnd - i
      const now = tick
      let anyLogged = false
      for (let k = 0; k < compCount; k++) {
        if (changedLogFrom[ords[k]!] !== undefined) {
          anyLogged = true
          break
        }
      }
      let pos = i
      while (pos < runEnd) {
        const chunks = arch.chunks
        let ch = chunks.length > 0 ? chunks[chunks.length - 1]! : undefined
        const remaining = runEnd - pos
        if (ch === undefined || ch.len === CHUNK_CAP) {
          if (newestMark !== undefined) cp!.keepArch(arch)
          const wide = ids[runEnd - 1]! >= INT32_ID_LIMIT
          ch = allocChunk(arch, wide, Math.min(CHUNK_CAP, remaining))
          chunks.push(ch)
        } else {
          if (newestMark !== undefined) cp!.keepChunkStruct(ch)
          const targetLen = Math.min(CHUNK_CAP, ch.len + remaining)
          if (targetLen > ch.cap) growChunk(ch, targetLen)
          if (ids[pos + Math.min(CHUNK_CAP - ch.len, remaining) - 1]! >= INT32_ID_LIMIT && !ch.wideIds) {
            widenChunkIds(ch)
          }
        }
        const baseRow = ch.len
        const batchLen = Math.min(CHUNK_CAP - baseRow, remaining)
        const chIds = ch.ids
        const chId = ch.id
        const cols = ch.cols
        const writeRowDir = !ch.rowDirDirty

        // 1. Write entity ids & directory locations (with page cache for dense ids).
        let lastPageIdx = -1
        let lastChunkPage: Int32Array | undefined
        let lastRowPage: Int32Array | undefined
        for (let b = 0; b < batchLen; b++) {
          const id = ids[pos + b]!
          const row = baseRow + b
          chIds[row] = id
          if (id < DENSE_ID_LIMIT) {
            const pIdx = id >>> LOC_PAGE_BITS
            if (pIdx !== lastPageIdx) {
              const cp = locChunkPages[pIdx]
              if (cp !== undefined) {
                lastPageIdx = pIdx
                lastChunkPage = cp
                lastRowPage = locRowPages[pIdx]!
              } else {
                setLoc(id, chId, row)
                lastPageIdx = pIdx
                lastChunkPage = locChunkPages[pIdx]!
                lastRowPage = locRowPages[pIdx]!
                continue
              }
            }
            const slot = id & LOC_PAGE_MASK
            if (lastChunkPage![slot] === -1) {
              locPageCounts[pIdx] = locPageCounts[pIdx]! + 1
              liveEntityCount += 1
            }
            lastChunkPage![slot] = chId
            if (writeRowDir) lastRowPage![slot] = row
          } else {
            setLoc(id, chId, row)
          }
        }

        // 2. Write component values in column-major order with monomorphic F64/Obj branches!
        const reprs = arch.colRepr
        for (let k = 0; k < compCount; k++) {
          const ord = ords[k]!
          const kind = compKinds[ord]!
          if (kind === COMP_SCALAR) {
            const colIdx = arch.compStartCol[ord]!
            if (reprs[colIdx] === REPR_F64) {
              const col = cols[colIdx] as Float64Array
              for (let b = 0; b < batchLen; b++) {
                col[baseRow + b] = drafts[pos + b]!.components[k]![1] as number
              }
            } else {
              const col = cols[colIdx] as Array<unknown>
              for (let b = 0; b < batchLen; b++) {
                col[baseRow + b] = drafts[pos + b]!.components[k]![1]
              }
            }
          } else if (kind === COMP_STRUCT) {
            const startCol = arch.compStartCol[ord]!
            const fields = compStructFields[ord]!
            const fLen = fields.length
            if (fLen === 2) {
              const f0 = fields[0]!
              const f1 = fields[1]!
              if (reprs[startCol] === REPR_F64 && reprs[startCol + 1] === REPR_F64) {
                const col0 = cols[startCol] as Float64Array
                const col1 = cols[startCol + 1] as Float64Array
                for (let b = 0; b < batchLen; b++) {
                  const rec = drafts[pos + b]!.components[k]![1] as Record<string, number>
                  const row = baseRow + b
                  col0[row] = rec[f0]!
                  col1[row] = rec[f1]!
                }
              } else {
                const col0 = cols[startCol] as Array<unknown>
                const col1 = cols[startCol + 1] as Array<unknown>
                for (let b = 0; b < batchLen; b++) {
                  const rec = drafts[pos + b]!.components[k]![1] as Record<string, unknown>
                  const row = baseRow + b
                  col0[row] = rec[f0]
                  col1[row] = rec[f1]
                }
              }
            } else {
              for (let f = 0; f < fLen; f++) {
                const fn = fields[f]!
                const colIdx = startCol + f
                if (reprs[colIdx] === REPR_F64) {
                  const col = cols[colIdx] as Float64Array
                  for (let b = 0; b < batchLen; b++) {
                    col[baseRow + b] = (drafts[pos + b]!.components[k]![1] as Record<string, number>)[fn]!
                  }
                } else {
                  const col = cols[colIdx] as Array<unknown>
                  for (let b = 0; b < batchLen; b++) {
                    col[baseRow + b] = (drafts[pos + b]!.components[k]![1] as Record<string, unknown>)[fn]
                  }
                }
              }
            }
          }
        }

        // 3. Stamp added/changed ticks once per component for the whole chunk slice.
        const endRow = baseRow + batchLen
        for (let k = 0; k < compCount; k++) {
          const ord = ords[k]!
          const existingAd = ch.added[k]
          if (existingAd !== undefined) {
            const arr = ensureAddedArray(ch, k)
            arr.fill(now, baseRow, endRow)
          } else if (baseRow === 0 || ch.defaultAddedTick[k] === now) {
            ch.defaultAddedTick[k] = now
          } else if (changedLogFrom[ord] !== undefined || newestMark !== undefined || inPhase) {
            const arr = ensureAddedArray(ch, k)
            arr.fill(now, baseRow, endRow)
          } else {
            ch.defaultAddedTick[k] = now
          }
          const chg = ch.changed[k]
          if (chg !== undefined) chg.fill(now, baseRow, endRow)
          if (anyLogged && changedLogFrom[ord] !== undefined) {
            const log = logFor(changedLogs, ord, false)
            for (let b = 0; b < batchLen; b++) appendLog(log, ids[pos + b]!, now)
          }
        }

        ch.len = endRow
        ch.structVersion += 1
        pos += batchLen
      }

      arch.entityCount += runTotal
      arch.chunkEpoch += 1
      structEpoch += 1
      for (let k = 0; k < compCount; k++) {
        const ord = ords[k]!
        memberCounts[ord] = memberCounts[ord]! + runTotal
        componentVersions[ord] = componentVersions[ord]! + runTotal
      }
      entitiesVersion += runTotal
      i = runEnd
    }
  }

  /** Writes or inserts components onto a live entity in a single archetype transition. */
  const insertComponents = (id: number, entries: ReadonlyArray<Entity.StagedComponent>): void => {
    const srcChunk = chunkOf(id)
    if (srcChunk === undefined || entries.length === 0) return
    const srcRow = getRow(id)
    const srcArch = srcChunk.arch

    // Check whether any entry adds a NEW component ordinal not currently in srcArch.
    let dstArch = srcArch
    for (let i = 0; i < entries.length; i++) {
      const ord = ordinalOf(entries[i]![0])
      if (dstArch.ordToLocal[ord] === -1) {
        dstArch = archetypeAddOrdinal(dstArch, ord)
      }
    }

    if (dstArch === srcArch) {
      // Pure in-place overwrite (no archetype migration!).
      if (newestMark !== undefined) cp!.keepChunkValues(srcChunk)
      for (let i = 0; i < entries.length; i++) {
        const ord = ordinalOf(entries[i]![0])
        const val = entries[i]![1]
        const before = hooks !== undefined && hookDepth === 0 ? readChunkValue(srcChunk, srcRow, ord) : undefined
        writeInitComponent(srcChunk, srcRow, ord, val)
        stampChangedRow(srcChunk, srcArch.ordToLocal[ord]!, srcRow)
        if (hooks !== undefined && hookDepth === 0) hooks.overwritten(id, ord, before, val)
      }
      return
    }

    // Collect pre-values for overwrite hooks if needed.
    const prevOverwrites = hooks !== undefined && hookDepth === 0
      ? entries.map(([d]) => {
          const ord = ordinalOf(d)
          return srcArch.ordToLocal[ord] !== -1 ? readChunkValue(srcChunk, srcRow, ord) : ABSENT
        })
      : undefined

    // Migrate entity to dstArch.
    const { chunk: dstChunk, row: dstRow } = insertRowSlot(dstArch, id)
    copySharedRow(srcChunk, srcRow, dstChunk, dstRow)
    removeRowFromChunk(srcChunk, srcRow)

    // Write inserted/overwritten entries.
    const newlyAdded = new Set<number>()
    for (let i = 0; i < entries.length; i++) {
      const ord = ordinalOf(entries[i]![0])
      const val = entries[i]![1]
      const local = dstArch.ordToLocal[ord]!
      const wasHeld = srcArch.ordToLocal[ord] !== -1
      writeInitComponent(dstChunk, dstRow, ord, val)
      if (!wasHeld && !newlyAdded.has(ord)) {
        newlyAdded.add(ord)
        setAddedTick(dstChunk, local, dstRow, tick)
        if (changedLogFrom[ord] !== undefined) appendLog(logFor(changedLogs, ord, false), id, tick)
        memberCounts[ord] = memberCounts[ord]! + 1
        componentVersions[ord] = componentVersions[ord]! + 1
        if (hooks !== undefined && hookDepth === 0) hooks.inserted(id, ord, val)
      } else {
        stampChangedRow(dstChunk, local, dstRow)
        if (hooks !== undefined && hookDepth === 0) hooks.overwritten(id, ord, prevOverwrites![i], val)
      }
    }
  }

  const writeComponent = (id: number, descriptor: ComponentDescriptor, value: unknown): void => {
    insertComponents(id, [[descriptor, value]])
  }

  const removeComponents = (id: number, toRemove: ReadonlyArray<ComponentDescriptor>): void => {
    const srcChunk = chunkOf(id)
    if (srcChunk === undefined || toRemove.length === 0) return
    const srcRow = getRow(id)
    const srcArch = srcChunk.arch

    const actuallyRemoved: Array<number> = []
    let dstArch = srcArch
    for (let i = 0; i < toRemove.length; i++) {
      const ord = ordinalOf(toRemove[i]!)
      if (dstArch.ordToLocal[ord] !== -1) {
        dstArch = archetypeRemoveOrdinal(dstArch, ord)
        actuallyRemoved.push(ord)
      }
    }
    if (actuallyRemoved.length === 0) return

    const { chunk: dstChunk, row: dstRow } = insertRowSlot(dstArch, id)
    copySharedRow(srcChunk, srcRow, dstChunk, dstRow)
    removeRowFromChunk(srcChunk, srcRow)

    for (let i = 0; i < actuallyRemoved.length; i++) {
      const ord = actuallyRemoved[i]!
      memberCounts[ord] = memberCounts[ord]! - 1
      componentVersions[ord] = componentVersions[ord]! + 1
      if (recording) appendLog(logFor(removedLogs, ord, true), id, tick)
      if (hooks !== undefined && hookDepth === 0) hooks.removed(id, ord)
    }
  }

  const removeComponent = (id: number, descriptor: ComponentDescriptor): void => {
    removeComponents(id, [descriptor])
  }

  const clearEntityScope = (id: number): void => {
    if (scopeByEntity.size === 0) return
    const scopeKey = scopeByEntity.get(id)
    if (scopeKey === undefined) return
    if (newestMark !== undefined) cp!.keepScope(id, scopeKey)
    scopeByEntity.delete(id)
    const members = scopeMembers.get(scopeKey)
    members?.delete(id)
    if (members?.size === 0) scopeMembers.delete(scopeKey)
  }

  const assignEntityScope = (id: number, scopeKey: symbol): void => {
    if (!isLive(id)) return
    clearEntityScope(id)
    if (newestMark !== undefined) cp!.keepScope(id, scopeKey)
    let members = scopeMembers.get(scopeKey)
    if (members === undefined) {
      members = new Set()
      scopeMembers.set(scopeKey, members)
    }
    members.add(id)
    scopeByEntity.set(id, scopeKey)
  }

  const destroyEntityScope = (scopeKey: symbol): void => {
    const members = scopeMembers.get(scopeKey)
    if (members === undefined) return
    for (const id of [...members]) destroyEntity(id)
  }

  const relatedSourceIds = (relation: Relation.Relation.Any, targetId: number): ReadonlyArray<number> =>
    relatedSources.get(relation.key)?.get(targetId) ?? noSources

  const relatedSourcesMap = (relation: Relation.Relation.Any): ReadonlyMap<number, ReadonlyArray<number>> | undefined =>
    relatedSources.get(relation.key)

  const relationTarget = (relation: Relation.Relation.Any, sourceId: number): number | undefined =>
    relationTargets.get(relation.key)?.get(sourceId)

  const addRelatedSource = (relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
    if (newestMark !== undefined) cp!.keepSources(relation.key, targetId)
    let store = relatedSources.get(relation.key)
    if (store === undefined) relatedSources.set(relation.key, store = new Map())
    const entries = store.get(targetId)
    if (entries === undefined) store.set(targetId, [sourceId])
    else entries.push(sourceId)
  }

  const removeRelatedSource = (relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
    if (newestMark !== undefined) cp!.keepSources(relation.key, targetId)
    const store = relatedSources.get(relation.key)
    const entries = store?.get(targetId)
    if (store === undefined || entries === undefined) return
    const next = entries.filter((entry) => entry !== sourceId)
    if (next.length === 0) store.delete(targetId)
    else store.set(targetId, next)
  }

  const unrelate = (sourceId: number, relation: Relation.Relation.Any): void => {
    const targets = relationTargets.get(relation.key)
    const previousTarget = targets?.get(sourceId)
    if (previousTarget === undefined) return
    if (newestMark !== undefined) cp!.keepTarget(relation.key, sourceId)
    targets!.delete(sourceId)
    activeRelations -= 1
    removeRelatedSource(relation, previousTarget, sourceId)
    bumpRelation(relation.key)
    if (hooks !== undefined && hookDepth === 0) hooks.unrelated(sourceId, relation)
  }

  const wouldCreateHierarchyCycle = (relation: Relation.Relation.Any, sourceId: number, targetId: number): boolean => {
    let current: number | undefined = targetId
    while (current !== undefined) {
      if (current === sourceId) return true
      current = relationTarget(relation, current)
    }
    return false
  }

  const tryRelate = (
    sourceId: number,
    relation: Relation.Relation.Any,
    targetId: number
  ): Result.Result<void, Relation.Relation.MutationError> => {
    if (!isLive(sourceId)) return Result.failure(RelationErrors.missingEntityError(sourceId))
    if (!isLive(targetId)) return Result.failure(RelationErrors.missingTargetEntityError(sourceId, targetId, relation.name))
    if (!relation.allowSelf && sourceId === targetId) {
      return Result.failure(RelationErrors.selfRelationNotAllowedError(sourceId, relation.name))
    }
    if (relation.relationKind === "hierarchy" && wouldCreateHierarchyCycle(relation, sourceId, targetId)) {
      return Result.failure(RelationErrors.hierarchyCycleError(sourceId, targetId, relation.name))
    }
    let targets = relationTargets.get(relation.key)
    if (targets === undefined) relationTargets.set(relation.key, targets = new Map())
    const previousTarget = targets.get(sourceId)
    if (previousTarget !== undefined && previousTarget !== targetId) {
      removeRelatedSource(relation, previousTarget, sourceId)
    }
    if (newestMark !== undefined) cp!.keepTarget(relation.key, sourceId)
    if (previousTarget === undefined) activeRelations += 1
    targets.set(sourceId, targetId)
    if (previousTarget !== targetId) addRelatedSource(relation, targetId, sourceId)
    bumpRelation(relation.key)
    if (hooks !== undefined) hooks.related(sourceId, relation, targetId)
    return Result.success(undefined)
  }

  const reorderChildren = (
    parentId: number,
    relation: Relation.Relation.Any,
    childIds: ReadonlyArray<number>
  ): Result.Result<void, Relation.Relation.MutationError> => {
    if (!isLive(parentId)) return Result.failure(RelationErrors.missingEntityError(parentId))
    const currentChildren = relatedSourceIds(relation, parentId)
    const seenChildren = new Set<number>()
    for (const childId of childIds) {
      if (!isLive(childId)) return Result.failure(RelationErrors.missingChildEntityError(parentId, childId, relation.name))
      if (seenChildren.has(childId)) return Result.failure(RelationErrors.duplicateChildError(parentId, childId, relation.name))
      seenChildren.add(childId)
      if (relationTarget(relation, childId) !== parentId) {
        return Result.failure(RelationErrors.childNotRelatedToParentError(parentId, childId, relation.name))
      }
    }
    if (currentChildren.length !== childIds.length) return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
    for (const childId of currentChildren) {
      if (!seenChildren.has(childId)) return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
    }
    if (childIds.length > 0) {
      if (newestMark !== undefined) cp!.keepSources(relation.key, parentId)
      relatedSources.get(relation.key)!.set(parentId, [...childIds])
      bumpRelation(relation.key)
    }
    return Result.success(undefined)
  }

  const destroyEntity = (id: number): void => {
    const chunk = chunkOf(id)
    if (chunk === undefined) return
    if (hooks !== undefined) {
      hooks.despawned(id)
      hookDepth += 1
    }
    if (activeRelations > 0) {
      for (let i = 0; i < relationDefinitions.length; i++) {
        const relation = relationDefinitions[i]!
        const sources = relatedSourceIds(relation, id)
        if (sources.length > 0) {
          if (newestMark !== undefined) cp!.keepSources(relation.key, id)
          relatedSources.get(relation.key)!.delete(id)
        }
        if (relation.linkedDespawn) {
          for (let s = 0; s < sources.length; s++) destroyEntity(sources[s]!)
        } else {
          for (let s = 0; s < sources.length; s++) {
            const sourceId = sources[s]!
            unrelate(sourceId, relation)
            if (droppedEdge !== undefined) droppedEdge(sourceId, relation, id)
          }
        }
        unrelate(id, relation)
      }
    }
    // Re-lookup row in case linkedDespawn shifted this chunk!
    const curChunk = chunkOf(id)
    if (curChunk === undefined) {
      if (hooks !== undefined) hookDepth -= 1
      return
    }
    const row = getRow(id)
    const ords = curChunk.arch.ordinals
    removeRowFromChunk(curChunk, row)
    clearLoc(id)
    for (let k = 0; k < ords.length; k++) {
      const ord = ords[k]!
      memberCounts[ord] = memberCounts[ord]! - 1
      componentVersions[ord] = componentVersions[ord]! + 1
      if (recording) appendLog(logFor(removedLogs, ord, true), id, tick)
    }
    if (scopeByEntity.size > 0) clearEntityScope(id)
    if (recording) appendLog(despawnedLog, id, tick)
    entitiesVersion += 1
    if (hooks !== undefined) hookDepth -= 1
  }

  /**
   * Coalesces adjacent under-filled chunks of `arch` (`a.len + b.len <= 768`)
   * so steady-state despawn/spawn churn (like Crowd) stays tightly packed in
   * minimal chunks without fragmenting over thousands of ticks.
   */
  const COALESCE_MAX = (CHUNK_CAP * 3) >> 2

  const coalesceArchetypeChunks = (arch: Archetype): void => {
    const chunks = arch.chunks
    if (chunks.length < 2) return
    let ci = 0
    while (ci + 1 < chunks.length) {
      const dst = chunks[ci]!
      const src = chunks[ci + 1]!
      const combined = dst.len + src.len
      if (combined > COALESCE_MAX) {
        ci++
        continue
      }
      if (newestMark !== undefined) {
        cp!.keepChunkStruct(dst)
        cp!.keepChunkStruct(src)
      }
      if (combined > dst.cap) growChunk(dst, combined)
      if (src.wideIds && !dst.wideIds) widenChunkIds(dst)
      const base = dst.len
      const srcLen = src.len
      const dstId = dst.id
      if (dst.wideIds) {
        const dIds = dst.ids as Float64Array
        const sIds = src.ids
        for (let r = 0; r < srcLen; r++) {
          const id = sIds[r]!
          dIds[base + r] = id
          setLoc(id, dstId, base + r)
        }
      } else {
        const dIds = dst.ids as Int32Array
        const sIds = src.ids as Int32Array
        const writeRowDir = !dst.rowDirDirty
        let lastPageIdx = -1
        let lastChunkPage: Int32Array | undefined
        let lastRowPage: Int32Array | undefined
        for (let r = 0; r < srcLen; r++) {
          const id = sIds[r]!
          const row = base + r
          dIds[row] = id
          if (id < DENSE_ID_LIMIT) {
            const pIdx = id >>> LOC_PAGE_BITS
            if (pIdx !== lastPageIdx) {
              lastPageIdx = pIdx
              lastChunkPage = locChunkPages[pIdx]!
              if (writeRowDir) lastRowPage = locRowPages[pIdx]!
            }
            const off = id & LOC_PAGE_MASK
            lastChunkPage![off] = dstId
            if (writeRowDir) lastRowPage![off] = row
          } else {
            setLoc(id, dstId, row)
          }
        }
      }
      const reprs = arch.colRepr
      const colCount = arch.colCount
      for (let c = 0; c < colCount; c++) {
        if (reprs[c] === REPR_F64) {
          ;(dst.cols[c] as Float64Array).set((src.cols[c] as Float64Array).subarray(0, srcLen), base)
        } else {
          const dCol = dst.cols[c] as Array<unknown>
          const sCol = src.cols[c] as Array<unknown>
          for (let r = 0; r < srcLen; r++) dCol[base + r] = sCol[r]
        }
      }
      const localCount = arch.ordinals.length
      for (let k = 0; k < localCount; k++) {
        const dAd = dst.added[k]
        const sAd = src.added[k]
        if (dAd !== undefined || sAd !== undefined || dst.defaultAddedTick[k] !== src.defaultAddedTick[k]) {
          const arr = ensureAddedArray(dst, k)
          if (sAd !== undefined) {
            arr.set(sAd.subarray(0, srcLen), base)
          } else {
            arr.fill(src.defaultAddedTick[k]!, base, base + srcLen)
          }
        }
        const dCh = dst.changed[k]
        const sCh = src.changed[k]
        if (dCh !== undefined || sCh !== undefined) {
          const arr = ensureChangedArray(dst, k)
          if (sCh !== undefined) {
            arr.set(sCh.subarray(0, srcLen), base)
          } else {
            arr.fill(0, base, base + srcLen)
          }
        }
      }
      dst.len = combined
      dst.structVersion += 1
      src.len = 0
      src.structVersion += 1
      chunks.splice(ci + 1, 1)
      retireChunk(src)
      arch.chunkEpoch += 1
      structEpoch += 1
    }
  }

  /**
   * Batch despawn for consecutive `CmdKind.Despawn` commands with no relations/hooks:
   * processes contiguous chunk runs with zero Map allocation and batched lifecycle logs,
   * then coalesces any under-filled adjacent chunks.
   */
  const scratchDeadRows: Array<number> = []
  const scratchDeadIds: Array<number> = []
  const scratchTouchedArchs: Array<Archetype> = []

  const flushDestroyRun = (chunk: Chunk, count: number, sorted: boolean, now: number, rec: boolean): void => {
    const arch = chunk.arch
    const ords = arch.ordinals
    for (let k = 0; k < ords.length; k++) {
      const ord = ords[k]!
      memberCounts[ord] = memberCounts[ord]! - count
      componentVersions[ord] = componentVersions[ord]! + count
      if (rec) appendLogBatch(logFor(removedLogs, ord, true), scratchDeadIds, count, now)
    }
    if (rec) appendLogBatch(despawnedLog, scratchDeadIds, count, now)
    entitiesVersion += count
    if (!sorted) {
      const copy = scratchDeadRows.slice(0, count).sort((a, b) => a - b)
      compactChunkRows(chunk, copy, count)
    } else {
      compactChunkRows(chunk, scratchDeadRows, count)
    }
    if (arch.chunks.length >= 2 && !scratchTouchedArchs.includes(arch)) {
      scratchTouchedArchs.push(arch)
    }
  }

  const destroyBatch = (ids: ReadonlyArray<number>, start: number, end: number): void => {
    if (activeRelations > 0 || hooks !== undefined || end - start <= 1) {
      for (let i = start; i < end; i++) destroyEntity(ids[i]!)
      return
    }
    const now = tick
    const rec = recording
    const hasScopes = scopeByEntity.size > 0
    scratchTouchedArchs.length = 0

    let curChunk: Chunk | undefined
    let runCount = 0
    let runSorted = true
    let prevRow = -1
    let prevId = -1
    let dirtyLo = 0
    let lastPageIdx = -1
    let lastChunkPage: Int32Array | undefined
    let lastRowPage: Int32Array | undefined

    for (let i = start; i < end; i++) {
      const id = ids[i]!
      let ch: Chunk | undefined
      let row: number
      if (id >= 0 && id < DENSE_ID_LIMIT) {
        const pIdx = id >>> LOC_PAGE_BITS
        if (pIdx !== lastPageIdx) {
          lastPageIdx = pIdx
          lastChunkPage = locChunkPages[pIdx]
          lastRowPage = locRowPages[pIdx]
        }
        if (lastChunkPage === undefined) continue
        const slot = id & LOC_PAGE_MASK
        const cid = lastChunkPage[slot]!
        if (cid < 0) continue
        ch = chunksById[cid]
        if (ch === undefined) continue
        if (!ch.rowDirDirty) {
          row = lastRowPage![slot]!
        } else {
          const searchLo = ch === curChunk && id > prevId ? dirtyLo : 0
          row = binarySearchRow(ch.ids, searchLo, ch.len, id)
        }
        lastChunkPage[slot] = -1
        const rem = locPageCounts[pIdx]! - 1
        locPageCounts[pIdx] = rem
        liveEntityCount -= 1
        if (rem === 0) {
          if (freeLocChunkPages.length < 16) {
            freeLocChunkPages.push(lastChunkPage)
            freeLocRowPages.push(lastRowPage!)
          }
          locChunkPages[pIdx] = undefined
          locRowPages[pIdx] = undefined
          lastPageIdx = -1
          lastChunkPage = undefined
          lastRowPage = undefined
        }
      } else {
        ch = chunkOf(id)
        if (ch === undefined) continue
        row = ch.rowDirDirty
          ? binarySearchRow(ch.ids, ch === curChunk && id > prevId ? dirtyLo : 0, ch.len, id)
          : getRow(id)
        clearLoc(id)
      }
      if (hasScopes) clearEntityScope(id)

      if (ch === curChunk) {
        if (row < prevRow) runSorted = false
        prevRow = row
        prevId = id
        dirtyLo = row + 1
        scratchDeadRows[runCount] = row
        scratchDeadIds[runCount] = id
        runCount++
      } else {
        if (curChunk !== undefined) {
          flushDestroyRun(curChunk, runCount, runSorted, now, rec)
        }
        curChunk = ch
        scratchDeadRows[0] = row
        scratchDeadIds[0] = id
        runCount = 1
        runSorted = true
        prevRow = row
        prevId = id
        dirtyLo = row + 1
      }
    }

    if (curChunk !== undefined) {
      flushDestroyRun(curChunk, runCount, runSorted, now, rec)
    }

    for (let a = 0; a < scratchTouchedArchs.length; a++) {
      coalesceArchetypeChunks(scratchTouchedArchs[a]!)
    }
    scratchTouchedArchs.length = 0
  }

  /**
   * Batch insert/remove optimization for `add_remove`: when a run of consecutive
   * commands adds or removes the exact same single component descriptor on
   * entities in ascending id order from the same chunk, migrate in one linear pass!
   */
  const removeSingleBatch = (
    ids: ReadonlyArray<number>,
    start: number,
    end: number,
    descriptor: ComponentDescriptor
  ): void => {
    if (hooks !== undefined || end - start <= 1) {
      for (let i = start; i < end; i++) removeComponent(ids[i]!, descriptor)
      return
    }
    const ord = ordinalOf(descriptor)
    // Group consecutive live entities belonging to the same chunk that holds `ord`.
    let i = start
    while (i < end) {
      const firstId = ids[i]!
      const srcChunk = chunkOf(firstId)
      if (srcChunk === undefined || srcChunk.arch.ordToLocal[ord] === -1) {
        i++
        continue
      }
      const srcArch = srcChunk.arch
      const dstArch = archetypeRemoveOrdinal(srcArch, ord)
      // Check whole-chunk fast path: all `srcChunk.len` rows removed in ascending order and dstArch has no overlapping ids!
      if (
        getRow(firstId) === 0
        && i + srcChunk.len <= end
        && (dstArch.chunks.length === 0 || firstId > dstArch.chunks[dstArch.chunks.length - 1]!.ids[dstArch.chunks[dstArch.chunks.length - 1]!.len - 1]!)
      ) {
        let allMatch = true
        const len = srcChunk.len
        for (let r = 0; r < len; r++) {
          if (ids[i + r] !== srcChunk.ids[r]) {
            allMatch = false
            break
          }
        }
        if (allMatch) {
          if (newestMark !== undefined) {
            cp!.keepChunkStruct(srcChunk)
            cp!.keepArch(dstArch)
          }
          // Move entire chunk's surviving columns into a chunk of dstArch in one tight pass!
          const dstChunk = allocChunk(dstArch, srcChunk.wideIds, len)
          const dstCap = dstChunk.cap
          dstChunk.len = len
          if (srcChunk.wideIds) {
            ;(dstChunk.ids as Float64Array).set((srcChunk.ids as Float64Array).subarray(0, len))
          } else {
            ;(dstChunk.ids as Int32Array).set((srcChunk.ids as Int32Array).subarray(0, len))
          }
          for (let r = 0; r < len; r++) updateLocRow(dstChunk.ids[r]!, dstChunk.id, r)
          const dstOrds = dstArch.ordinals
          for (let dk = 0; dk < dstOrds.length; dk++) {
            const o = dstOrds[dk]!
            const sk = srcArch.ordToLocal[o]!
            const kind = compKinds[o]!
            if (kind === COMP_SCALAR) {
              const sc = srcArch.compStartCol[o]!
              const dc = dstArch.compStartCol[o]!
              dstChunk.cols[dc] = copyColumn(srcChunk.cols[sc]!, dstArch.colRepr[dc]!, len, dstCap, dstChunk.cols[dc])
            } else if (kind === COMP_STRUCT) {
              const sc = srcArch.compStartCol[o]!
              const dc = dstArch.compStartCol[o]!
              const fLen = compStructFields[o]!.length
              for (let f = 0; f < fLen; f++) {
                dstChunk.cols[dc + f] = copyColumn(srcChunk.cols[sc + f]!, dstArch.colRepr[dc + f]!, len, dstCap, dstChunk.cols[dc + f])
              }
            }
            dstChunk.defaultAddedTick[dk] = srcChunk.defaultAddedTick[sk]!
            const srcAdded = srcChunk.added[sk]
            if (srcAdded !== undefined) {
              const nextAd = new Float64Array(dstCap)
              nextAd.set(srcAdded.subarray(0, len))
              dstChunk.added[dk] = nextAd
            }
            const srcChanged = srcChunk.changed[sk]
            if (srcChanged !== undefined) {
              const nextCh = new Float64Array(dstCap)
              nextCh.set(srcChanged.subarray(0, len))
              dstChunk.changed[dk] = nextCh
            }
          }
          // Remove emptied srcChunk.
          srcChunk.len = 0
          srcChunk.structVersion += 1
          const cIdx = srcArch.chunks.indexOf(srcChunk)
          if (cIdx >= 0) srcArch.chunks.splice(cIdx, 1)
          retireChunk(srcChunk)
          srcArch.entityCount -= len
          srcArch.chunkEpoch += 1
          // Append dstChunk.
          dstArch.chunks.push(dstChunk)
          dstArch.entityCount += len
          dstArch.chunkEpoch += 1
          structEpoch += 1
          memberCounts[ord] = memberCounts[ord]! - len
          componentVersions[ord] = componentVersions[ord]! + len
          if (recording) {
            const log = logFor(removedLogs, ord, true)
            for (let r = 0; r < len; r++) appendLog(log, dstChunk.ids[r]!, tick)
          }
          i += len
          continue
        }
      }
      removeComponent(firstId, descriptor)
      i++
    }
  }

  /**
   * Whole-chunk batch insert when consecutive commands insert the same single
   * component onto every row of a chunk in ascending id order.
   */
  const insertSingleBatch = (
    ids: ReadonlyArray<number>,
    vals: ReadonlyArray<unknown>,
    start: number,
    end: number,
    descriptor: ComponentDescriptor
  ): void => {
    if (hooks !== undefined || end - start <= 1) {
      for (let i = start; i < end; i++) writeComponent(ids[i]!, descriptor, vals[i])
      return
    }
    const ord = ordinalOf(descriptor)
    let i = start
    while (i < end) {
      const firstId = ids[i]!
      const srcChunk = chunkOf(firstId)
      if (srcChunk === undefined) {
        i++
        continue
      }
      const srcArch = srcChunk.arch
      if (srcArch.ordToLocal[ord] !== -1) {
        writeComponent(firstId, descriptor, vals[i])
        i++
        continue
      }
      const dstArch = archetypeAddOrdinal(srcArch, ord)
      const len = srcChunk.len
      if (
        getRow(firstId) === 0
        && i + len <= end
        && (dstArch.chunks.length === 0 || firstId > dstArch.chunks[dstArch.chunks.length - 1]!.ids[dstArch.chunks[dstArch.chunks.length - 1]!.len - 1]!)
      ) {
        let allMatch = true
        for (let r = 0; r < len; r++) {
          if (ids[i + r] !== srcChunk.ids[r]) {
            allMatch = false
            break
          }
        }
        if (allMatch) {
          if (newestMark !== undefined) {
            cp!.keepChunkStruct(srcChunk)
            cp!.keepArch(dstArch)
          }
          const dstChunk = allocChunk(dstArch, srcChunk.wideIds, len)
          const dstCap = dstChunk.cap
          dstChunk.len = len
          if (srcChunk.wideIds) {
            ;(dstChunk.ids as Float64Array).set((srcChunk.ids as Float64Array).subarray(0, len))
          } else {
            ;(dstChunk.ids as Int32Array).set((srcChunk.ids as Int32Array).subarray(0, len))
          }
          for (let r = 0; r < len; r++) updateLocRow(dstChunk.ids[r]!, dstChunk.id, r)
          const srcOrds = srcArch.ordinals
          for (let sk = 0; sk < srcOrds.length; sk++) {
            const o = srcOrds[sk]!
            const dk = dstArch.ordToLocal[o]!
            const kind = compKinds[o]!
            if (kind === COMP_SCALAR) {
              const sc = srcArch.compStartCol[o]!
              const dc = dstArch.compStartCol[o]!
              dstChunk.cols[dc] = copyColumn(srcChunk.cols[sc]!, dstArch.colRepr[dc]!, len, dstCap, dstChunk.cols[dc])
            } else if (kind === COMP_STRUCT) {
              const sc = srcArch.compStartCol[o]!
              const dc = dstArch.compStartCol[o]!
              const fLen = compStructFields[o]!.length
              for (let f = 0; f < fLen; f++) {
                dstChunk.cols[dc + f] = copyColumn(srcChunk.cols[sc + f]!, dstArch.colRepr[dc + f]!, len, dstCap, dstChunk.cols[dc + f])
              }
            }
            dstChunk.defaultAddedTick[dk] = srcChunk.defaultAddedTick[sk]!
            if (srcChunk.added[sk] !== undefined) {
              const nextAd = new Float64Array(dstCap)
              nextAd.set(srcChunk.added[sk]!.subarray(0, len))
              dstChunk.added[dk] = nextAd
            }
            if (srcChunk.changed[sk] !== undefined) {
              const nextCh = new Float64Array(dstCap)
              nextCh.set(srcChunk.changed[sk]!.subarray(0, len))
              dstChunk.changed[dk] = nextCh
            }
          }
          // Fill the newly added component column(s).
          const newLocal = dstArch.ordToLocal[ord]!
          dstChunk.defaultAddedTick[newLocal] = tick
          for (let r = 0; r < len; r++) {
            writeInitComponent(dstChunk, r, ord, vals[i + r])
          }
          if (changedLogFrom[ord] !== undefined) {
            const log = logFor(changedLogs, ord, false)
            for (let r = 0; r < len; r++) appendLog(log, dstChunk.ids[r]!, tick)
          }
          // Remove emptied srcChunk.
          srcChunk.len = 0
          srcChunk.structVersion += 1
          const cIdx = srcArch.chunks.indexOf(srcChunk)
          if (cIdx >= 0) srcArch.chunks.splice(cIdx, 1)
          retireChunk(srcChunk)
          srcArch.entityCount -= len
          srcArch.chunkEpoch += 1
          // Append dstChunk.
          dstArch.chunks.push(dstChunk)
          dstArch.entityCount += len
          dstArch.chunkEpoch += 1
          structEpoch += 1
          memberCounts[ord] = memberCounts[ord]! + len
          componentVersions[ord] = componentVersions[ord]! + len
          i += len
          continue
        }
      }
      writeComponent(firstId, descriptor, vals[i])
      i++
    }
  }

  // --- Frame & tick advancement ---
  const advanceTick = (): number => {
    tick += 1
    return tick
  }

  const advanceFrame = (): number => {
    const boundary = frameStart
    if (frameStart > 0) {
      if (anyChangedLog) {
        for (let i = 0; i < changedLogs.length; i++) {
          const log = changedLogs[i]
          if (log !== undefined) trimLog(log, frameStart)
        }
      }
      if (anyRemovedLog) {
        for (let ordinal = 0; ordinal < removedLogs.length; ordinal++) {
          const log = removedLogs[ordinal]
          if (log !== undefined) trimHeldLog(log, frameStart, removedReaders[ordinal], lifecycleCapacity)
        }
      }
      if (despawnedLog.base !== despawnedLog.tailPos) {
        trimHeldLog(despawnedLog, frameStart, despawnedReaders, lifecycleCapacity)
      }
      retainedAfter = Math.max(retainedAfter, frameStart)
    }
    frameStart = tick
    return boundary
  }

  const entriesSince = (log: TickLog | undefined, since: number): ReadonlyArray<number> => {
    if (log === undefined || log.base === log.tailPos) return noSources
    const startPos = firstAfterPos(log, since)
    if (startPos >= log.tailPos) return noSources
    const startIdx = log.head + (startPos - log.base)
    return log.ids.slice(startIdx)
  }

  const setNextEntity = (value: number, _ids?: ReadonlySet<number>): void => {
    nextEntity = value
  }

  const has = (id: number, ordinal: number): boolean => {
    const ch = chunkOf(id)
    return ch !== undefined && ch.arch.ordToLocal[ordinal] !== -1
  }

  const forEachHeld = (id: number, visit: (ordinal: number) => void): void => {
    const ch = chunkOf(id)
    if (ch === undefined) return
    const ords = ch.arch.ordinals
    for (let i = 0; i < ords.length; i++) visit(ords[i]!)
  }

  const valueAt = (id: number, ordinal: number): unknown => {
    const ch = chunkOf(id)
    if (ch === undefined || ch.arch.ordToLocal[ordinal] === -1) return ABSENT
    return readChunkValue(ch, getRow(id), ordinal)
  }

  const trackChanges = (ordinal: number): void => {
    if (changedLogFrom[ordinal] !== undefined) return
    changedLogFrom[ordinal] = tick
    // Materialize lazy added/changed tick arrays on existing chunks holding `ordinal`.
    for (let a = 0; a < archetypes.length; a++) {
      const arch = archetypes[a]!
      const local = arch.ordToLocal[ordinal]!
      if (local < 0) continue
      const chunks = arch.chunks
      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci]!
        if (ch.len === 0) continue
        ensureAddedArray(ch, local)
        ensureChangedArray(ch, local)
      }
    }
  }

  const addedSinceChunk = (chunk: Chunk, row: number, ordinal: number, since: number): boolean => {
    const local = chunk.arch.ordToLocal[ordinal]!
    return local >= 0 && getAddedTick(chunk, local, row) > since
  }

  const changedSinceChunk = (chunk: Chunk, row: number, ordinal: number, since: number): boolean => {
    const local = chunk.arch.ordToLocal[ordinal]!
    return local >= 0 && getChangedTick(chunk, local, row) > since
  }

  const addedSinceId = (id: number, ordinal: number, since: number): boolean => {
    const ch = chunkOf(id)
    return ch !== undefined && addedSinceChunk(ch, getRow(id), ordinal, since)
  }

  const changedSinceId = (id: number, ordinal: number, since: number): boolean => {
    const ch = chunkOf(id)
    return ch !== undefined && changedSinceChunk(ch, getRow(id), ordinal, since)
  }

  const entityIdOf = (id: number): Entity.EntityId<any> => makeEntityId(id)

  /** Fused tick + transaction + invocation entry for compiled systems (cuts V8 call depth for fast tier-up). */
  const enterStep = (needsInvocation: boolean): number => {
    tick += 1
    if (needsInvocation) {
      transaction += 1
      reservationStart = nextEntity
      inTransaction = true
      transactionState.id = transaction
      transactionState.active = true
      if (invocation.depth === 0) {
        invocation.serial = nextRunSerial++
        invocation.depth = 1
      } else {
        beginRun()
      }
    }
    return tick
  }

  /** Fused invocation exit + fast-path transaction commit for compiled systems. */
  const exitStep = (needsInvocation: boolean): void => {
    if (!needsInvocation) return
    if (invocation.depth === 1) {
      invocation.depth = 0
      invocation.serial = 0
    } else {
      endRun()
    }
    if (
      stagedWrites.length === 0
      && sparseCount === 0
      && newestMark === undefined
      && !inPhase
      && !freezesValues
      && !anyChangedLog
      && !anyChangedArray
      && !dirtyHasObj
    ) {
      inTransaction = false
      transactionState.active = false
      dirtyColCount = 0
    } else {
      commitTransaction()
    }
  }

  return {
    // Directory & entity lookup
    isLive,
    hasRecord: isLive,
    recordCount: (): number => liveEntityCount,
    chunkOf,
    chunkIdOf: getChunkId,
    rowOf: getRow,
    has,
    forEachHeld,
    valueAt,
    readChunkValue,
    writeChunkValueInTx,
    entityIdOf,

    // Component & archetype metadata
    archetypes: archetypes as ReadonlyArray<Archetype>,
    emptyArchetype,
    ordinalOf,
    descriptorAt: (ordinal: number): ComponentDescriptor => descriptors[ordinal]!,
    nameAt,
    compKindAt: (ordinal: number): number => compKinds[ordinal]!,
    structFieldsAt: (ordinal: number): ReadonlyArray<string> | undefined => compStructFields[ordinal],
    memberCount: (ordinal: number): number => memberCounts[ordinal]!,
    archetypeEpoch: (): number => archetypeEpoch,
    structEpoch: (): number => structEpoch,
    componentVersion: (ordinal: number): number => componentVersions[ordinal]!,
    relationVersion: (key: symbol): number => relationVersions.get(key) ?? 0,
    entitiesVersion: (): number => entitiesVersion,
    timeline: (): number => timeline,

    // Run stack & transactions
    freezesValues,
    /** A debug runtime's watcher of rejected raw writes; read only by a `setRaw` or `updateRaw` that failed. */
    failedWrite,
    invocation,
    beginRun,
    endRun,
    isRunActive,
    enterStep,
    exitStep,
    transactionState: transactionState as Readonly<TransactionState>,
    saveChunkColumn,
    saveGenericColumn,
    saveF64Column,
    /** How many generic columns have had their length noted for a column watch. For tests: a release runtime notes none. */
    notedColumnLengths: (): number => debugCtrl?.notedColumnLengths() ?? 0,
    watchTransaction: (): void => debugCtrl?.watchTransaction(),
    reportWritesPastCount: (): void => debugCtrl?.reportWritesPastCount(),
    /** For a debug runtime's command queue: a value a spawn or insert is about to store. Absent in a release runtime. */
    watchSpawnedValue: debugCtrl?.columnWatch === undefined
      ? undefined
      : (ordinal: number, value: unknown): void => debugCtrl.watchNumberWrite(ordinal, value, false),
    isColumnF64: (ordinal: number, fieldIdx = -1): boolean =>
      fieldIdx < 0 ? compProvenNumeric[ordinal] === true : compStructFieldNumeric[ordinal]?.[fieldIdx] === true,
    hasStagedWrites: (): boolean => stagedWrites.length > 0,
    /** How many staged write columns are registered. For tests: a system's `queries.x.each()` calls must not grow it without bound, and it is 0 between runs. */
    stagedWriteCount: (): number => stagedWrites.length,
    registerStagedWrite,
    flushStagedWrites,
    flushStagedComponent,
    flushStagedColumn,
    flushStagedRow,
    refreshStagedRow,
    beginTransaction,
    commitTransaction,
    rollbackTransaction,
    forEachJournaled,

    // Allocation & structural mutations
    isExhaustion: (defect: unknown): boolean => exhausted !== undefined && exhausted === defect,
    reservationFailed: (): boolean => exhausted !== undefined,
    allocateEntity,
    spawnEntity,
    spawnBatch,
    writeComponent,
    insertComponents,
    insertSingleBatch,
    removeComponent,
    removeComponents,
    removeSingleBatch,
    destroyEntity,
    destroyBatch,
    assignEntityScope,
    destroyEntityScope,

    // Phases
    beginPhase,
    commitPhase: clearPhase,
    rollbackPhase,
    /** Lazily attached checkpoint controller (present only when `Checkpoint.make` is used). */
    checkpointController: (): WorldCheckpointController | undefined => cp,

    // Relations
    relationDefinitions,
    tryRelate,
    unrelate,
    reorderChildren,
    relationTarget,
    relatedSourceIds,
    relatedSourcesMap,
    setDroppedEdge: (next: (sourceId: number, relation: Relation.Relation.Any, targetId: number) => void): void => {
      droppedEdge = next
    },
    setHooks: (next: WorldHooks | undefined): void => {
      hooks = next
      hookDepth = 0
    },

    // Lifecycle & change tracking
    advanceTick,
    advanceFrame,
    currentTick: (): number => tick,
    retainedAfter: (): number => retainedAfter,
    addedSinceChunk,
    changedSinceChunk,
    addedSinceId,
    changedSinceId,
    trackChanges,
    changedCandidatesView: (ordinal: number, since: number): CandidateSlice | undefined => {
      const from = changedLogFrom[ordinal]
      if (from === undefined || since < from || since < retainedAfter) return undefined
      const log = changedLogs[ordinal]
      if (log === undefined || log.base === log.tailPos) return { ids: emptyArray, start: 0, end: 0 }
      const startPos = firstAfterPos(log, since)
      if (startPos >= log.tailPos) return { ids: emptyArray, start: 0, end: 0 }
      return { ids: log.ids, start: log.head + (startPos - log.base), end: log.ids.length }
    },
    matchInterval: (ordinal: number, since: number, ranges: Float64Array, at: number): boolean | undefined => {
      const from = changedLogFrom[ordinal]
      if (from === undefined || since < from || since < retainedAfter) return undefined
      const log = changedLogs[ordinal]
      const start = log === undefined ? 0 : firstAfterPos(log, since)
      const end = log?.tailPos ?? 0
      const version = componentVersions[ordinal]!
      if (ranges[at] === start && ranges[at + 1] === end && ranges[at + 2] === version) return true
      ranges[at] = start
      ranges[at + 1] = end
      ranges[at + 2] = version
      return false
    },
    removedSince: (ordinal: number, since: number): ReadonlyArray<number> => entriesSince(removedLogs[ordinal], since),
    despawnedSince: (since: number): ReadonlyArray<number> => entriesSince(despawnedLog, since),
    registerRemovedReader: (ordinal: number, reader: LifecycleCursor): void => {
      let readers = removedReaders[ordinal]
      if (readers === undefined) removedReaders[ordinal] = readers = new Set()
      readers.add(reader)
    },
    registerDespawnedReader: (reader: LifecycleCursor): void => {
      despawnedReaders.add(reader)
    },
    unregisterLifecycleReader: (reader: LifecycleCursor): void => {
      for (const readers of removedReaders) readers?.delete(reader)
      despawnedReaders.delete(reader)
    },
    removedLagged: (ordinal: number, since: number, registeredAt: number): boolean => {
      const log = removedLogs[ordinal]
      return Math.max(log?.droppedThrough ?? 0, replacedAt) > Math.max(since, registeredAt)
    },
    despawnedLagged: (since: number, registeredAt: number): boolean =>
      Math.max(despawnedLog.droppedThrough, replacedAt) > Math.max(since, registeredAt),

    // Internal hosts for optional Snapshot and Checkpoint modules
    _snapshotHost: {
      archetypes,
      descriptors,
      relationDefinitions,
      relationTargets,
      relatedSources,
      scopeMembers,
      scopeByEntity,
      removedLogs,
      despawnedLog,
      locChunkPages,
      locRowPages,
      locPageCounts,
      freeLocChunkPages,
      freeLocRowPages,
      sparseLoc,
      chunksById,
      freeChunkIds,
      retiredChunkIds,
      memberCounts,
      componentVersions,
      changedLogFrom,
      changedLogs,
      scratchOrds,
      scratchVals,
      getLiveEntityCount: () => liveEntityCount,
      setLiveEntityCount: (v: number) => { liveEntityCount = v },
      setDirtyRowChunkCount: (v: number) => { dirtyRowChunkCount = v },
      getTick: () => tick,
      bumpTimeline: () => { timeline += 1 },
      bumpEntitiesVersion: () => { entitiesVersion += 1 },
      bumpStructEpoch: () => { structEpoch += 1 },
      getActiveRelations: () => activeRelations,
      setActiveRelations: (v: number) => { activeRelations = v },
      setReplacedAt: (v: number) => { replacedAt = v },
      getHooks: () => hooks,
      getDroppedEdge: () => droppedEdge,
      setDroppedEdgeRaw: (fn) => { droppedEdge = fn },
      setRecording: (v: boolean) => { recording = v },
      readChunkValue,
      destroyEntity,
      pushF64,
      bumpRelation,
      getOrCreateArchetype,
      insertRowSlot,
      writeInitComponent,
      setAddedTick,
      logForChanged: (ord: number) => logFor(changedLogs, ord, false)
    } satisfies WorldSnapshotHost,
    _checkpointHost: {
      archetypes,
      chunksById,
      freeChunkIds,
      retiredChunkIds,
      spareArrCols,
      removedLogs,
      despawnedLog,
      memberCounts,
      componentVersions,
      relationTargets,
      relatedSources,
      scopeMembers,
      scopeByEntity,
      getAnyRemovedLog: () => anyRemovedLog,
      getTick: () => tick,
      incTick: () => { tick += 1; return tick },
      getFrameStart: () => frameStart,
      setFrameStart: (v: number) => { frameStart = v },
      getNextEntity: () => nextEntity,
      setNextEntity: (v: number) => { nextEntity = v },
      bumpTimeline: () => { timeline += 1 },
      bumpEntitiesVersion: () => { entitiesVersion += 1 },
      bumpStructEpoch: () => { structEpoch += 1 },
      getDirtyRowChunkCount: () => dirtyRowChunkCount,
      setDirtyRowChunkCount: (v: number) => { dirtyRowChunkCount = v },
      getActiveRelations: () => activeRelations,
      setActiveRelations: (v: number) => { activeRelations = v },
      getTransaction: () => transaction,
      getSparseCount: () => sparseCount,
      setNewestMark: (mark: WorldMark | undefined) => { newestMark = mark },
      setController: (ctrl: WorldCheckpointController) => { cp = ctrl },
      popF64,
      pushF64,
      replaySparseIntoBefore,
      clearLoc,
      setLoc,
      chunkOf,
      retireChunk,
      bumpRelation
    } satisfies WorldCheckpointHost,
    nextEntityValue: (): number => nextEntity,
    setNextEntity
  }
}
