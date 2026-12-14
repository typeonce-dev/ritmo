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
import type { WorldCheckpointController } from "./worldCheckpoints.ts"
import type { WorldDebugConfig, WorldDebugController } from "./debugWorld.ts"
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

const COALESCE_MAX = (CHUNK_CAP * 3) >> 2

/** Bitmask flags for `WorldState.slowCommitMask`. */
export const SLOW_FREEZE = 1
export const SLOW_PHASE = 2
export const SLOW_CHANGED_LOG = 4
export const SLOW_CHANGED_ARR = 8

/**
 * Monomorphic world state container.
 *
 * V8 Node 22 invariant: the 16 hottest fields sit first (slots #0-#15) so they
 * remain in-object, and every optional hook slot is initialized to `undefined`
 * in the constructor so every world shares one hidden class.
 */
export class WorldState {
  // === HOT SLOTS #0-#15 (in-object in V8 Node 22) ===
  readonly locChunkPages: Array<Int32Array | undefined> = []
  readonly locRowPages: Array<Int32Array | undefined> = []
  readonly chunksById: Array<Chunk | undefined> = []
  dirtyRowChunkCount = 0
  tick = 0
  transaction = 0
  inTransaction = false
  dirtyColCount = 0
  dirtyHasObj = false
  sparseCount = 0
  slowCommitMask = 0
  newestMark: WorldMark | undefined = undefined
  readonly invocation: { serial: number; depth: number } = { serial: 0, depth: 0 }
  readonly transactionState: TransactionState = { id: 0, active: false }
  readonly dirtyChunks: Array<Chunk> = []
  readonly dirtyCols: Array<number> = []

  // === CORE STATE & METADATA ===
  readonly freezesValues: boolean
  readonly lifecycleCapacity: number
  nextEntity = 1
  liveEntityCount = 0
  readonly ordinals = new Map<symbol, number>()
  readonly descriptors: Array<ComponentDescriptor> = []
  readonly compKinds: Array<number> = []
  readonly compStructFields: Array<ReadonlyArray<string> | undefined> = []
  readonly compProvenNumeric: Array<boolean> = []
  readonly compStructFieldNumeric: Array<ReadonlyArray<boolean> | undefined> = []
  readonly memberCounts: Array<number> = []
  readonly componentVersions: Array<number> = []
  readonly archetypes: Array<Archetype> = []
  readonly archetypesByKey = new Map<string, Archetype>()
  readonly emptyArchetype: Archetype
  archetypeEpoch = 0
  structEpoch = 0
  entitiesVersion = 0
  timeline = 0

  // === DIRECTORY & CHUNK POOLS ===
  readonly locPageCounts: Array<number> = []
  readonly freeLocChunkPages: Array<Int32Array> = []
  readonly freeLocRowPages: Array<Int32Array> = []
  readonly sparseLoc = new Map<number, { chunkId: number; row: number }>()
  readonly freeChunkIds: Array<number> = []
  readonly retiredChunkIds = new Map<number, number>()
  readonly spareF64ByCap: Array<Array<Float64Array>> = [[], [], [], [], [], [], [], [], []]
  readonly spareArrCols: Array<Array<unknown>> = []

  // === CHANGE & LIFECYCLE LOGS ===
  readonly changedLogs: Array<TickLog | undefined> = []
  readonly changedLogFrom: Array<number | undefined> = []
  anyChangedLog = false
  anyChangedArray = false
  anyRemovedLog = false
  readonly removedLogs: Array<TickLog | undefined> = []
  readonly despawnedLog: TickLog = makeLog()
  readonly removedReaders: Array<Set<LifecycleCursor> | undefined> = []
  readonly despawnedReaders = new Set<LifecycleCursor>()
  replacedAt = 0
  recording = true
  retainedAfter = 0
  frameStart = 0

  // === RELATIONS & SCOPES ===
  readonly relationTargets = new Map<symbol, Map<number, number>>()
  readonly relatedSources = new Map<symbol, Map<number, Array<number>>>()
  readonly relationVersions = new Map<symbol, number>()
  readonly relationDefinitions: ReadonlyArray<Relation.Relation.Any>
  activeRelations = 0
  readonly scopeByEntity = new Map<number, symbol>()
  readonly scopeMembers = new Map<symbol, Set<number>>()

  // === RUN STACK, SPARSE LOG, STAGED WRITES, SCRATCH ===
  nextRunSerial = 1
  readonly runStack: Array<number> = []
  readonly sparseChunks: Array<Chunk> = []
  readonly sparseCols: Array<number> = []
  readonly sparseRows: Array<number> = []
  readonly sparseOlds: Array<unknown> = []
  readonly stagedWrites: Array<StagedWrite> = []
  readonly stagedByOrdinal: Array<Array<StagedWrite> | undefined> = []
  readonly scratchOrds: Array<number> = []
  readonly scratchVals: Array<unknown> = []
  readonly scratchDeadRows: Array<number> = []
  readonly scratchDeadIds: Array<number> = []
  readonly scratchTouchedArchs: Array<Archetype> = []
  readonly singleDeadRow: Array<number> = [0]

  // === EXIT PHASES ===
  phase = 0
  inPhase = false
  readonly phaseChunks: Array<Chunk> = []
  readonly phaseColSnapshots: Array<Array<Float64Array | Array<unknown>>> = []
  readonly phaseReprSnapshots: Array<Uint8Array> = []
  readonly phaseChangedSnapshots: Array<Array<Float64Array | undefined>> = []
  phaseReservationStart = 1
  reservationStart = 1

  // === OPTIONAL HOOKS (all initialized to undefined in constructor) ===
  cp: WorldCheckpointController | undefined = undefined
  debugCtrl: WorldDebugController | undefined = undefined
  freezeValue: ((value: unknown) => void) | undefined = undefined
  failedWrite: WatchFailure | undefined = undefined
  hooks: WorldHooks | undefined = undefined
  droppedEdge: ((sourceId: number, relation: Relation.Relation.Any, targetId: number) => void) | undefined = undefined
  hookDepth = 0
  exhausted: object | undefined = undefined

  constructor(
    schema: Schema.Any,
    lifecycleCapacity: number,
    debugConfig: WorldDebugConfig | undefined,
    failedWrite: WatchFailure | undefined
  ) {
    this.lifecycleCapacity = lifecycleCapacity
    this.freezesValues = debugConfig?.freezesValues === true
    if (this.freezesValues) this.slowCommitMask |= SLOW_FREEZE
    this.failedWrite = failedWrite
    this.relationDefinitions = Object.values(schema.relations) as ReadonlyArray<Relation.Relation.Any>
    for (const descriptor of Object.values(schema.components) as ReadonlyArray<ComponentDescriptor>) {
      ordinalOf(this, descriptor)
    }
    this.emptyArchetype = getOrCreateArchetype(this, [])
    if (debugConfig !== undefined) {
      const ctrl = debugConfig.attach(this)
      this.debugCtrl = ctrl
      this.freezeValue = ctrl.freeze
    }
  }
}

/**
 * Creates a new chunked ordered archetype world for `schema`.
 */
export const makeWorld = <S extends Schema.Any>(
  schema: S,
  lifecycleCapacity: number,
  debugConfig: WorldDebugConfig | undefined = undefined,
  failedWrite: WatchFailure | undefined = undefined
): WorldState => new WorldState(schema, lifecycleCapacity, debugConfig, failedWrite)

export const ordinalOf = (w: WorldState, descriptor: ComponentDescriptor): number => {
  const known = w.ordinals.get(descriptor.key)
  if (known !== undefined) return known
  const ordinal = w.descriptors.length
  w.ordinals.set(descriptor.key, ordinal)
  w.descriptors.push(descriptor)
  const fields = structFieldsOf(descriptor)
  if (isTag(descriptor)) {
    w.compKinds.push(COMP_TAG)
    w.compStructFields.push(undefined)
    w.compProvenNumeric.push(false)
    w.compStructFieldNumeric.push(undefined)
  } else if (fields !== undefined) {
    w.compKinds.push(COMP_STRUCT)
    w.compStructFields.push(fields)
    w.compProvenNumeric.push(false)
    w.compStructFieldNumeric.push(structFieldNumericOf(descriptor) ?? fields.map(() => false))
  } else {
    w.compKinds.push(COMP_SCALAR)
    w.compStructFields.push(undefined)
    w.compProvenNumeric.push(isProvenNumeric(descriptor))
    w.compStructFieldNumeric.push(undefined)
  }
  w.memberCounts.push(0)
  w.componentVersions.push(0)
  // Extend existing archetypes' ordToLocal & compStartCol if a dynamic component appeared after archetype creation.
  if (w.archetypes.length > 0) {
    for (let a = 0; a < w.archetypes.length; a++) {
      const arch = w.archetypes[a]!
      const nextLocal = new Int32Array(w.descriptors.length).fill(-1)
      nextLocal.set(arch.ordToLocal)
      const nextCol = new Int32Array(w.descriptors.length).fill(-1)
      nextCol.set(arch.compStartCol)
      ;(arch as { ordToLocal: Int32Array }).ordToLocal = nextLocal
      ;(arch as { compStartCol: Int32Array }).compStartCol = nextCol
    }
  }
  return ordinal
}

export const nameAt = (w: WorldState, ordinal: number): string => w.descriptors[ordinal]?.name ?? `component #${ordinal}`

export const getChunkId = (w: WorldState, id: number): number => {
  if (id < DENSE_ID_LIMIT) {
    if (id < 0) return -1
    const page = w.locChunkPages[id >>> LOC_PAGE_BITS]
    return page === undefined ? -1 : page[id & LOC_PAGE_MASK]!
  }
  const entry = w.sparseLoc.get(id)
  return entry === undefined ? -1 : entry.chunkId
}

export const binarySearchRow = (ids: Int32Array | Float64Array, lo: number, hi: number, target: number): number => {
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

export const repairChunkRowDir = (w: WorldState, ch: Chunk): void => {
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
        lastRowPage = w.locRowPages[pIdx]!
      }
      lastRowPage![id & LOC_PAGE_MASK] = r
    } else {
      const entry = w.sparseLoc.get(id)
      if (entry !== undefined) entry.row = r
    }
  }
  ch.rowDirDirty = false
  ch.rowDirLookups = 0
  w.dirtyRowChunkCount -= 1
}

export const resolveDirtyRow = (w: WorldState, ch: Chunk, id: number): number => {
  if (ch.rowDirLookups >= 16) {
    repairChunkRowDir(w, ch)
    if (id < DENSE_ID_LIMIT) return w.locRowPages[id >>> LOC_PAGE_BITS]![id & LOC_PAGE_MASK]!
    return w.sparseLoc.get(id)!.row
  }
  ch.rowDirLookups += 1
  return binarySearchRow(ch.ids, 0, ch.len, id)
}

export const getRowSlow = (w: WorldState, id: number): number => {
  if (id < DENSE_ID_LIMIT) {
    if (id < 0) return -1
    const pIdx = id >>> LOC_PAGE_BITS
    const page = w.locChunkPages[pIdx]
    if (page === undefined) return -1
    const slot = id & LOC_PAGE_MASK
    const cid = page[slot]!
    if (cid < 0) return -1
    const ch = w.chunksById[cid]!
    return ch.rowDirDirty ? resolveDirtyRow(w, ch, id) : w.locRowPages[pIdx]![slot]!
  }
  const entry = w.sparseLoc.get(id)
  if (entry === undefined) return -1
  if (w.dirtyRowChunkCount === 0) return entry.row
  const ch = w.chunksById[entry.chunkId]!
  return ch.rowDirDirty ? resolveDirtyRow(w, ch, id) : entry.row
}

export const getRow = (w: WorldState, id: number): number => {
  if (w.dirtyRowChunkCount === 0 && id >= 0 && id < DENSE_ID_LIMIT) {
    const pIdx = id >>> LOC_PAGE_BITS
    const page = w.locChunkPages[pIdx]
    if (page === undefined) return -1
    const slot = id & LOC_PAGE_MASK
    return page[slot]! < 0 ? -1 : w.locRowPages[pIdx]![slot]!
  }
  return getRowSlow(w, id)
}

export const chunkOfSlow = (w: WorldState, id: number): Chunk | undefined => {
  const cid = getChunkId(w, id)
  return cid < 0 ? undefined : w.chunksById[cid]
}

export const chunkOf = (w: WorldState, id: number): Chunk | undefined => {
  if (id >= 0 && id < DENSE_ID_LIMIT) {
    const page = w.locChunkPages[id >>> LOC_PAGE_BITS]
    if (page === undefined) return undefined
    const cid = page[id & LOC_PAGE_MASK]!
    return cid < 0 ? undefined : w.chunksById[cid]
  }
  return chunkOfSlow(w, id)
}

export const isLive = (w: WorldState, id: number): boolean => getChunkId(w, id) >= 0

export const setLoc = (w: WorldState, id: number, chunkId: number, row: number): void => {
  if (id < DENSE_ID_LIMIT) {
    const pIdx = id >>> LOC_PAGE_BITS
    let cPage = w.locChunkPages[pIdx]
    let rPage = w.locRowPages[pIdx]
    if (cPage === undefined) {
      cPage = w.freeLocChunkPages.length > 0 ? w.freeLocChunkPages.pop()! : new Int32Array(LOC_PAGE_SIZE).fill(-1)
      rPage = w.freeLocRowPages.length > 0 ? w.freeLocRowPages.pop()! : new Int32Array(LOC_PAGE_SIZE)
      while (w.locChunkPages.length < pIdx) {
        w.locChunkPages.push(undefined)
        w.locRowPages.push(undefined)
        w.locPageCounts.push(0)
      }
      w.locChunkPages[pIdx] = cPage
      w.locRowPages[pIdx] = rPage
      w.locPageCounts[pIdx] = 0
    }
    const slot = id & LOC_PAGE_MASK
    if (cPage[slot] === -1) {
      w.locPageCounts[pIdx] = w.locPageCounts[pIdx]! + 1
      w.liveEntityCount += 1
    }
    cPage[slot] = chunkId
    rPage![slot] = row
    return
  }
  const prev = w.sparseLoc.get(id)
  if (prev === undefined) {
    w.liveEntityCount += 1
    w.sparseLoc.set(id, { chunkId, row })
  } else {
    prev.chunkId = chunkId
    prev.row = row
  }
}

export const updateLocRow = (w: WorldState, id: number, chunkId: number, row: number): void => {
  if (id < DENSE_ID_LIMIT) {
    const pIdx = id >>> LOC_PAGE_BITS
    const slot = id & LOC_PAGE_MASK
    w.locChunkPages[pIdx]![slot] = chunkId
    w.locRowPages[pIdx]![slot] = row
    return
  }
  const entry = w.sparseLoc.get(id)!
  entry.chunkId = chunkId
  entry.row = row
}

export const clearLoc = (w: WorldState, id: number): void => {
  if (id < DENSE_ID_LIMIT) {
    const pIdx = id >>> LOC_PAGE_BITS
    const cPage = w.locChunkPages[pIdx]
    if (cPage === undefined) return
    const slot = id & LOC_PAGE_MASK
    if (cPage[slot] === -1) return
    cPage[slot] = -1
    w.liveEntityCount -= 1
    const next = w.locPageCounts[pIdx]! - 1
    w.locPageCounts[pIdx] = next
    if (next === 0) {
      const rPage = w.locRowPages[pIdx]!
      w.locChunkPages[pIdx] = undefined
      w.locRowPages[pIdx] = undefined
      if (w.freeLocChunkPages.length < 32) {
        w.freeLocChunkPages.push(cPage)
        w.freeLocRowPages.push(rPage)
      }
    }
    return
  }
  if (w.sparseLoc.delete(id)) w.liveEntityCount -= 1
}

// --- Archetypes & Chunks ---
export const makeArchetypeKey = (ords: ReadonlyArray<number>): string => {
  if (ords.length === 0) return ""
  if (ords.length === 1) return `${ords[0]}`
  if (ords.length === 2) return `${ords[0]},${ords[1]}`
  if (ords.length === 3) return `${ords[0]},${ords[1]},${ords[2]}`
  if (ords.length === 4) return `${ords[0]},${ords[1]},${ords[2]},${ords[3]}`
  return ords.join(",")
}

export const getOrCreateArchetype = (w: WorldState, sortedOrds: ReadonlyArray<number>): Archetype => {
  const key = makeArchetypeKey(sortedOrds)
  const existing = w.archetypesByKey.get(key)
  if (existing !== undefined) return existing

  const numComps = w.descriptors.length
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
    const kind = w.compKinds[ord]!
    if (kind === COMP_TAG) {
      compStartCol[ord] = -2
    } else if (kind === COMP_SCALAR) {
      compStartCol[ord] = colCount
      colCount += 1
    } else {
      compStartCol[ord] = colCount
      colCount += w.compStructFields[ord]!.length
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
    const kind = w.compKinds[ord]!
    if (kind === COMP_SCALAR) {
      const numeric = w.compProvenNumeric[ord]!
      colOrdinal[c] = ord
      colLocalComp[c] = i
      colFieldIdx[c] = -1
      colRepr[c] = numeric ? REPR_F64 : REPR_OBJ
      colProvenNumeric[c] = numeric ? 1 : 0
      c += 1
    } else if (kind === COMP_STRUCT) {
      const fields = w.compStructFields[ord]!
      const numFlags = w.compStructFieldNumeric[ord]!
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
  for (let i = 0; i < sortedOrds.length; i++) nameList[i] = w.descriptors[sortedOrds[i]!]!.name
  nameList.sort()
  const canonicalNameKey = nameList.join("\0")

  const arch: Archetype = {
    id: w.archetypes.length,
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
  w.archetypes.push(arch)
  w.archetypesByKey.set(key, arch)
  w.archetypeEpoch += 1
  return arch
}

export const archetypeAddOrdinal = (w: WorldState, arch: Archetype, ord: number): Archetype => {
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
  const target = getOrCreateArchetype(w, next)
  arch.addEdges.set(ord, target)
  target.removeEdges.set(ord, arch)
  return target
}

export const archetypeRemoveOrdinal = (w: WorldState, arch: Archetype, ord: number): Archetype => {
  const local = arch.ordToLocal[ord]
  if (local === -1) return arch
  const cached = arch.removeEdges.get(ord)
  if (cached !== undefined) return cached
  const old = arch.ordinals
  const next = new Array<number>(old.length - 1)
  for (let i = 0; i < local!; i++) next[i] = old[i]!
  for (let i = local! + 1; i < old.length; i++) next[i - 1] = old[i]!
  const target = getOrCreateArchetype(w, next)
  arch.removeEdges.set(ord, target)
  target.addEdges.set(ord, arch)
  return target
}

export const popF64 = (w: WorldState, cap: number): Float64Array => {
  const bucket = w.spareF64ByCap[capBucket(cap)]!
  return bucket.length > 0 ? bucket.pop()! : new Float64Array(cap)
}

export const pushF64 = (w: WorldState, col: Float64Array): void => {
  const bucket = w.spareF64ByCap[capBucket(col.length)]
  if (bucket !== undefined && bucket.length < 32) bucket.push(col)
}

export const allocChunk = (w: WorldState, arch: Archetype, wideIds = false, initialCap = MIN_CHUNK_CAP): Chunk => {
  const cap = arch.chunks.length > 0 && initialCap < CHUNK_CAP ? CHUNK_CAP : nextChunkCap(initialCap)
  const id = w.freeChunkIds.length > 0 ? w.freeChunkIds.pop()! : w.chunksById.length
  const colCount = arch.colCount
  const cols = new Array<Float64Array | Array<unknown>>(colCount)
  const reprs = arch.colRepr
  for (let c = 0; c < colCount; c++) {
    cols[c] = reprs[c] === REPR_F64 ? popF64(w, cap) : []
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
  w.chunksById[id] = chunk
  return chunk
}

export const growChunk = (w: WorldState, chunk: Chunk, needed: number): void => {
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
      const nextCol = popF64(w, targetCap)
      nextCol.set(oldCol)
      chunk.cols[c] = nextCol
      pushF64(w, oldCol)
      const oldBefore = chunk.before[c] as Float64Array | undefined
      if (oldBefore !== undefined) {
        pushF64(w, oldBefore)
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

export const retireChunk = (w: WorldState, chunk: Chunk): void => {
  chunk.live = false
  if (chunk.rowDirDirty) {
    chunk.rowDirDirty = false
    chunk.rowDirLookups = 0
    w.dirtyRowChunkCount -= 1
  }
  w.chunksById[chunk.id] = undefined
  if (w.newestMark === undefined) {
    w.freeChunkIds.push(chunk.id)
    const reprs = chunk.arch.colRepr
    for (let c = 0; c < reprs.length; c++) {
      if (reprs[c] === REPR_F64) {
        const col = chunk.cols[c] as Float64Array | undefined
        if (col !== undefined) pushF64(w, col)
        const bef = chunk.before[c] as Float64Array | undefined
        if (bef !== undefined) {
          pushF64(w, bef)
          chunk.before[c] = undefined
        }
      }
    }
  } else {
    w.retiredChunkIds.set(chunk.id, w.newestMark.id)
  }
}

export const widenChunkIds = (w: WorldState, chunk: Chunk): void => {
  if (chunk.wideIds) return
  const old = chunk.ids as Int32Array
  const next = new Float64Array(chunk.cap)
  for (let i = 0; i < chunk.len; i++) next[i] = old[i]!
  chunk.ids = next
  chunk.wideIds = true
}

export const logFor = (w: WorldState, logs: Array<TickLog | undefined>, ordinal: number, isRemoved: boolean): TickLog => {
  let log = logs[ordinal]
  if (log === undefined) {
    log = makeLog()
    logs[ordinal] = log
    if (isRemoved) w.anyRemovedLog = true
    else {
      w.anyChangedLog = true
      w.slowCommitMask |= SLOW_CHANGED_LOG
    }
  }
  return log
}

export const ensureAddedArray = (w: WorldState, chunk: Chunk, localComp: number): Float64Array => {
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

export const ensureChangedArray = (w: WorldState, chunk: Chunk, localComp: number): Float64Array => {
  let arr = chunk.changed[localComp]
  if (arr === undefined) {
    w.anyChangedArray = true
    w.slowCommitMask |= SLOW_CHANGED_ARR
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

export const setAddedTick = (w: WorldState, chunk: Chunk, localComp: number, row: number, t: number): void => {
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
  } else if (w.changedLogFrom[ord] !== undefined || w.newestMark !== undefined || w.inPhase) {
    const arr = ensureAddedArray(w, chunk, localComp)
    arr[row] = t
  } else {
    chunk.defaultAddedTick[localComp] = t
  }
  const ch = chunk.changed[localComp]
  if (ch !== undefined) ch[row] = t
}

export const stampChangedRow = (w: WorldState, chunk: Chunk, localComp: number, row: number): void => {
  const ord = chunk.arch.ordinals[localComp]!
  const logged = w.changedLogFrom[ord] !== undefined
  if (!logged && w.newestMark === undefined && !w.inPhase && chunk.changed[localComp] === undefined) return
  const ch = ensureChangedArray(w, chunk, localComp)
  if (ch[row] === w.tick) return
  ch[row] = w.tick
  if (logged) appendLog(logFor(w, w.changedLogs, ord, false), chunk.ids[row]!, w.tick)
}

export const bumpRelation = (w: WorldState, key: symbol): void => {
  w.relationVersions.set(key, (w.relationVersions.get(key) ?? 0) + 1)
}

export const beginRun = (w: WorldState): number => {
  const serial = w.nextRunSerial++
  if (w.invocation.depth === 0) {
    w.invocation.serial = serial
    w.invocation.depth = 1
    return serial
  }
  if (w.invocation.depth === 1) w.runStack.push(w.invocation.serial)
  w.runStack.push(serial)
  w.invocation.serial = serial
  w.invocation.depth = w.runStack.length
  return serial
}

export const endRun = (w: WorldState): void => {
  if (w.invocation.depth === 1) {
    w.invocation.depth = 0
    w.invocation.serial = 0
    return
  }
  w.runStack.pop()
  const d = w.runStack.length
  w.invocation.depth = d
  if (d === 1) {
    w.invocation.serial = w.runStack.pop()!
  } else {
    w.invocation.serial = d > 0 ? w.runStack[d - 1]! : 0
  }
}

export const isRunActive = (w: WorldState, serial: number): boolean => {
  if (serial === 0) return false
  if (w.invocation.serial === serial) return true
  for (let i = w.runStack.length - 1; i >= 0; i--) {
    if (w.runStack[i] === serial) return true
  }
  return false
}

export const registerStagedWrite = (w: WorldState, write: StagedWrite): void => {
  w.stagedWrites.push(write)
  const ofOrdinal = w.stagedByOrdinal[write.ordinal]
  if (ofOrdinal === undefined) w.stagedByOrdinal[write.ordinal] = [write]
  else ofOrdinal.push(write)
}

/** Forgets every staged column, written or not: the transaction ended. */
export const dropStagedWrites = (w: WorldState): void => {
  for (let i = 0; i < w.stagedWrites.length; i++) w.stagedByOrdinal[w.stagedWrites[i]!.ordinal]!.length = 0
  w.stagedWrites.length = 0
}

/** Writes every staged row that differs. For code about to read columns of any component. */
export const flushStagedWrites = (w: WorldState): void => {
  for (let i = 0; i < w.stagedWrites.length; i++) w.stagedWrites[i]!.flush()
}

/** Writes the staged rows of one component that differ. For code about to read that component's columns. */
export const flushStagedComponent = (w: WorldState, ordinal: number): void => {
  const ofOrdinal = w.stagedByOrdinal[ordinal]
  if (ofOrdinal === undefined) return
  for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.flush()
}

/**
 * Writes the staged rows of one physical column of one archetype that differ. For code about to copy that column's
 * cells for a staged batch: the other columns of the component (the other fields of a struct, and every column of
 * the other archetypes) hold none of those cells, and comparing them at every copy would make a batch of F
 * fields, or a query over F archetypes, compare F times F columns.
 */
export const flushStagedColumn = (w: WorldState, ordinal: number, arch: Archetype, colIdx: number): void => {
  const ofOrdinal = w.stagedByOrdinal[ordinal]
  if (ofOrdinal === undefined) return
  for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.flushColumn(arch, colIdx)
}

/** Writes the staged value of one component of one entity, if it differs. For code about to read or write that cell. */
export const flushStagedRow = (w: WorldState, ordinal: number, id: number): void => {
  const ofOrdinal = w.stagedByOrdinal[ordinal]
  if (ofOrdinal === undefined) return
  for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.flushRow(id)
}

/**
 * Shows the staged copies of one component of one entity the value just written to that cell by other means
 * (`queries.x.write`, `update`, `setRaw`, ...), after `flushStagedRow` and the write. Without it a held column
 * would still read the older value, and assigning that older value again would not differ from the copy, so the
 * assignment, the last write of the run, would be dropped.
 */
export const refreshStagedRow = (w: WorldState, ordinal: number, id: number): void => {
  const ofOrdinal = w.stagedByOrdinal[ordinal]
  if (ofOrdinal === undefined) return
  for (let i = 0; i < ofOrdinal.length; i++) ofOrdinal[i]!.refreshRow(id)
}

export const replaySparseIntoBefore = (w: WorldState, chunk: Chunk, colIdx: number, before: Float64Array | Array<unknown>): void => {
  for (let i = w.sparseCount - 1; i >= 0; i--) {
    if (w.sparseChunks[i] === chunk && w.sparseCols[i] === colIdx) {
      ;(before as Array<unknown>)[w.sparseRows[i]!] = w.sparseOlds[i]
    }
  }
}

/** Monomorphic Float64 column snapshot: exact `chunk.cap` C++ memcpy, zero `.subarray()` allocation. */
export const saveF64Column = (w: WorldState, chunk: Chunk, colIdx: number): void => {
  const tx = w.transaction
  if (chunk.colSavedIn[colIdx] === tx) return
  chunk.colSavedIn[colIdx] = tx
  const src = chunk.cols[colIdx] as Float64Array
  let dst = chunk.before[colIdx] as Float64Array | undefined
  if (dst === undefined) chunk.before[colIdx] = dst = popF64(w, chunk.cap)
  dst.set(src)
  if (w.sparseCount > 0) replaySparseIntoBefore(w, chunk, colIdx, dst)
  w.dirtyChunks[w.dirtyColCount] = chunk
  w.dirtyCols[w.dirtyColCount] = colIdx
  w.dirtyColCount += 1
}

/** Lazily snapshots one physical column of `chunk` before a batch mutates it. */
export const saveChunkColumn = (w: WorldState, chunk: Chunk, colIdx: number): void => {
  if (chunk.arch.colRepr[colIdx] === REPR_F64) {
    saveF64Column(w, chunk, colIdx)
    return
  }
  const tx = w.transaction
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
  if (w.sparseCount > 0) replaySparseIntoBefore(w, chunk, colIdx, before)
  w.dirtyChunks[w.dirtyColCount] = chunk
  w.dirtyCols[w.dirtyColCount] = colIdx
  w.dirtyColCount += 1
  w.dirtyHasObj = true
}

/** Single-row write to one physical column inside or outside a transaction. */
export const writePhysicalCell = (w: WorldState, chunk: Chunk, colIdx: number, row: number, value: unknown): void => {
  const arch = chunk.arch
  const col = chunk.cols[colIdx]!
  if (!w.inTransaction) {
    if (w.newestMark !== undefined) w.cp!.keepChunkColumnValue(chunk, colIdx, false)
    const old = col[row]
    ;(col as Array<unknown>)[row] = value
    if (differs(old, value)) stampChangedRow(w, chunk, arch.colLocalComp[colIdx]!, row)
    return
  }
  if (chunk.colSavedIn[colIdx] !== w.transaction) {
    const old = col[row]
    w.sparseChunks[w.sparseCount] = chunk
    w.sparseCols[w.sparseCount] = colIdx
    w.sparseRows[w.sparseCount] = row
    w.sparseOlds[w.sparseCount] = old
    w.sparseCount += 1
  }
  ;(col as Array<unknown>)[row] = value
}

export const readChunkValue = (w: WorldState, chunk: Chunk, row: number, ordinal: number): unknown => {
  const kind = w.compKinds[ordinal]!
  if (kind === COMP_TAG) return TAG_VALUE
  const startCol = chunk.arch.compStartCol[ordinal]!
  if (kind === COMP_SCALAR) return chunk.cols[startCol]![row]
  const fields = w.compStructFields[ordinal]!
  const out: Record<string, unknown> = {}
  for (let f = 0; f < fields.length; f++) {
    out[fields[f]!] = chunk.cols[startCol + f]![row]
  }
  return out
}

export const writeChunkValueInTx = (w: WorldState, chunk: Chunk, row: number, ordinal: number, value: unknown): void => {
  if (w.freezesValues) {
    w.freezeValue!(value)
    w.debugCtrl!.watchNumberWrite(ordinal, value, true)
  }
  const kind = w.compKinds[ordinal]!
  if (kind === COMP_TAG) return
  const startCol = chunk.arch.compStartCol[ordinal]!
  if (kind === COMP_SCALAR) {
    writePhysicalCell(w, chunk, startCol, row, value)
    return
  }
  const fields = w.compStructFields[ordinal]!
  const rec = value as Record<string, unknown>
  for (let f = 0; f < fields.length; f++) {
    writePhysicalCell(w, chunk, startCol + f, row, rec[fields[f]!])
  }
}

export const savePhaseChunkFromTx = (w: WorldState, chunk: Chunk): void => {
  if (chunk.phaseIn === w.phase) return
  chunk.phaseIn = w.phase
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
  w.phaseChunks.push(chunk)
  w.phaseColSnapshots.push(colsSnap)
  w.phaseReprSnapshots.push(arch.colRepr.slice())
  w.phaseChangedSnapshots.push(chSnap)
}

export const beginPhase = (w: WorldState): void => {
  w.phaseReservationStart = w.nextEntity
  w.phase += 1
  w.inPhase = true
  w.slowCommitMask |= SLOW_PHASE
}

export const clearPhase = (w: WorldState): void => {
  w.inPhase = false
  w.slowCommitMask &= ~SLOW_PHASE
  w.phaseChunks.length = 0
  w.phaseColSnapshots.length = 0
  w.phaseReprSnapshots.length = 0
  w.phaseChangedSnapshots.length = 0
}

export const rollbackPhase = (w: WorldState): void => {
  w.nextEntity = w.phaseReservationStart
  for (let i = 0; i < w.phaseChunks.length; i++) {
    const chunk = w.phaseChunks[i]!
    const colsSnap = w.phaseColSnapshots[i]!
    const chSnap = w.phaseChangedSnapshots[i]!
    for (let c = 0; c < colsSnap.length; c++) {
      chunk.cols[c] = copyColumn(colsSnap[c]!, chunk.arch.colRepr[c]!, chunk.len, chunk.cap, chunk.cols[c])
    }
    for (let k = 0; k < chSnap.length; k++) {
      const saved = chSnap[k]
      if (saved === undefined) chunk.changed[k] = undefined
      else ensureChangedArray(w, chunk, k).set(saved)
    }
  }
  clearPhase(w)
  w.timeline += 1
}

export const allocateEntity = (w: WorldState): Entity.EntityId<any> => {
  if (w.nextEntity >= Number.MAX_SAFE_INTEGER) {
    throw (w.exhausted ??= Object.freeze({ _tag: "EntityIdExhausted" }))
  }
  const id = makeEntityId(w.nextEntity)
  w.nextEntity += 1
  return id
}

export const beginTransaction = (w: WorldState): void => {
  w.transaction += 1
  w.reservationStart = w.nextEntity
  w.inTransaction = true
  w.transactionState.id = w.transaction
  w.transactionState.active = true
}

export const commitTransaction = (w: WorldState): void => {
  if (w.stagedWrites.length > 0) {
    flushStagedWrites(w)
    dropStagedWrites(w)
  }
  w.inTransaction = false
  w.transactionState.active = false
  const hasMark = w.newestMark !== undefined
  const trackingPhase = w.inPhase

  if (w.dirtyColCount > 0) {
    // O(1) ultra-fast commit for pure F64 steady-state ticks with no checkpoints, phases, debug freeze, or change logs!
    if (!hasMark && w.slowCommitMask === 0 && !w.dirtyHasObj) {
      w.dirtyColCount = 0
    } else {
      const now = w.tick
      for (let d = 0; d < w.dirtyColCount; d++) {
        const chunk = w.dirtyChunks[d]!
        const c = w.dirtyCols[d]!
        const arch = chunk.arch
        const repr = arch.colRepr[c]!
        const ord = arch.colOrdinal[c]!
        const localComp = arch.colLocalComp[c]!
        const col = chunk.cols[c]!
        const before = chunk.before[c]!
        if (trackingPhase && chunk.phaseIn !== w.phase) savePhaseChunkFromTx(w, chunk)
        if (hasMark) w.cp!.keepChunkColumnValue(chunk, c, true)
        const len = chunk.len
        if (w.freezesValues && repr === REPR_OBJ) {
          for (let i = 0; i < len; i++) {
            const after = col[i]
            if (after !== before[i]) w.freezeValue!(after)
          }
        }
        const logged = w.changedLogFrom[ord] !== undefined
        if (logged || trackingPhase || chunk.changed[localComp] !== undefined) {
          const changed = ensureChangedArray(w, chunk, localComp)
          const log = logged ? logFor(w, w.changedLogs, ord, false) : undefined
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
      w.dirtyColCount = 0
      w.dirtyHasObj = false
    }
  }

  if (w.sparseCount > 0) {
    const tx = w.transaction
    for (let i = 0; i < w.sparseCount; i++) {
      const chunk = w.sparseChunks[i]!
      const c = w.sparseCols[i]!
      if (chunk.colSavedIn[c] === tx) continue
      const row = w.sparseRows[i]!
      if (w.sparseCount > 1) {
        let dup = false
        for (let j = 0; j < i; j++) {
          if (w.sparseChunks[j] === chunk && w.sparseCols[j] === c && w.sparseRows[j] === row) {
            dup = true
            break
          }
        }
        if (dup) continue
      }
      if (trackingPhase && chunk.phaseIn !== w.phase) savePhaseChunkFromTx(w, chunk)
      if (hasMark) w.cp!.keepChunkColumnValue(chunk, c, true)
      const before = w.sparseOlds[i]
      const after = chunk.cols[c]![row]
      if (differs(before, after)) {
        stampChangedRow(w, chunk, chunk.arch.colLocalComp[c]!, row)
      }
    }
    for (let i = 0; i < w.sparseCount; i++) w.sparseOlds[i] = undefined
    w.sparseCount = 0
  }
}

export const rollbackTransaction = (w: WorldState): void => {
  // The copies are dropped unwritten; what earlier flushes wrote is undone below with every other write.
  if (w.stagedWrites.length > 0) dropStagedWrites(w)
  w.nextEntity = w.reservationStart
  w.exhausted = undefined
  w.inTransaction = false
  w.transactionState.active = false
  const tx = w.transaction
  if (w.dirtyColCount > 0) {
    for (let d = 0; d < w.dirtyColCount; d++) {
      const chunk = w.dirtyChunks[d]!
      const c = w.dirtyCols[d]!
      // O(1) swap `cols[c]` and `before[c]`!
      const saved = chunk.before[c]!
      chunk.before[c] = chunk.cols[c]!
      chunk.cols[c] = saved
      chunk.colSavedIn[c] = 0
    }
    w.dirtyColCount = 0
    w.dirtyHasObj = false
  }
  if (w.sparseCount > 0) {
    for (let i = w.sparseCount - 1; i >= 0; i--) {
      const chunk = w.sparseChunks[i]!
      const c = w.sparseCols[i]!
      if (chunk.colSavedIn[c] !== tx) {
        ;(chunk.cols[c] as Array<unknown>)[w.sparseRows[i]!] = w.sparseOlds[i]
      }
      w.sparseOlds[i] = undefined
    }
    w.sparseCount = 0
  }
}

export const forEachJournaled = (w: WorldState, visit: (id: number, ordinal: number, before: unknown, after: unknown) => void): void => {
  flushStagedWrites(w)
  const tx = w.transaction
  // Track visited (chunk, ordinal) pairs for multi-column structs so we emit one entry per entity+component.
  const visitedStruct = new Set<string>()
  for (let d = 0; d < w.dirtyColCount; d++) {
    const chunk = w.dirtyChunks[d]!
    const c = w.dirtyCols[d]!
    const arch = chunk.arch
    const ord = arch.colOrdinal[c]!
    const kind = w.compKinds[ord]!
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
      const fields = w.compStructFields[ord]!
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
  if (w.sparseCount > 0) {
    // Collect earliest `before` for each (chunk, ord, row) not already bulk-saved.
    const seenSparse = new Map<string, { chunk: Chunk; ord: number; row: number; beforeByField: Map<number, unknown> }>()
    for (let i = 0; i < w.sparseCount; i++) {
      const chunk = w.sparseChunks[i]!
      const c = w.sparseCols[i]!
      if (chunk.colSavedIn[c] === tx) continue
      const arch = chunk.arch
      const ord = arch.colOrdinal[c]!
      const row = w.sparseRows[i]!
      const key = `${chunk.id}:${ord}:${row}`
      let entry = seenSparse.get(key)
      if (entry === undefined) {
        entry = { chunk, ord, row, beforeByField: new Map() }
        seenSparse.set(key, entry)
      }
      if (!entry.beforeByField.has(c)) entry.beforeByField.set(c, w.sparseOlds[i])
    }
    for (const entry of seenSparse.values()) {
      const { chunk, ord, row, beforeByField } = entry
      const kind = w.compKinds[ord]!
      const startCol = chunk.arch.compStartCol[ord]!
      if (kind === COMP_SCALAR) {
        const b = beforeByField.get(startCol)
        const a = chunk.cols[startCol]![row]
        if (differs(b, a)) visit(chunk.ids[row]!, ord, b, a)
      } else if (kind === COMP_STRUCT) {
        const fields = w.compStructFields[ord]!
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

/** Binary search for the first index `i` in `0..len-1` where `ids[i] >= id`. */
export const lowerBoundIds = (ids: Int32Array | Float64Array, len: number, id: number): number => {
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
export const findChunkIndex = (chunks: ReadonlyArray<Chunk>, id: number): number => {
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
export const splitChunk = (w: WorldState, arch: Archetype, cIdx: number): void => {
  const left = arch.chunks[cIdx]!
  if (w.newestMark !== undefined) w.cp!.keepChunkStruct(left)
  const half = left.len >>> 1
  const moveCount = left.len - half
  const right = allocChunk(w, arch, left.wideIds, moveCount)
  right.len = moveCount
  for (let i = 0; i < moveCount; i++) {
    const id = left.ids[half + i]!
    right.ids[i] = id
    updateLocRow(w, id, right.id, i)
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
  w.structEpoch += 1
}

/**
 * Reserves an ordered row slot for `id` inside `arch` and updates the entity
 * directory. Caller MUST fill all column slots and added/changed ticks at the
 * returned `(chunk, row)`.
 */
export const insertRowSlot = (w: WorldState, arch: Archetype, id: number): { chunk: Chunk; row: number } => {
  const chunks = arch.chunks
  const nChunks = chunks.length
  if (nChunks === 0) {
    if (w.newestMark !== undefined) w.cp!.keepArch(arch)
    const ch = allocChunk(w, arch, id >= INT32_ID_LIMIT)
    chunks.push(ch)
    ch.ids[0] = id
    ch.len = 1
    ch.structVersion += 1
    arch.entityCount += 1
    arch.chunkEpoch += 1
    w.structEpoch += 1
    setLoc(w, id, ch.id, 0)
    return { chunk: ch, row: 0 }
  }
  // Fast path: strictly greater than current max id in archetype (99% of spawns!).
  const last = chunks[nChunks - 1]!
  if (id > last.ids[last.len - 1]!) {
    if (last.len < CHUNK_CAP) {
      if (w.newestMark !== undefined) w.cp!.keepChunkStruct(last)
      if (last.len === last.cap) growChunk(w, last, last.len + 1)
      if (id >= INT32_ID_LIMIT && !last.wideIds) widenChunkIds(w, last)
      const row = last.len++
      last.ids[row] = id
      last.structVersion += 1
      arch.entityCount += 1
      arch.chunkEpoch += 1
      w.structEpoch += 1
      setLoc(w, id, last.id, row)
      return { chunk: last, row }
    }
    if (w.newestMark !== undefined) w.cp!.keepArch(arch)
    const ch = allocChunk(w, arch, id >= INT32_ID_LIMIT)
    chunks.push(ch)
    ch.ids[0] = id
    ch.len = 1
    ch.structVersion += 1
    arch.entityCount += 1
    arch.chunkEpoch += 1
    w.structEpoch += 1
    setLoc(w, id, ch.id, 0)
    return { chunk: ch, row: 0 }
  }

  // General mid-range insertion: find owning chunk, split if full, shift tail by 1.
  let cIdx = findChunkIndex(chunks, id)
  let ch = chunks[cIdx]!
  if (ch.len === CHUNK_CAP) {
    splitChunk(w, arch, cIdx)
    if (id > chunks[cIdx]!.ids[chunks[cIdx]!.len - 1]!) {
      cIdx += 1
    }
    ch = chunks[cIdx]!
  }
  if (w.newestMark !== undefined) w.cp!.keepChunkStruct(ch)
  if (ch.len === ch.cap) growChunk(w, ch, ch.len + 1)
  if (id >= INT32_ID_LIMIT && !ch.wideIds) widenChunkIds(w, ch)
  const row = lowerBoundIds(ch.ids, ch.len, id)
  const len = ch.len
  // Shift rows [row..len-1] up by 1.
  for (let i = len; i > row; i--) {
    const movedId = ch.ids[i - 1]!
    ch.ids[i] = movedId
    updateLocRow(w, movedId, ch.id, i)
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
  w.structEpoch += 1
  setLoc(w, id, ch.id, row)
  return { chunk: ch, row }
}

/** Removes a single row from `chunk`, keeping remaining rows in ascending order. */
export const removeRowFromChunk = (w: WorldState, chunk: Chunk, row: number): void => {
  const last = chunk.len - 1
  if (last > 0 && row === last) {
    const arch = chunk.arch
    if (w.newestMark !== undefined) w.cp!.keepChunkStruct(chunk)
    for (let c = 0; c < arch.colCount; c++) {
      if (arch.colRepr[c] !== REPR_F64) {
        ;(chunk.cols[c] as Array<unknown>).length = last
      }
    }
    chunk.len = last
    chunk.structVersion += 1
    arch.entityCount -= 1
    arch.chunkEpoch += 1
    w.structEpoch += 1
    return
  }
  w.singleDeadRow[0] = row
  compactChunkRows(w, chunk, w.singleDeadRow, 1)
}

/**
 * Linear O(len) compaction of a chunk given a sorted list of row indices to delete.
 * Marks `chunk.rowDirDirty = true` instead of scattering `locRowPages` writes for
 * every surviving entity (lookups binary-search `chunk.ids` and lazily repair if hot).
 */
export const compactChunkRows = (w: WorldState, chunk: Chunk, sortedDeadRows: ReadonlyArray<number>, deadCount = sortedDeadRows.length): void => {
  if (deadCount === 0) return
  const arch = chunk.arch
  if (w.newestMark !== undefined) w.cp!.keepChunkStruct(chunk)
  const oldLen = chunk.len
  if (deadCount === oldLen) {
    chunk.len = 0
    chunk.structVersion += 1
    const cIdx = arch.chunks.indexOf(chunk)
    if (cIdx >= 0) arch.chunks.splice(cIdx, 1)
    retireChunk(w, chunk)
    arch.entityCount -= oldLen
    arch.chunkEpoch += 1
    w.structEpoch += 1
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
    w.dirtyRowChunkCount += 1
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
  w.structEpoch += 1
}

/** Writes one component's value into `(chunk, row)` during spawn/insert (handles struct unpacking). */
export const writeInitComponent = (w: WorldState, chunk: Chunk, row: number, ord: number, value: unknown): void => {
  const kind = w.compKinds[ord]!
  if (kind === COMP_TAG) return
  const arch = chunk.arch
  const startCol = arch.compStartCol[ord]!
  if (kind === COMP_SCALAR) {
    ;(chunk.cols[startCol] as Array<unknown>)[row] = value
    return
  }
  const fields = w.compStructFields[ord]!
  const rec = value as Record<string, unknown>
  for (let f = 0; f < fields.length; f++) {
    ;(chunk.cols[startCol + f] as Array<unknown>)[row] = rec[fields[f]!]
  }
}

/** Copies all shared components & ticks from `(srcChunk, srcRow)` to `(dstChunk, dstRow)`. */
export const copySharedRow = (w: WorldState, srcChunk: Chunk, srcRow: number, dstChunk: Chunk, dstRow: number): void => {
  const srcArch = srcChunk.arch
  const dstArch = dstChunk.arch
  const srcOrds = srcArch.ordinals
  for (let sk = 0; sk < srcOrds.length; sk++) {
    const ord = srcOrds[sk]!
    const dk = dstArch.ordToLocal[ord]!
    if (dk < 0) continue
    const kind = w.compKinds[ord]!
    if (kind === COMP_SCALAR) {
      const sc = srcArch.compStartCol[ord]!
      const dc = dstArch.compStartCol[ord]!
      ;(dstChunk.cols[dc] as Array<unknown>)[dstRow] = srcChunk.cols[sc]![srcRow]
    } else if (kind === COMP_STRUCT) {
      const sc = srcArch.compStartCol[ord]!
      const dc = dstArch.compStartCol[ord]!
      const fLen = w.compStructFields[ord]!.length
      for (let f = 0; f < fLen; f++) {
        ;(dstChunk.cols[dc + f] as Array<unknown>)[dstRow] = srcChunk.cols[sc + f]![srcRow]
      }
    }
    const addedT = getAddedTick(srcChunk, sk, srcRow)
    const changedT = getChangedTick(srcChunk, sk, srcRow)
    setAddedTick(w, dstChunk, dk, dstRow, addedT)
    if (changedT !== addedT) {
      ensureChangedArray(w, dstChunk, dk)[dstRow] = changedT
    }
  }
}

/** Spawns entity `id` from sorted `(w.scratchOrds, w.scratchVals)`. Shared by `spawnEntity` and `replaceAll`. */
export const spawnSorted = (w: WorldState, id: number): void => {
  const arch = getOrCreateArchetype(w, w.scratchOrds)
  const { chunk, row } = insertRowSlot(w, arch, id)
  for (let i = 0; i < w.scratchOrds.length; i++) {
    const ord = w.scratchOrds[i]!
    const val = w.scratchVals[i]
    writeInitComponent(w, chunk, row, ord, val)
    setAddedTick(w, chunk, i, row, w.tick)
    if (w.changedLogFrom[ord] !== undefined) {
      appendLog(logFor(w, w.changedLogs, ord, false), id, w.tick)
    }
    w.memberCounts[ord] = w.memberCounts[ord]! + 1
    w.componentVersions[ord] = w.componentVersions[ord]! + 1
  }
  w.entitiesVersion += 1

  if (w.hooks !== undefined) {
    const written: Record<string, unknown> = {}
    for (let i = 0; i < w.scratchOrds.length; i++) {
      written[w.descriptors[w.scratchOrds[i]!]!.name] = w.scratchVals[i]
    }
    w.hooks.spawned(id, written)
  }
}

export const spawnEntity = (
  w: WorldState, entityId: Entity.EntityId<any>,
  components: ReadonlyArray<Entity.StagedComponent>
): void => {
  const id = entityId as number
  if (isLive(w, id)) {
    // Rare path: already live -> insertComponents overwrites/adds.
    insertComponents(w, id, components)
    return
  }
  const count = components.length
  w.scratchOrds.length = 0
  w.scratchVals.length = 0
  let sorted = true
  let hasDup = false
  for (let i = 0; i < count; i++) {
    const entry = components[i]!
    const ord = ordinalOf(w, entry[0])
    if (i > 0) {
      const prev = w.scratchOrds[i - 1]!
      if (ord <= prev) {
        sorted = false
        if (ord === prev) hasDup = true
      }
    }
    w.scratchOrds.push(ord)
    w.scratchVals.push(entry[1])
  }
  // In-place insertion sort + deduplicate (last write wins) with zero allocations.
  if (!sorted) {
    let len = count
    if (hasDup) {
      // Stable last-write-wins dedup before sorting.
      let write = 0
      for (let i = 0; i < len; i++) {
        const ord = w.scratchOrds[i]!
        let dupLater = false
        for (let j = i + 1; j < len; j++) {
          if (w.scratchOrds[j] === ord) { dupLater = true; break }
        }
        if (!dupLater) {
          w.scratchOrds[write] = ord
          w.scratchVals[write] = w.scratchVals[i]
          write += 1
        }
      }
      len = write
      w.scratchOrds.length = len
      w.scratchVals.length = len
    }
    for (let i = 1; i < len; i++) {
      const ord = w.scratchOrds[i]!
      const val = w.scratchVals[i]
      let j = i - 1
      while (j >= 0 && w.scratchOrds[j]! > ord) {
        w.scratchOrds[j + 1] = w.scratchOrds[j]!
        w.scratchVals[j + 1] = w.scratchVals[j]
        j -= 1
      }
      w.scratchOrds[j + 1] = ord
      w.scratchVals[j + 1] = val
    }
  }
  spawnSorted(w, id)
}

/**
 * Bulk tail-fill batch spawn for runs of consecutive `CmdKind.Spawn` drafts
 * with no hooks or relations: resolves the archetype once for identical
 * component shapes, pre-sizes chunks to the target power-of-two capacity, and
 * fills contiguous rows in tight column loops with O(chunks) bookkeeping.
 */
export const spawnBatch = (
  w: WorldState, ids: ReadonlyArray<number>,
  drafts: ReadonlyArray<Entity.EntityDraft<any, any, any>>,
  start: number,
  end: number
): void => {
  if (w.hooks !== undefined || end - start <= 1) {
    for (let i = start; i < end; i++) {
      spawnEntity(w, ids[i]! as Entity.EntityId<any>, drafts[i]!.components)
    }
    return
  }
  let i = start
  while (i < end) {
    const firstId = ids[i]!
    const firstComps = drafts[i]!.components
    if (isLive(w, firstId)) {
      insertComponents(w, firstId, firstComps)
      i++
      continue
    }
    const compCount = firstComps.length
    w.scratchOrds.length = 0
    let sorted = true
    for (let k = 0; k < compCount; k++) {
      const ord = ordinalOf(w, firstComps[k]![0])
      if (k > 0 && ord <= w.scratchOrds[k - 1]!) sorted = false
      w.scratchOrds.push(ord)
    }
    if (!sorted) {
      spawnEntity(w, firstId as Entity.EntityId<any>, firstComps)
      i++
      continue
    }
    const ords = w.scratchOrds.slice()
    const arch = getOrCreateArchetype(w, ords)

    // Determine how many consecutive drafts share this exact component descriptor list and strictly ascending fresh ids.
    const existingChunks = arch.chunks
    let prevId = existingChunks.length > 0
      ? existingChunks[existingChunks.length - 1]!.ids[existingChunks[existingChunks.length - 1]!.len - 1]!
      : -1
    let runEnd = i
    while (runEnd < end) {
      const curId = ids[runEnd]!
      if (curId <= prevId || isLive(w, curId)) break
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
      spawnEntity(w, firstId as Entity.EntityId<any>, firstComps)
      i++
      continue
    }

    // Fast bulk tail-append of `[i..runEnd)` into `arch`!
    const runTotal = runEnd - i
    const now = w.tick
    let anyLogged = false
    for (let k = 0; k < compCount; k++) {
      if (w.changedLogFrom[ords[k]!] !== undefined) {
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
        if (w.newestMark !== undefined) w.cp!.keepArch(arch)
        const wide = ids[runEnd - 1]! >= INT32_ID_LIMIT
        ch = allocChunk(w, arch, wide, Math.min(CHUNK_CAP, remaining))
        chunks.push(ch)
      } else {
        if (w.newestMark !== undefined) w.cp!.keepChunkStruct(ch)
        const targetLen = Math.min(CHUNK_CAP, ch.len + remaining)
        if (targetLen > ch.cap) growChunk(w, ch, targetLen)
        if (ids[pos + Math.min(CHUNK_CAP - ch.len, remaining) - 1]! >= INT32_ID_LIMIT && !ch.wideIds) {
          widenChunkIds(w, ch)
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
            const cp = w.locChunkPages[pIdx]
            if (cp !== undefined) {
              lastPageIdx = pIdx
              lastChunkPage = cp
              lastRowPage = w.locRowPages[pIdx]!
            } else {
              setLoc(w, id, chId, row)
              lastPageIdx = pIdx
              lastChunkPage = w.locChunkPages[pIdx]!
              lastRowPage = w.locRowPages[pIdx]!
              continue
            }
          }
          const slot = id & LOC_PAGE_MASK
          if (lastChunkPage![slot] === -1) {
            w.locPageCounts[pIdx] = w.locPageCounts[pIdx]! + 1
            w.liveEntityCount += 1
          }
          lastChunkPage![slot] = chId
          if (writeRowDir) lastRowPage![slot] = row
        } else {
          setLoc(w, id, chId, row)
        }
      }

      // 2. Write component values in column-major order with monomorphic F64/Obj branches!
      const reprs = arch.colRepr
      for (let k = 0; k < compCount; k++) {
        const ord = ords[k]!
        const kind = w.compKinds[ord]!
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
          const fields = w.compStructFields[ord]!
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
          const arr = ensureAddedArray(w, ch, k)
          arr.fill(now, baseRow, endRow)
        } else if (baseRow === 0 || ch.defaultAddedTick[k] === now) {
          ch.defaultAddedTick[k] = now
        } else if (w.changedLogFrom[ord] !== undefined || w.newestMark !== undefined || w.inPhase) {
          const arr = ensureAddedArray(w, ch, k)
          arr.fill(now, baseRow, endRow)
        } else {
          ch.defaultAddedTick[k] = now
        }
        const chg = ch.changed[k]
        if (chg !== undefined) chg.fill(now, baseRow, endRow)
        if (anyLogged && w.changedLogFrom[ord] !== undefined) {
          const log = logFor(w, w.changedLogs, ord, false)
          for (let b = 0; b < batchLen; b++) appendLog(log, ids[pos + b]!, now)
        }
      }

      ch.len = endRow
      ch.structVersion += 1
      pos += batchLen
    }

    arch.entityCount += runTotal
    arch.chunkEpoch += 1
    w.structEpoch += 1
    for (let k = 0; k < compCount; k++) {
      const ord = ords[k]!
      w.memberCounts[ord] = w.memberCounts[ord]! + runTotal
      w.componentVersions[ord] = w.componentVersions[ord]! + runTotal
    }
    w.entitiesVersion += runTotal
    i = runEnd
  }
}

/** Writes or inserts components onto a live entity in a single archetype transition. */
export const insertComponents = (w: WorldState, id: number, entries: ReadonlyArray<Entity.StagedComponent>): void => {
  const srcChunk = chunkOf(w, id)
  if (srcChunk === undefined || entries.length === 0) return
  const srcRow = getRow(w, id)
  const srcArch = srcChunk.arch

  // Check whether any entry adds a NEW component ordinal not currently in srcArch.
  let dstArch = srcArch
  for (let i = 0; i < entries.length; i++) {
    const ord = ordinalOf(w, entries[i]![0])
    if (dstArch.ordToLocal[ord] === -1) {
      dstArch = archetypeAddOrdinal(w, dstArch, ord)
    }
  }

  if (dstArch === srcArch) {
    // Pure in-place overwrite (no archetype migration!).
    if (w.newestMark !== undefined) w.cp!.keepChunkValues(srcChunk)
    for (let i = 0; i < entries.length; i++) {
      const ord = ordinalOf(w, entries[i]![0])
      const val = entries[i]![1]
      const before = w.hooks !== undefined && w.hookDepth === 0 ? readChunkValue(w, srcChunk, srcRow, ord) : undefined
      writeInitComponent(w, srcChunk, srcRow, ord, val)
      stampChangedRow(w, srcChunk, srcArch.ordToLocal[ord]!, srcRow)
      if (w.hooks !== undefined && w.hookDepth === 0) w.hooks.overwritten(id, ord, before, val)
    }
    return
  }

  // Collect pre-values for overwrite hooks if needed.
  const prevOverwrites = w.hooks !== undefined && w.hookDepth === 0
    ? entries.map(([d]) => {
        const ord = ordinalOf(w, d)
        return srcArch.ordToLocal[ord] !== -1 ? readChunkValue(w, srcChunk, srcRow, ord) : ABSENT
      })
    : undefined

  // Migrate entity to dstArch.
  const { chunk: dstChunk, row: dstRow } = insertRowSlot(w, dstArch, id)
  copySharedRow(w, srcChunk, srcRow, dstChunk, dstRow)
  removeRowFromChunk(w, srcChunk, srcRow)

  // Write inserted/overwritten entries.
  const newlyAdded = new Set<number>()
  for (let i = 0; i < entries.length; i++) {
    const ord = ordinalOf(w, entries[i]![0])
    const val = entries[i]![1]
    const local = dstArch.ordToLocal[ord]!
    const wasHeld = srcArch.ordToLocal[ord] !== -1
    writeInitComponent(w, dstChunk, dstRow, ord, val)
    if (!wasHeld && !newlyAdded.has(ord)) {
      newlyAdded.add(ord)
      setAddedTick(w, dstChunk, local, dstRow, w.tick)
      if (w.changedLogFrom[ord] !== undefined) appendLog(logFor(w, w.changedLogs, ord, false), id, w.tick)
      w.memberCounts[ord] = w.memberCounts[ord]! + 1
      w.componentVersions[ord] = w.componentVersions[ord]! + 1
      if (w.hooks !== undefined && w.hookDepth === 0) w.hooks.inserted(id, ord, val)
    } else {
      stampChangedRow(w, dstChunk, local, dstRow)
      if (w.hooks !== undefined && w.hookDepth === 0) w.hooks.overwritten(id, ord, prevOverwrites![i], val)
    }
  }
}

export const writeComponent = (w: WorldState, id: number, descriptor: ComponentDescriptor, value: unknown): void => {
  insertComponents(w, id, [[descriptor, value]])
}

export const removeComponents = (w: WorldState, id: number, toRemove: ReadonlyArray<ComponentDescriptor>): void => {
  const srcChunk = chunkOf(w, id)
  if (srcChunk === undefined || toRemove.length === 0) return
  const srcRow = getRow(w, id)
  const srcArch = srcChunk.arch

  const actuallyRemoved: Array<number> = []
  let dstArch = srcArch
  for (let i = 0; i < toRemove.length; i++) {
    const ord = ordinalOf(w, toRemove[i]!)
    if (dstArch.ordToLocal[ord] !== -1) {
      dstArch = archetypeRemoveOrdinal(w, dstArch, ord)
      actuallyRemoved.push(ord)
    }
  }
  if (actuallyRemoved.length === 0) return

  const { chunk: dstChunk, row: dstRow } = insertRowSlot(w, dstArch, id)
  copySharedRow(w, srcChunk, srcRow, dstChunk, dstRow)
  removeRowFromChunk(w, srcChunk, srcRow)

  for (let i = 0; i < actuallyRemoved.length; i++) {
    const ord = actuallyRemoved[i]!
    w.memberCounts[ord] = w.memberCounts[ord]! - 1
    w.componentVersions[ord] = w.componentVersions[ord]! + 1
    if (w.recording) appendLog(logFor(w, w.removedLogs, ord, true), id, w.tick)
    if (w.hooks !== undefined && w.hookDepth === 0) w.hooks.removed(id, ord)
  }
}

export const removeComponent = (w: WorldState, id: number, descriptor: ComponentDescriptor): void => {
  removeComponents(w, id, [descriptor])
}

export const clearEntityScope = (w: WorldState, id: number): void => {
  if (w.scopeByEntity.size === 0) return
  const scopeKey = w.scopeByEntity.get(id)
  if (scopeKey === undefined) return
  if (w.newestMark !== undefined) w.cp!.keepScope(id, scopeKey)
  w.scopeByEntity.delete(id)
  const members = w.scopeMembers.get(scopeKey)
  members?.delete(id)
  if (members?.size === 0) w.scopeMembers.delete(scopeKey)
}

export const assignEntityScope = (w: WorldState, id: number, scopeKey: symbol): void => {
  if (!isLive(w, id)) return
  clearEntityScope(w, id)
  if (w.newestMark !== undefined) w.cp!.keepScope(id, scopeKey)
  let members = w.scopeMembers.get(scopeKey)
  if (members === undefined) {
    members = new Set()
    w.scopeMembers.set(scopeKey, members)
  }
  members.add(id)
  w.scopeByEntity.set(id, scopeKey)
}

export const destroyEntityScope = (w: WorldState, scopeKey: symbol): void => {
  const members = w.scopeMembers.get(scopeKey)
  if (members === undefined) return
  for (const id of [...members]) destroyEntity(w, id)
}

export const relatedSourceIds = (w: WorldState, relation: Relation.Relation.Any, targetId: number): ReadonlyArray<number> =>
  w.relatedSources.get(relation.key)?.get(targetId) ?? noSources

export const relatedSourcesMap = (w: WorldState, relation: Relation.Relation.Any): ReadonlyMap<number, ReadonlyArray<number>> | undefined =>
  w.relatedSources.get(relation.key)

export const relationTarget = (w: WorldState, relation: Relation.Relation.Any, sourceId: number): number | undefined =>
  w.relationTargets.get(relation.key)?.get(sourceId)

export const addRelatedSource = (w: WorldState, relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
  if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, targetId)
  let store = w.relatedSources.get(relation.key)
  if (store === undefined) w.relatedSources.set(relation.key, store = new Map())
  const entries = store.get(targetId)
  if (entries === undefined) store.set(targetId, [sourceId])
  else entries.push(sourceId)
}

export const removeRelatedSource = (w: WorldState, relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
  if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, targetId)
  const store = w.relatedSources.get(relation.key)
  const entries = store?.get(targetId)
  if (store === undefined || entries === undefined) return
  const next = entries.filter((entry) => entry !== sourceId)
  if (next.length === 0) store.delete(targetId)
  else store.set(targetId, next)
}

export const unrelate = (w: WorldState, sourceId: number, relation: Relation.Relation.Any): void => {
  const targets = w.relationTargets.get(relation.key)
  const previousTarget = targets?.get(sourceId)
  if (previousTarget === undefined) return
  if (w.newestMark !== undefined) w.cp!.keepTarget(relation.key, sourceId)
  targets!.delete(sourceId)
  w.activeRelations -= 1
  removeRelatedSource(w, relation, previousTarget, sourceId)
  bumpRelation(w, relation.key)
  if (w.hooks !== undefined && w.hookDepth === 0) w.hooks.unrelated(sourceId, relation)
}

export const wouldCreateHierarchyCycle = (w: WorldState, relation: Relation.Relation.Any, sourceId: number, targetId: number): boolean => {
  let current: number | undefined = targetId
  while (current !== undefined) {
    if (current === sourceId) return true
    current = relationTarget(w, relation, current)
  }
  return false
}

export const tryRelate = (
  w: WorldState, sourceId: number,
  relation: Relation.Relation.Any,
  targetId: number
): Result.Result<void, Relation.Relation.MutationError> => {
  if (!isLive(w, sourceId)) return Result.failure(RelationErrors.missingEntityError(sourceId))
  if (!isLive(w, targetId)) return Result.failure(RelationErrors.missingTargetEntityError(sourceId, targetId, relation.name))
  if (!relation.allowSelf && sourceId === targetId) {
    return Result.failure(RelationErrors.selfRelationNotAllowedError(sourceId, relation.name))
  }
  if (relation.relationKind === "hierarchy" && wouldCreateHierarchyCycle(w, relation, sourceId, targetId)) {
    return Result.failure(RelationErrors.hierarchyCycleError(sourceId, targetId, relation.name))
  }
  let targets = w.relationTargets.get(relation.key)
  if (targets === undefined) w.relationTargets.set(relation.key, targets = new Map())
  const previousTarget = targets.get(sourceId)
  if (previousTarget !== undefined && previousTarget !== targetId) {
    removeRelatedSource(w, relation, previousTarget, sourceId)
  }
  if (w.newestMark !== undefined) w.cp!.keepTarget(relation.key, sourceId)
  if (previousTarget === undefined) w.activeRelations += 1
  targets.set(sourceId, targetId)
  if (previousTarget !== targetId) addRelatedSource(w, relation, targetId, sourceId)
  bumpRelation(w, relation.key)
  if (w.hooks !== undefined) w.hooks.related(sourceId, relation, targetId)
  return Result.success(undefined)
}

export const reorderChildren = (
  w: WorldState, parentId: number,
  relation: Relation.Relation.Any,
  childIds: ReadonlyArray<number>
): Result.Result<void, Relation.Relation.MutationError> => {
  if (!isLive(w, parentId)) return Result.failure(RelationErrors.missingEntityError(parentId))
  const currentChildren = relatedSourceIds(w, relation, parentId)
  const seenChildren = new Set<number>()
  for (const childId of childIds) {
    if (!isLive(w, childId)) return Result.failure(RelationErrors.missingChildEntityError(parentId, childId, relation.name))
    if (seenChildren.has(childId)) return Result.failure(RelationErrors.duplicateChildError(parentId, childId, relation.name))
    seenChildren.add(childId)
    if (relationTarget(w, relation, childId) !== parentId) {
      return Result.failure(RelationErrors.childNotRelatedToParentError(parentId, childId, relation.name))
    }
  }
  if (currentChildren.length !== childIds.length) return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
  for (const childId of currentChildren) {
    if (!seenChildren.has(childId)) return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
  }
  if (childIds.length > 0) {
    if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, parentId)
    w.relatedSources.get(relation.key)!.set(parentId, [...childIds])
    bumpRelation(w, relation.key)
  }
  return Result.success(undefined)
}

export const destroyEntity = (w: WorldState, id: number): void => {
  const chunk = chunkOf(w, id)
  if (chunk === undefined) return
  if (w.hooks !== undefined) {
    w.hooks.despawned(id)
    w.hookDepth += 1
  }
  if (w.activeRelations > 0) {
    for (let i = 0; i < w.relationDefinitions.length; i++) {
      const relation = w.relationDefinitions[i]!
      const sources = relatedSourceIds(w, relation, id)
      if (sources.length > 0) {
        if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, id)
        w.relatedSources.get(relation.key)!.delete(id)
      }
      if (relation.linkedDespawn) {
        for (let s = 0; s < sources.length; s++) destroyEntity(w, sources[s]!)
      } else {
        for (let s = 0; s < sources.length; s++) {
          const sourceId = sources[s]!
          unrelate(w, sourceId, relation)
          if (w.droppedEdge !== undefined) w.droppedEdge(sourceId, relation, id)
        }
      }
      unrelate(w, id, relation)
    }
  }
  // Re-lookup row in case linkedDespawn shifted this chunk!
  const curChunk = chunkOf(w, id)
  if (curChunk === undefined) {
    if (w.hooks !== undefined) w.hookDepth -= 1
    return
  }
  const row = getRow(w, id)
  const ords = curChunk.arch.ordinals
  removeRowFromChunk(w, curChunk, row)
  clearLoc(w, id)
  for (let k = 0; k < ords.length; k++) {
    const ord = ords[k]!
    w.memberCounts[ord] = w.memberCounts[ord]! - 1
    w.componentVersions[ord] = w.componentVersions[ord]! + 1
    if (w.recording) appendLog(logFor(w, w.removedLogs, ord, true), id, w.tick)
  }
  if (w.scopeByEntity.size > 0) clearEntityScope(w, id)
  if (w.recording) appendLog(w.despawnedLog, id, w.tick)
  w.entitiesVersion += 1
  if (w.hooks !== undefined) w.hookDepth -= 1
}

export const coalesceArchetypeChunks = (w: WorldState, arch: Archetype): void => {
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
    if (w.newestMark !== undefined) {
      w.cp!.keepChunkStruct(dst)
      w.cp!.keepChunkStruct(src)
    }
    if (combined > dst.cap) growChunk(w, dst, combined)
    if (src.wideIds && !dst.wideIds) widenChunkIds(w, dst)
    const base = dst.len
    const srcLen = src.len
    const dstId = dst.id
    if (dst.wideIds) {
      const dIds = dst.ids as Float64Array
      const sIds = src.ids
      for (let r = 0; r < srcLen; r++) {
        const id = sIds[r]!
        dIds[base + r] = id
        setLoc(w, id, dstId, base + r)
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
            lastChunkPage = w.locChunkPages[pIdx]!
            if (writeRowDir) lastRowPage = w.locRowPages[pIdx]!
          }
          const off = id & LOC_PAGE_MASK
          lastChunkPage![off] = dstId
          if (writeRowDir) lastRowPage![off] = row
        } else {
          setLoc(w, id, dstId, row)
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
        const arr = ensureAddedArray(w, dst, k)
        if (sAd !== undefined) {
          arr.set(sAd.subarray(0, srcLen), base)
        } else {
          arr.fill(src.defaultAddedTick[k]!, base, base + srcLen)
        }
      }
      const dCh = dst.changed[k]
      const sCh = src.changed[k]
      if (dCh !== undefined || sCh !== undefined) {
        const arr = ensureChangedArray(w, dst, k)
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
    retireChunk(w, src)
    arch.chunkEpoch += 1
    w.structEpoch += 1
  }
}

export const flushDestroyRun = (w: WorldState, chunk: Chunk, count: number, sorted: boolean, now: number, rec: boolean): void => {
  const arch = chunk.arch
  const ords = arch.ordinals
  for (let k = 0; k < ords.length; k++) {
    const ord = ords[k]!
    w.memberCounts[ord] = w.memberCounts[ord]! - count
    w.componentVersions[ord] = w.componentVersions[ord]! + count
    if (rec) appendLogBatch(logFor(w, w.removedLogs, ord, true), w.scratchDeadIds, count, now)
  }
  if (rec) appendLogBatch(w.despawnedLog, w.scratchDeadIds, count, now)
  w.entitiesVersion += count
  if (!sorted) {
    const copy = w.scratchDeadRows.slice(0, count).sort((a, b) => a - b)
    compactChunkRows(w, chunk, copy, count)
  } else {
    compactChunkRows(w, chunk, w.scratchDeadRows, count)
  }
  if (arch.chunks.length >= 2 && !w.scratchTouchedArchs.includes(arch)) {
    w.scratchTouchedArchs.push(arch)
  }
}

export const destroyBatch = (w: WorldState, ids: ReadonlyArray<number>, start: number, end: number): void => {
  if (w.activeRelations > 0 || w.hooks !== undefined || end - start <= 1) {
    for (let i = start; i < end; i++) destroyEntity(w, ids[i]!)
    return
  }
  const now = w.tick
  const rec = w.recording
  const hasScopes = w.scopeByEntity.size > 0
  w.scratchTouchedArchs.length = 0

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
        lastChunkPage = w.locChunkPages[pIdx]
        lastRowPage = w.locRowPages[pIdx]
      }
      if (lastChunkPage === undefined) continue
      const slot = id & LOC_PAGE_MASK
      const cid = lastChunkPage[slot]!
      if (cid < 0) continue
      ch = w.chunksById[cid]
      if (ch === undefined) continue
      if (!ch.rowDirDirty) {
        row = lastRowPage![slot]!
      } else {
        const searchLo = ch === curChunk && id > prevId ? dirtyLo : 0
        row = binarySearchRow(ch.ids, searchLo, ch.len, id)
      }
      lastChunkPage[slot] = -1
      const rem = w.locPageCounts[pIdx]! - 1
      w.locPageCounts[pIdx] = rem
      w.liveEntityCount -= 1
      if (rem === 0) {
        if (w.freeLocChunkPages.length < 16) {
          w.freeLocChunkPages.push(lastChunkPage)
          w.freeLocRowPages.push(lastRowPage!)
        }
        w.locChunkPages[pIdx] = undefined
        w.locRowPages[pIdx] = undefined
        lastPageIdx = -1
        lastChunkPage = undefined
        lastRowPage = undefined
      }
    } else {
      ch = chunkOf(w, id)
      if (ch === undefined) continue
      row = ch.rowDirDirty
        ? binarySearchRow(ch.ids, ch === curChunk && id > prevId ? dirtyLo : 0, ch.len, id)
        : getRow(w, id)
      clearLoc(w, id)
    }
    if (hasScopes) clearEntityScope(w, id)

    if (ch === curChunk) {
      if (row < prevRow) runSorted = false
      prevRow = row
      prevId = id
      dirtyLo = row + 1
      w.scratchDeadRows[runCount] = row
      w.scratchDeadIds[runCount] = id
      runCount++
    } else {
      if (curChunk !== undefined) {
        flushDestroyRun(w, curChunk, runCount, runSorted, now, rec)
      }
      curChunk = ch
      w.scratchDeadRows[0] = row
      w.scratchDeadIds[0] = id
      runCount = 1
      runSorted = true
      prevRow = row
      prevId = id
      dirtyLo = row + 1
    }
  }

  if (curChunk !== undefined) {
    flushDestroyRun(w, curChunk, runCount, runSorted, now, rec)
  }

  for (let a = 0; a < w.scratchTouchedArchs.length; a++) {
    coalesceArchetypeChunks(w, w.scratchTouchedArchs[a]!)
  }
  w.scratchTouchedArchs.length = 0
}

/**
 * Batch insert/remove optimization for `add_remove`: when a run of consecutive
 * commands adds or removes the exact same single component descriptor on
 * entities in ascending id order from the same chunk, migrate in one linear pass!
 */
/**
 * Moves an entire chunk's surviving columns into a new chunk of `dstArch` in one
 * tight pass when all rows of `srcChunk` match `ids[start..start+len)` and
 * `dstArch` has no overlapping ids. Shared by `removeSingleBatch` and
 * `insertSingleBatch`.
 */
const migrateWholeChunk = (
  w: WorldState,
  srcChunk: Chunk,
  dstArch: Archetype,
  ids: ReadonlyArray<number>,
  start: number,
  end: number,
  sharedOrds: ArrayLike<number>
): Chunk | undefined => {
  const len = srcChunk.len
  const firstId = ids[start]!
  if (
    getRow(w, firstId) !== 0
    || start + len > end
    || (dstArch.chunks.length > 0 && firstId <= dstArch.chunks[dstArch.chunks.length - 1]!.ids[dstArch.chunks[dstArch.chunks.length - 1]!.len - 1]!)
  ) {
    return undefined
  }
  for (let r = 0; r < len; r++) {
    if (ids[start + r] !== srcChunk.ids[r]) return undefined
  }
  const srcArch = srcChunk.arch
  if (w.newestMark !== undefined) {
    w.cp!.keepChunkStruct(srcChunk)
    w.cp!.keepArch(dstArch)
  }
  const dstChunk = allocChunk(w, dstArch, srcChunk.wideIds, len)
  const dstCap = dstChunk.cap
  dstChunk.len = len
  if (srcChunk.wideIds) {
    ;(dstChunk.ids as Float64Array).set((srcChunk.ids as Float64Array).subarray(0, len))
  } else {
    ;(dstChunk.ids as Int32Array).set((srcChunk.ids as Int32Array).subarray(0, len))
  }
  for (let r = 0; r < len; r++) updateLocRow(w, dstChunk.ids[r]!, dstChunk.id, r)
  for (let k = 0; k < sharedOrds.length; k++) {
    const o = sharedOrds[k]!
    const sk = srcArch.ordToLocal[o]!
    const dk = dstArch.ordToLocal[o]!
    const kind = w.compKinds[o]!
    if (kind === COMP_SCALAR) {
      const sc = srcArch.compStartCol[o]!
      const dc = dstArch.compStartCol[o]!
      dstChunk.cols[dc] = copyColumn(srcChunk.cols[sc]!, dstArch.colRepr[dc]!, len, dstCap, dstChunk.cols[dc])
    } else if (kind === COMP_STRUCT) {
      const sc = srcArch.compStartCol[o]!
      const dc = dstArch.compStartCol[o]!
      const fLen = w.compStructFields[o]!.length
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
  // Retire emptied srcChunk and append dstChunk.
  srcChunk.len = 0
  srcChunk.structVersion += 1
  const cIdx = srcArch.chunks.indexOf(srcChunk)
  if (cIdx >= 0) srcArch.chunks.splice(cIdx, 1)
  retireChunk(w, srcChunk)
  srcArch.entityCount -= len
  srcArch.chunkEpoch += 1
  dstArch.chunks.push(dstChunk)
  dstArch.entityCount += len
  dstArch.chunkEpoch += 1
  w.structEpoch += 1
  return dstChunk
}

export const removeSingleBatch = (
  w: WorldState, ids: ReadonlyArray<number>,
  start: number,
  end: number,
  descriptor: ComponentDescriptor
): void => {
  if (w.hooks !== undefined || end - start <= 1) {
    for (let i = start; i < end; i++) removeComponent(w, ids[i]!, descriptor)
    return
  }
  const ord = ordinalOf(w, descriptor)
  let i = start
  while (i < end) {
    const firstId = ids[i]!
    const srcChunk = chunkOf(w, firstId)
    if (srcChunk === undefined || srcChunk.arch.ordToLocal[ord] === -1) {
      i++
      continue
    }
    const dstArch = archetypeRemoveOrdinal(w, srcChunk.arch, ord)
    const dstChunk = migrateWholeChunk(w, srcChunk, dstArch, ids, i, end, dstArch.ordinals)
    if (dstChunk !== undefined) {
      const len = dstChunk.len
      w.memberCounts[ord] = w.memberCounts[ord]! - len
      w.componentVersions[ord] = w.componentVersions[ord]! + len
      if (w.recording) {
        const log = logFor(w, w.removedLogs, ord, true)
        for (let r = 0; r < len; r++) appendLog(log, dstChunk.ids[r]!, w.tick)
      }
      i += len
      continue
    }
    removeComponent(w, firstId, descriptor)
    i++
  }
}

/**
 * Whole-chunk batch insert when consecutive commands insert the same single
 * component onto every row of a chunk in ascending id order.
 */
export const insertSingleBatch = (
  w: WorldState, ids: ReadonlyArray<number>,
  vals: ReadonlyArray<unknown>,
  start: number,
  end: number,
  descriptor: ComponentDescriptor
): void => {
  if (w.hooks !== undefined || end - start <= 1) {
    for (let i = start; i < end; i++) writeComponent(w, ids[i]!, descriptor, vals[i])
    return
  }
  const ord = ordinalOf(w, descriptor)
  let i = start
  while (i < end) {
    const firstId = ids[i]!
    const srcChunk = chunkOf(w, firstId)
    if (srcChunk === undefined) {
      i++
      continue
    }
    const srcArch = srcChunk.arch
    if (srcArch.ordToLocal[ord] !== -1) {
      writeComponent(w, firstId, descriptor, vals[i])
      i++
      continue
    }
    const dstArch = archetypeAddOrdinal(w, srcArch, ord)
    const dstChunk = migrateWholeChunk(w, srcChunk, dstArch, ids, i, end, srcArch.ordinals)
    if (dstChunk !== undefined) {
      const len = dstChunk.len
      const newLocal = dstArch.ordToLocal[ord]!
      dstChunk.defaultAddedTick[newLocal] = w.tick
      for (let r = 0; r < len; r++) {
        writeInitComponent(w, dstChunk, r, ord, vals[i + r])
      }
      if (w.changedLogFrom[ord] !== undefined) {
        const log = logFor(w, w.changedLogs, ord, false)
        for (let r = 0; r < len; r++) appendLog(log, dstChunk.ids[r]!, w.tick)
      }
      w.memberCounts[ord] = w.memberCounts[ord]! + len
      w.componentVersions[ord] = w.componentVersions[ord]! + len
      i += len
      continue
    }
    writeComponent(w, firstId, descriptor, vals[i])
    i++
  }
}

// --- Frame & tick advancement ---
export const advanceTick = (w: WorldState): number => {
  w.tick += 1
  return w.tick
}

export const advanceFrame = (w: WorldState): number => {
  const boundary = w.frameStart
  if (w.frameStart > 0) {
    if (w.anyChangedLog) {
      for (let i = 0; i < w.changedLogs.length; i++) {
        const log = w.changedLogs[i]
        if (log !== undefined) trimLog(log, w.frameStart)
      }
    }
    if (w.anyRemovedLog) {
      for (let ordinal = 0; ordinal < w.removedLogs.length; ordinal++) {
        const log = w.removedLogs[ordinal]
        if (log !== undefined) trimHeldLog(log, w.frameStart, w.removedReaders[ordinal], w.lifecycleCapacity)
      }
    }
    if (w.despawnedLog.base !== w.despawnedLog.tailPos) {
      trimHeldLog(w.despawnedLog, w.frameStart, w.despawnedReaders, w.lifecycleCapacity)
    }
    w.retainedAfter = Math.max(w.retainedAfter, w.frameStart)
  }
  w.frameStart = w.tick
  return boundary
}

export const entriesSince = (log: TickLog | undefined, since: number): ReadonlyArray<number> => {
  if (log === undefined || log.base === log.tailPos) return noSources
  const startPos = firstAfterPos(log, since)
  if (startPos >= log.tailPos) return noSources
  const startIdx = log.head + (startPos - log.base)
  return log.ids.slice(startIdx)
}

export const setNextEntity = (w: WorldState, value: number, _ids?: ReadonlySet<number>): void => {
  w.nextEntity = value
}

export const has = (w: WorldState, id: number, ordinal: number): boolean => {
  const ch = chunkOf(w, id)
  return ch !== undefined && ch.arch.ordToLocal[ordinal] !== -1
}

export const forEachHeld = (w: WorldState, id: number, visit: (ordinal: number) => void): void => {
  const ch = chunkOf(w, id)
  if (ch === undefined) return
  const ords = ch.arch.ordinals
  for (let i = 0; i < ords.length; i++) visit(ords[i]!)
}

export const valueAt = (w: WorldState, id: number, ordinal: number): unknown => {
  const ch = chunkOf(w, id)
  if (ch === undefined || ch.arch.ordToLocal[ordinal] === -1) return ABSENT
  return readChunkValue(w, ch, getRow(w, id), ordinal)
}

export const trackChanges = (w: WorldState, ordinal: number): void => {
  if (w.changedLogFrom[ordinal] !== undefined) return
  w.changedLogFrom[ordinal] = w.tick
  // Materialize lazy added/changed tick arrays on existing chunks holding `ordinal`.
  for (let a = 0; a < w.archetypes.length; a++) {
    const arch = w.archetypes[a]!
    const local = arch.ordToLocal[ordinal]!
    if (local < 0) continue
    const chunks = arch.chunks
    for (let ci = 0; ci < chunks.length; ci++) {
      const ch = chunks[ci]!
      if (ch.len === 0) continue
      ensureAddedArray(w, ch, local)
      ensureChangedArray(w, ch, local)
    }
  }
}

export const addedSinceChunk = (w: WorldState, chunk: Chunk, row: number, ordinal: number, since: number): boolean => {
  const local = chunk.arch.ordToLocal[ordinal]!
  return local >= 0 && getAddedTick(chunk, local, row) > since
}

export const changedSinceChunk = (w: WorldState, chunk: Chunk, row: number, ordinal: number, since: number): boolean => {
  const local = chunk.arch.ordToLocal[ordinal]!
  return local >= 0 && getChangedTick(chunk, local, row) > since
}

export const addedSinceId = (w: WorldState, id: number, ordinal: number, since: number): boolean => {
  const ch = chunkOf(w, id)
  return ch !== undefined && addedSinceChunk(w, ch, getRow(w, id), ordinal, since)
}

export const changedSinceId = (w: WorldState, id: number, ordinal: number, since: number): boolean => {
  const ch = chunkOf(w, id)
  return ch !== undefined && changedSinceChunk(w, ch, getRow(w, id), ordinal, since)
}

export const entityIdOf = (id: number): Entity.EntityId<any> => makeEntityId(id)

/** Fused tick + transaction + invocation entry for compiled systems (cuts V8 call depth for fast tier-up). */
export const enterStep = (w: WorldState, needsInvocation: boolean): number => {
  w.tick += 1
  if (needsInvocation) {
    w.transaction += 1
    w.reservationStart = w.nextEntity
    w.inTransaction = true
    w.transactionState.id = w.transaction
    w.transactionState.active = true
    if (w.invocation.depth === 0) {
      w.invocation.serial = w.nextRunSerial++
      w.invocation.depth = 1
    } else {
      beginRun(w)
    }
  }
  return w.tick
}

/** Fused invocation exit + fast-path transaction commit for compiled systems. */
export const exitStep = (w: WorldState, needsInvocation: boolean): void => {
  if (!needsInvocation) return
  if (w.invocation.depth === 1) {
    w.invocation.depth = 0
    w.invocation.serial = 0
  } else {
    endRun(w)
  }
  if (
    w.stagedWrites.length === 0
    && w.sparseCount === 0
    && w.newestMark === undefined
    && w.slowCommitMask === 0
    && !w.dirtyHasObj
  ) {
    w.inTransaction = false
    w.transactionState.active = false
    w.dirtyColCount = 0
  } else {
    commitTransaction(w)
  }
}

export const saveGenericColumn = (w: WorldState, chunk: Chunk, colIdx: number): void => {
  if (w.debugCtrl !== undefined) w.debugCtrl.saveGenericColumn(chunk, colIdx)
  else saveChunkColumn(w, chunk, colIdx)
}

export const isColumnF64 = (w: WorldState, ordinal: number, fieldIdx = -1): boolean =>
  fieldIdx < 0 ? w.compProvenNumeric[ordinal] === true : w.compStructFieldNumeric[ordinal]?.[fieldIdx] === true

export const relationVersion = (w: WorldState, key: symbol): number => w.relationVersions.get(key) ?? 0

export const changedCandidatesView = (w: WorldState, ordinal: number, since: number): CandidateSlice | undefined => {
  const from = w.changedLogFrom[ordinal]
  if (from === undefined || since < from || since < w.retainedAfter) return undefined
  const log = w.changedLogs[ordinal]
  if (log === undefined || log.base === log.tailPos) return { ids: emptyArray, start: 0, end: 0 }
  const startPos = firstAfterPos(log, since)
  if (startPos >= log.tailPos) return { ids: emptyArray, start: 0, end: 0 }
  return { ids: log.ids, start: log.head + (startPos - log.base), end: log.ids.length }
}

export const matchInterval = (w: WorldState, ordinal: number, since: number, ranges: Float64Array, at: number): boolean | undefined => {
  const from = w.changedLogFrom[ordinal]
  if (from === undefined || since < from || since < w.retainedAfter) return undefined
  const log = w.changedLogs[ordinal]
  const start = log === undefined ? 0 : firstAfterPos(log, since)
  const end = log?.tailPos ?? 0
  const version = w.componentVersions[ordinal]!
  if (ranges[at] === start && ranges[at + 1] === end && ranges[at + 2] === version) return true
  ranges[at] = start
  ranges[at + 1] = end
  ranges[at + 2] = version
  return false
}

export const removedSince = (w: WorldState, ordinal: number, since: number): ReadonlyArray<number> => entriesSince(w.removedLogs[ordinal], since)
export const despawnedSince = (w: WorldState, since: number): ReadonlyArray<number> => entriesSince(w.despawnedLog, since)
export const registerRemovedReader = (w: WorldState, ordinal: number, reader: LifecycleCursor): void => {
  let readers = w.removedReaders[ordinal]
  if (readers === undefined) w.removedReaders[ordinal] = readers = new Set()
  readers.add(reader)
}
export const registerDespawnedReader = (w: WorldState, reader: LifecycleCursor): void => {
  w.despawnedReaders.add(reader)
}
export const unregisterLifecycleReader = (w: WorldState, reader: LifecycleCursor): void => {
  for (const readers of w.removedReaders) readers?.delete(reader)
  w.despawnedReaders.delete(reader)
}
export const removedLagged = (w: WorldState, ordinal: number, since: number, registeredAt: number): boolean => {
  const log = w.removedLogs[ordinal]
  return Math.max(log?.droppedThrough ?? 0, w.replacedAt) > Math.max(since, registeredAt)
}
export const despawnedLagged = (w: WorldState, since: number, registeredAt: number): boolean =>
  Math.max(w.despawnedLog.droppedThrough, w.replacedAt) > Math.max(since, registeredAt)

export type World = WorldState
