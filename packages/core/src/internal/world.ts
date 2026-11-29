/**
 * World storage behind the runtime.
 *
 * Layout:
 *
 * - every component ordinal has a store: its values in pages of
 *   `PAGE_SIZE` entities indexed by entity id (`ABSENT` marks an entity
 *   without it), next to the tick each value was added and (when tracked or
 *   checkpointed) last changed at. A page exists while one of its entities
 *   holds the component: one left empty leaves its store, so ids no entity
 *   holds any more cost nothing
 * - every live entity is one `EntityRecord` stored in paged arrays indexed by
 *   id (`recordPages`), holding a 32-bit `heldMask` for ordinals 0..31 (and
 *   an overflow `heldExtra` array only when an entity holds ordinal >= 32)
 * - every component ordinal keeps a live `memberCount` and walks its own
 *   sorted store pages on full query rebuilds, eliminating per-component `Set`
 *   maintenance on spawn and despawn
 * - every component ordinal and relation keeps a membership version, bumped on
 *   structural change, so queries know when their cached match set is stale
 * - `added`/`changed` filters compare a value's ticks with the tick of the
 *   reading system's previous run
 *
 * A system run is a transaction. The first write to a slot keeps its old
 * value on the page (`saved`, `before`); commit compares each such slot with
 * its old value and stamps the changed tick of every value that differs (or
 * skips change-tick stamping entirely when no reader tracks changes on that
 * ordinal and no checkpoint/phase is active); rollback puts the old values
 * back. Ticks move only at commit, so a running system never sees its own
 * writes as changes.
 *
 * Ordinals are assigned per world from the schema, in schema order. Component
 * identity is the descriptor key, which is derived from `(kind, name)`; a bound
 * schema guarantees those names are unique.
 */
import type { Descriptor } from "../Descriptor.ts"
import * as Entity from "../Entity.ts"
import { makeEntityId } from "./entity.ts"
import * as Relation from "../Relation.ts"
import * as RelationErrors from "./relations.ts"
import * as Result from "../Result.ts"
import type { Schema } from "../Schema.ts"

/**
 * Marks a component slot that the entity does not currently have.
 */
export const ABSENT: unique symbol = Symbol("ritmo/absent")

/** Entities per page: an entity's page is `id >>> PAGE_BITS`, its slot `id & PAGE_MASK`. */
export const PAGE_BITS = 8
export const PAGE_SIZE = 1 << PAGE_BITS
export const PAGE_MASK = PAGE_SIZE - 1

/** Maximum number of numeric fields for hidden typed-array struct storage. */
const MAX_STRUCT_FIELDS = 8

/** Specialized layout kind for flat numeric record components. */
export type StructKind = "xy" | "xyz" | "generic"

/** Layout descriptor for a component stored in hidden planar Float64Array columns. */
export interface StructLayout {
  readonly keys: ReadonlyArray<string>
  readonly fieldCount: number
  readonly kind: StructKind
}

const emptyPresent = new Uint32Array(PAGE_SIZE >>> 5)

/** Detects whether `value` is a plain flat record of 1..8 numbers eligible for typed-array SoA storage. */
export const detectStructLayout = (value: unknown): StructLayout | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  if (Object.getPrototypeOf(value) !== Object.prototype) return undefined
  if (Object.getOwnPropertySymbols(value).length !== 0) return undefined
  const keys = Object.keys(value)
  const fieldCount = keys.length
  if (fieldCount === 0 || fieldCount > MAX_STRUCT_FIELDS) return undefined
  for (let i = 0; i < fieldCount; i++) {
    const desc = Object.getOwnPropertyDescriptor(value, keys[i]!)
    if (desc === undefined || desc.get !== undefined || desc.set !== undefined || typeof desc.value !== "number") {
      return undefined
    }
  }
  const kind: StructKind =
    fieldCount === 2 && keys[0] === "x" && keys[1] === "y"
      ? "xy"
      : fieldCount === 3 && keys[0] === "x" && keys[1] === "y" && keys[2] === "z"
        ? "xyz"
        : "generic"
  return { keys, fieldCount, kind }
}

/** Exact runtime check that `value` matches `layout` (plain object, exact keys, all numeric data values). */
export const matchesStructLayout = (value: unknown, layout: StructLayout): boolean => {
  if (typeof value !== "object" || value === null) return false
  if (Object.getPrototypeOf(value) !== Object.prototype) return false
  const record = value as Record<string, unknown>
  if (layout.kind === "xy") {
    if (typeof record["x"] !== "number" || typeof record["y"] !== "number") return false
    let count = 0
    for (const key in record) {
      if (key !== "x" && key !== "y") return false
      count += 1
    }
    return count === 2
  }
  if (layout.kind === "xyz") {
    if (typeof record["x"] !== "number" || typeof record["y"] !== "number" || typeof record["z"] !== "number") return false
    let count = 0
    for (const key in record) {
      if (key !== "x" && key !== "y" && key !== "z") return false
      count += 1
    }
    return count === 3
  }
  const keys = layout.keys
  const expected = keys.length
  let count = 0
  for (const _ in record) {
    if (++count > expected) return false
  }
  if (count !== expected) return false
  for (let i = 0; i < expected; i++) {
    const k = keys[i]!
    if (!Object.prototype.hasOwnProperty.call(record, k)) return false
    if (typeof record[k] !== "number") return false
  }
  return true
}

/** Materializes one slot of a planar `Float64Array` struct page into a plain object. */
export const readStructSlot = (data: Float64Array, slot: number, layout: StructLayout): Record<string, number> => {
  if (layout.kind === "xy") return { x: data[slot]!, y: data[PAGE_SIZE + slot]! }
  if (layout.kind === "xyz") return { x: data[slot]!, y: data[PAGE_SIZE + slot]!, z: data[(PAGE_SIZE << 1) + slot]! }
  const out: Record<string, number> = {}
  const keys = layout.keys
  for (let f = 0; f < keys.length; f++) {
    out[keys[f]!] = data[(f << PAGE_BITS) + slot]!
  }
  return out
}

/** Unpacks a validated flat numeric struct into planar `Float64Array` columns at `slot`. */
export const writeStructSlot = (data: Float64Array, slot: number, value: unknown, layout: StructLayout): void => {
  const record = value as Record<string, number>
  if (layout.kind === "xy") {
    data[slot] = record["x"]!
    data[PAGE_SIZE + slot] = record["y"]!
    return
  }
  if (layout.kind === "xyz") {
    data[slot] = record["x"]!
    data[PAGE_SIZE + slot] = record["y"]!
    data[(PAGE_SIZE << 1) + slot] = record["z"]!
    return
  }
  const keys = layout.keys
  for (let f = 0; f < keys.length; f++) {
    data[(f << PAGE_BITS) + slot] = record[keys[f]!]!
  }
}

/** Whether any numeric field at `slot` differs between `before` and `after` (`NaN` equals itself, `0` equals `-0`). */
const structSlotDiffers = (before: Float64Array, after: Float64Array, slot: number, fieldCount: number): boolean => {
  for (let f = 0; f < fieldCount; f++) {
    const offset = (f << PAGE_BITS) + slot
    const a = before[offset]!
    const b = after[offset]!
    if (a !== b && (a === a || b === b)) return true
  }
  return false
}

/** Whether `slot` on `page` currently holds a component value (struct or boxed). */
export const slotPresent = (page: Page, slot: number): boolean =>
  page.structData !== undefined
    ? (page.present[slot >>> 5]! & (1 << (slot & 31))) !== 0
    : page.values[slot] !== ABSENT

/**
 * `PAGE_SIZE` consecutive entity ids of one component's store. Once none of
 * its entities holds the component, its arrays become the shared empty ones
 * (every slot `ABSENT`), which nothing writes to, and it leaves the store.
 * Cells look a page up in the store when they enter it and forget it with the
 * end of their run, so none holds a page that left; a checkpoint mark that
 * kept one puts it back when rewound to.
 */
export interface Page {
  readonly ordinal: number
  /** The id of the page's first slot. */
  readonly base: number
  /**
   * Each slot's value, `ABSENT`, or `PRESENT` when the value is a number:
   * numbers are kept unboxed in `numbers`, which the page creates with its
   * first number. `numbers` holds NaN in every other slot, so one load of a
   * slot both reads a number and shows there is one (a number that is NaN
   * takes the slow path).
   */
  values: Array<unknown>
  numbers: Float64Array
  /**
   * Planar SoA columns for flat numeric record components (`field * PAGE_SIZE + slot`).
   * Absent slots hold `NaN` in field 0 (`structData[slot]`) and bit 0 in `present`.
   */
  structData: Float64Array | undefined
  /** Presence bitmask (8 words = 256 bits) for struct-mode pages. */
  present: Uint32Array
  /** Full-page snapshot taken on first transaction write to a struct page (one typed-array copy). */
  beforeStruct: Float64Array | undefined
  /** Full-page snapshot taken on first committed write in a transition phase. */
  phaseStruct: Float64Array | undefined
  added: Float64Array
  /** Whether `added` is shared with a checkpoint mark and must be copied before structural mutation. */
  addedShared: boolean
  changed: Float64Array
  /** Entities on the page that hold the component. */
  count: number
  /**
   * The transaction that last wrote to the page. While it runs, `saved` has
   * a bit for every slot it wrote, and `before` holds those slots' values
   * from before it like `values` does, with `PRESENT` for a number (in
   * `beforeNumbers`). Every other slot of `before` is `PRESENT`, so saving a
   * number writes only `beforeNumbers`. A slot saved as a number still holds
   * a number: a write that replaces it with another value moves the saved
   * number to `before`.
   */
  savedIn: number
  readonly saved: Uint32Array
  /** Whether the running transaction saved a value that is not a number: commit then checks `before` per slot. */
  savedObjects: boolean
  before: Array<unknown> | undefined
  beforeNumbers: Float64Array | undefined
  /** The phase that copied the page, and its values and changed ticks then. */
  phaseIn: number
  phaseValues: Array<unknown> | undefined
  phaseNumbers: Float64Array | undefined
  phaseChanged: Float64Array | undefined
  /** The newest checkpoint mark that keeps the page as it was when the mark was taken (0: none). */
  keptIn: number
}

/** Whether a system transaction is running, and which one. */
export interface TransactionState {
  id: number
  active: boolean
}

/** One component's pages, by page index. */
export interface Store {
  readonly pages: Array<Page | undefined>
}

/** What a page's `values` holds for a slot whose value is a number (in `numbers`). */
export const PRESENT: unique symbol = Symbol("ritmo/present")

/** A packed array (not holey, which V8 reads more slowly) of `PAGE_SIZE` copies of `value`. */
const filled = (value: unknown): Array<unknown> => {
  const array: Array<unknown> = []
  for (let slot = 0; slot < PAGE_SIZE; slot++) array.push(value)
  return array
}

export const emptyValues: Array<unknown> = filled(ABSENT)
export const emptyTicks = new Float64Array(PAGE_SIZE)
export const emptyNumbers = new Float64Array(PAGE_SIZE).fill(NaN)

/** The page's `numbers`, created on its first number. */
export const numbersOf = (page: Page): Float64Array =>
  page.numbers === emptyNumbers ? (page.numbers = new Float64Array(PAGE_SIZE).fill(NaN)) : page.numbers

/**
 * Whether a slot holds a number, or, when empty, whether its page holds
 * numbers: which cell class to make for it (both read every value).
 */
export const holdsNumber = (page: Page, slot: number): boolean => {
  const value = page.values[slot]
  return value === PRESENT || (value === ABSENT && page.numbers !== emptyNumbers)
}

/** The page's `beforeNumbers`, created on the first number a transaction saves. */
export const beforeNumbersOf = (page: Page): Float64Array =>
  page.beforeNumbers ??= new Float64Array(PAGE_SIZE)

export interface EntityRecord {
  /** What an entity from a query is typed as for `commands`. */
  readonly kind: "EntityRef"
  readonly id: number
  /**
   * The public id value handed out for this entity, created once.
   */
  readonly entityId: Entity.EntityId<any, any>
  /**
   * Bitmask of held component ordinals 0..31.
   */
  heldMask: number
  /**
   * Overflow 32-bit words for ordinals >= 32 (word 0 holds ordinals 32..63, etc.).
   * `undefined` whenever the entity holds no ordinal >= 32.
   */
  heldExtra: Array<number> | undefined
  /** The name of the component at an ordinal, for error messages (shared by the world's records). */
  readonly nameAt: (ordinal: number) => string
  alive: boolean
}

export const hasOrdinal = (record: EntityRecord, ordinal: number): boolean =>
  ordinal < 32
    ? (record.heldMask & (1 << ordinal)) !== 0
    : record.heldExtra !== undefined && ((record.heldExtra[(ordinal >>> 5) - 1]! & (1 << (ordinal & 31))) !== 0)

export const forEachHeld = (record: EntityRecord, visit: (ordinal: number) => void): void => {
  let bits = record.heldMask | 0
  while (bits !== 0) {
    const lowest = bits & -bits
    visit(31 - Math.clz32(lowest))
    bits ^= lowest
  }
  const extra = record.heldExtra
  if (extra !== undefined) {
    for (let word = 0; word < extra.length; word++) {
      let ebits = extra[word]! | 0
      const base = (word + 1) << 5
      while (ebits !== 0) {
        const lowest = ebits & -ebits
        visit(base + 31 - Math.clz32(lowest))
        ebits ^= lowest
      }
    }
  }
}

/** Whether a write replaced a value with a different one; `NaN` equals itself. */
const differs = (before: unknown, after: unknown): boolean =>
  before !== after && (before === before || after === after)

/**
 * An append-only list of entity ids with per-tick runs (`runTicks`, `runEnds`
 * in absolute log positions) and a `head` cursor so front trims are O(1)
 * amortized and never push a tick per entity.
 */
interface TickLog {
  readonly ids: Array<number>
  /** Index in `ids` of the first active entry (at absolute position `base`). */
  head: number
  /** Per-tick runs: `runTicks[i]` covers positions `[prevEnd, runEnds[i])`. */
  readonly runTicks: Array<number>
  readonly runEnds: Array<number>
  runHead: number
  /** Newest tick of any dropped entry. */
  droppedThrough: number
  /** Absolute position of `ids[head]` among all entries ever appended. */
  base: number
  /** Absolute position of the next appended entry (`base + (ids.length - head)`). */
  tailPos: number
  /** While a checkpoint is held: the dropped entries a rewind can put back. */
  grave: Grave | undefined
}

/**
 * Entries dropped since the oldest held mark was taken, with their
 * positions, oldest first. Only those before `end`, where the log stood when
 * the newest mark was taken, are kept.
 */
interface Grave {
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

/** Forgets the entries of `grave` from `index` on. */
const truncateGrave = (grave: Grave, index: number): void => {
  grave.positions.length = index
  grave.ids.length = index
  grave.ticks.length = index
}

/** Index of the first entry of `grave` at or past `position`. */
const graveIndexOf = (grave: Grave, position: number): number => {
  let low = 0
  let high = grave.positions.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (grave.positions[middle]! >= position) high = middle
    else low = middle + 1
  }
  return low
}

const appendLog = (log: TickLog, id: number, tick: number): void => {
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

/** Drops every entry of `log` with no mark held: nothing can bring them back. */
const forgetLog = (log: TickLog): void => {
  log.base = log.tailPos
  log.ids.length = 0
  log.head = 0
  log.runTicks.length = 0
  log.runEnds.length = 0
  log.runHead = 0
  log.grave = undefined
}

/** Absolute position of the first active entry recorded after `since`. */
const firstAfterPos = (log: TickLog, since: number): number => {
  let low = log.runHead
  const len = log.runTicks.length
  if (low === len) return log.tailPos
  // Fast check: newest tick is <= since -> nothing after `since`.
  if (log.runTicks[len - 1]! <= since) return log.tailPos
  // Fast check: oldest tick is > since -> everything from `base`.
  if (log.runTicks[low]! > since) return log.base
  let high = len
  while (low < high) {
    const middle = (low + high) >>> 1
    if (log.runTicks[middle]! > since) high = middle
    else low = middle + 1
  }
  return low === log.runHead ? log.base : log.runEnds[low - 1]!
}

/** Tick of the active entry at absolute position `pos`. */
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

/** Drops entries recorded at or before `boundary`. */
const trimLog = (log: TickLog, boundary: number): void => {
  const after = firstAfterPos(log, boundary)
  if (after > log.base) dropFront(log, after - log.base)
}

/**
 * A registered lifecycle reader's position: the tick of its previous
 * completed run, the same cursor its `added`/`changed` filters use.
 */
export interface LifecycleCursor {
  readonly lastRun: number
}

/**
 * Drops entries at or before `windowBoundary` that every registered reader
 * has read, then drops the oldest entries past `capacity`.
 */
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

/** A page as it was when a checkpoint mark was taken. Empty pages keep the shared empty arrays. */
interface KeptPage {
  readonly values: Array<unknown>
  readonly numbers: Float64Array
  readonly structData: Float64Array | undefined
  readonly present: Uint32Array | undefined
  readonly structLayout: StructLayout | undefined
  readonly added: Float64Array
  readonly changed: Float64Array
  readonly count: number
}

/** An entity as it was when a mark was taken: its record, or `undefined` when the id was not alive then. */
interface KeptRecord {
  readonly record: EntityRecord | undefined
  readonly heldMask: number
  readonly heldExtra: ReadonlyArray<number> | undefined
}

/** Where a removed or despawned log stood when a mark was taken: entries at positions `base` to `end`. */
interface KeptLog {
  readonly base: number
  readonly end: number
  readonly droppedThrough: number
}

/**
 * A checkpoint's hold on the world. Maps are allocated lazily on first change
 * after the mark so taking a checkpoint allocates nothing for untouched areas.
 */
export interface WorldMark {
  readonly id: number
  /** The change tick it was taken at: everything stamped after it happened after the mark. */
  readonly tick: number
  /** The tick the frame it was taken in started at: the next frame's trim boundary. */
  readonly frameStart: number
  readonly nextEntity: number
  pages: Map<Page, KeptPage> | undefined
  records: Map<number, KeptRecord> | undefined
  /** Per relation key, each source's target then (`undefined`: none). */
  targets: Map<symbol, Map<number, number | undefined>> | undefined
  /** Per relation key, each target's sources then (`undefined`: none). */
  sources: Map<symbol, Map<number, ReadonlyArray<number> | undefined>> | undefined
  /** Per scope key, its members then (`undefined`: no members). */
  scopes: Map<symbol, ReadonlySet<number> | undefined> | undefined
  /** Per entity, its scope then (`undefined`: none). */
  entityScopes: Map<number, symbol | undefined> | undefined
  readonly removedLogs: ReadonlyArray<KeptLog | undefined> | undefined
  readonly despawnedLog: KeptLog
}

/**
 * What a rewind changed, for readers that did not rewind.
 */
export interface WorldRewind {
  readonly tick: number
  readonly written: ReadonlyMap<number, ReadonlySet<number>>
  readonly back: ReadonlyMap<number, ReadonlySet<number>>
  readonly gone: ReadonlyMap<number, ReadonlyMap<number, number>>
  readonly despawned: ReadonlySet<number>
  readonly removedAfter: ReadonlyArray<readonly [ordinal: number, id: number, tick: number]>
  readonly despawnedAfter: ReadonlyArray<readonly [id: number, tick: number]>
}

const emptyMap = new Map<never, never>()
const emptySet = new Set<never>()
const emptyArray: ReadonlyArray<never> = []
const absentRecord: KeptRecord = { record: undefined, heldMask: 0, heldExtra: undefined }

const keptLog = (log: TickLog): KeptLog => {
  const end = log.tailPos
  log.grave ??= { positions: [], ids: [], ticks: [], end }
  log.grave.end = end
  return { base: log.base, end, droppedThrough: log.droppedThrough }
}

/**
 * Puts a removed or despawned log back to what it held at `kept` (empty when
 * the log did not exist then), and returns the entries made after it.
 */
const rewindLog = (log: TickLog, kept: KeptLog | undefined, collectAfter: boolean): Array<readonly [id: number, tick: number]> => {
  const after: Array<readonly [number, number]> = []
  const end = kept === undefined ? -1 : kept.end
  const grave = log.grave
  const ids: Array<number> = []
  const ticks: Array<number> = []
  if (grave !== undefined) {
    for (let index = 0; index < grave.ids.length; index++) {
      const position = grave.positions[index]!
      if (kept !== undefined && position >= kept.base && position < end) {
        ids.push(grave.ids[index]!)
        ticks.push(grave.ticks[index]!)
      } else if (collectAfter && position >= end) {
        after.push([grave.ids[index]!, grave.ticks[index]!])
      }
    }
  }
  const activeLen = log.tailPos - log.base
  let run = log.runHead
  const head = log.head
  for (let index = 0; index < activeLen; index++) {
    const position = log.base + index
    while (log.runEnds[run]! <= position) run++
    const t = log.runTicks[run]!
    if (position < end) {
      ids.push(log.ids[head + index]!)
      ticks.push(t)
    } else if (collectAfter) {
      after.push([log.ids[head + index]!, t])
    }
  }
  if (kept === undefined) {
    log.base = log.tailPos
    if (grave !== undefined) {
      truncateGrave(grave, 0)
      grave.end = log.base
    }
  } else {
    if (grave !== undefined) {
      truncateGrave(grave, graveIndexOf(grave, kept.base))
      grave.end = kept.end
    }
    log.base = kept.base
    log.droppedThrough = kept.droppedThrough
  }
  log.ids.length = 0
  log.head = 0
  log.runTicks.length = 0
  log.runEnds.length = 0
  log.runHead = 0
  log.tailPos = log.base
  for (let index = 0; index < ids.length; index++) {
    appendLog(log, ids[index]!, ticks[index]!)
  }
  return after
}

/** Forgets the dropped entries of `log` that no mark in `held` can bring back. */
const releaseLog = (log: TickLog, kept: ReadonlyArray<KeptLog | undefined>, held: boolean): void => {
  const grave = log.grave
  if (grave === undefined) return
  if (!held) {
    log.grave = undefined
    return
  }
  let from = log.base
  let end = 0
  for (const entry of kept) {
    if (entry === undefined) continue
    from = Math.min(from, entry.base)
    end = Math.max(end, entry.end)
  }
  truncateGrave(grave, graveIndexOf(grave, end))
  grave.end = end
  const drop = graveIndexOf(grave, from)
  grave.positions.splice(0, drop)
  grave.ids.splice(0, drop)
  grave.ticks.splice(0, drop)
}

const addTo = (map: Map<number, Set<number>>, ordinal: number, id: number): void => {
  let set = map.get(ordinal)
  if (set === undefined) {
    set = new Set()
    map.set(ordinal, set)
  }
  set.add(id)
}

type ComponentDescriptor = Descriptor<"component", string, any>

const noSources: ReadonlyArray<number> = Object.freeze([])

/** Zero-allocation view into a tick log slice. */
export interface CandidateSlice {
  readonly ids: ReadonlyArray<number>
  readonly start: number
  readonly end: number
}

/** Per-ordinal cache for pure single-component `changed(X)` query results. */
export interface ChangedQueryCache {
  version: number
  fromPos: number
  toPos: number
  records: ReadonlyArray<EntityRecord>
}

export type World = ReturnType<typeof makeWorld>

/**
 * Structural-change callbacks used by the debug tracer.
 */
export interface WorldHooks {
  spawned(id: number, components: Readonly<Record<string, unknown>>): void
  despawned(id: number): void
  inserted(id: number, ordinal: number, value: unknown): void
  overwritten(id: number, ordinal: number, before: unknown, after: unknown): void
  removed(id: number, ordinal: number): void
  related(sourceId: number, relation: Relation.Relation.Any, targetId: number): void
  unrelated(sourceId: number, relation: Relation.Relation.Any): void
}

/**
 * `lifecycleCapacity` caps each removed/despawned log, like
 * `Runtime.streamCapacity` caps event streams. `freezesValues` (a runtime
 * made with `debug`) makes `componentWrite` hand out cells that freeze what
 * they write (`deepFreeze`).
 */
export const makeWorld = <S extends Schema.Any>(schema: S, lifecycleCapacity: number, freezesValues = false) => {
  let nextEntity = 1
  const recordPages: Array<Array<EntityRecord | undefined> | undefined> = []
  const recordPageCounts: Array<number> = []
  const freeRecordPages: Array<Array<EntityRecord | undefined>> = []
  let firstRecordPage = Infinity
  let lastRecordPage = -1
  let liveEntityCount = 0

  const recordAt = (id: number): EntityRecord | undefined => {
    if (id < 0) return undefined
    const page = recordPages[id >>> PAGE_BITS]
    if (page === undefined) return undefined
    const record = page[id & PAGE_MASK]
    return record !== undefined && record.id === id ? record : undefined
  }

  const hasRecord = (id: number): boolean => recordAt(id) !== undefined

  const setRecord = (id: number, record: EntityRecord): void => {
    const pIdx = id >>> PAGE_BITS
    let page = recordPages[pIdx]
    if (page === undefined) {
      page = freeRecordPages.length > 0 ? freeRecordPages.pop()! : new Array<EntityRecord | undefined>(PAGE_SIZE)
      while (recordPages.length < pIdx) {
        recordPages.push(undefined)
        recordPageCounts.push(0)
      }
      recordPages[pIdx] = page
      recordPageCounts[pIdx] = 0
      if (pIdx < firstRecordPage) firstRecordPage = pIdx
      if (pIdx > lastRecordPage) lastRecordPage = pIdx
    }
    const slot = id & PAGE_MASK
    if (page[slot] === undefined) {
      recordPageCounts[pIdx] = recordPageCounts[pIdx]! + 1
      liveEntityCount += 1
    }
    page[slot] = record
  }

  const deleteRecord = (id: number): void => {
    const pIdx = id >>> PAGE_BITS
    const page = recordPages[pIdx]
    if (page === undefined) return
    const slot = id & PAGE_MASK
    if (page[slot] !== undefined) {
      page[slot] = undefined
      liveEntityCount -= 1
      const nextCount = recordPageCounts[pIdx]! - 1
      recordPageCounts[pIdx] = nextCount
      if (nextCount === 0) {
        recordPages[pIdx] = undefined
        if (freeRecordPages.length < 64) freeRecordPages.push(page)
        if (liveEntityCount === 0) {
          firstRecordPage = Infinity
          lastRecordPage = -1
        } else {
          if (pIdx === firstRecordPage) {
            let p = pIdx + 1
            while (p <= lastRecordPage && recordPages[p] === undefined) p += 1
            firstRecordPage = p <= lastRecordPage ? p : Infinity
          }
          if (pIdx === lastRecordPage) {
            let p = pIdx - 1
            while (p >= firstRecordPage && recordPages[p] === undefined) p -= 1
            lastRecordPage = p >= firstRecordPage ? p : -1
          }
        }
      }
    }
  }

  const forEachRecord = (visit: (record: EntityRecord) => void): void => {
    if (liveEntityCount === 0) return
    for (let p = firstRecordPage; p <= lastRecordPage; p++) {
      const page = recordPages[p]
      if (page === undefined) continue
      for (let slot = 0; slot < PAGE_SIZE; slot++) {
        const record = page[slot]
        if (record !== undefined) visit(record)
      }
    }
  }

  const ordinals = new Map<symbol, number>()
  const descriptors: Array<ComponentDescriptor> = []
  const memberCounts: Array<number> = []
  const stores: Array<Store> = []
  const firstLivePage: Array<number> = []
  const lastLivePage: Array<number> = []
  const freeValues: Array<Array<unknown>> = []
  const freeNumbers: Array<Float64Array> = []
  const freeTicks: Array<Float64Array> = []
  const componentVersions: Array<number> = []
  /** Per-ordinal flat numeric struct layout (`undefined` until detected or when disabled). */
  const structLayouts: Array<StructLayout | undefined> = []
  /** Per-ordinal flag: `true` disables struct storage (debug freezing, non-struct values, or demotion). */
  const structDisabled: Array<boolean> = []
  /** Bumped when an ordinal promotes to or demotes from struct storage so queries refresh accessors. */
  const layoutVersions: Array<number> = []
  /**
   * Bumped on every spawn and despawn, for queries without required components.
   */
  let entitiesVersion = 0

  const relationTargets = new Map<symbol, Map<number, number>>()
  const relatedSources = new Map<symbol, Map<number, Array<number>>>()
  const relationVersions = new Map<symbol, number>()
  const relationDefinitions = Object.values(schema.relations) as ReadonlyArray<Relation.Relation.Any>
  /** Number of live relation edges in the world; skips relation scans on despawn when 0. */
  let activeRelations = 0

  /**
   * The world change tick. It advances for every system run and every command
   * flush; all writes in that span are stamped with it.
   */
  let tick = 0
  const changedLogs: Array<TickLog | undefined> = []
  const changedCaches: Array<ChangedQueryCache | undefined> = []
  /** Whether any query tracks membership incrementally on this ordinal. */
  const querySubscribed: Array<boolean> = []
  const membershipRecords: Array<Array<EntityRecord>> = []
  const membershipVersions: Array<Array<number>> = []
  const membershipFrom: Array<number> = []
  const frameVersions: Array<number> = []
  let anyMembershipDirty = false
  /**
   * Per ordinal, the tick from which the changed log is complete, or
   * `undefined` while no query filters on the component (writes then skip the
   * log and `page.changed` stamping entirely when no checkpoint/phase is open).
   */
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

  let transaction = 0
  let inTransaction = false
  const savedPages: Array<Page> = []
  let savedCount = 0
  let inRun = false
  const handedOut: Array<{ live: boolean; accessors?: ReadonlyArray<{ reset(): void }> }> = []
  let handedOutCount = 0
  const transactionState: TransactionState = { id: 0, active: false }

  let phase = 0
  let inPhase = false
  const phasePages: Array<Page> = []

  const scopeByEntity = new Map<number, symbol>()
  const scopeMembers = new Map<symbol, Set<number>>()

  let hooks: WorldHooks | undefined
  let droppedEdge: ((sourceId: number, relation: Relation.Relation.Any, targetId: number) => void) | undefined
  let hookDepth = 0

  const nameAt = (ordinal: number): string => descriptors[ordinal]?.name ?? `component #${ordinal}`

  const ordinalOf = (descriptor: ComponentDescriptor): number => {
    const known = ordinals.get(descriptor.key)
    if (known !== undefined) {
      return known
    }
    const ordinal = descriptors.length
    ordinals.set(descriptor.key, ordinal)
    descriptors.push(descriptor)
    memberCounts.push(0)
    stores.push({ pages: [] })
    firstLivePage.push(Infinity)
    lastLivePage.push(-1)
    componentVersions.push(0)
    querySubscribed.push(false)
    membershipRecords.push([])
    membershipVersions.push([])
    membershipFrom.push(0)
    frameVersions.push(0)
    changedCaches.push(undefined)
    structLayouts.push(undefined)
    structDisabled.push(freezesValues)
    layoutVersions.push(0)
    return ordinal
  }

  for (const descriptor of Object.values(schema.components) as ReadonlyArray<ComponentDescriptor>) {
    ordinalOf(descriptor)
  }

  const pageAt = (ordinal: number, id: number): Page | undefined => stores[ordinal]!.pages[id >>> PAGE_BITS]

  const pageFor = (ordinal: number, id: number): Page => {
    const pages = stores[ordinal]!.pages
    const index = id >>> PAGE_BITS
    let page = pages[index]
    if (page === undefined) {
      page = {
        ordinal,
        base: index << PAGE_BITS,
        values: emptyValues,
        numbers: emptyNumbers,
        structData: undefined,
        present: emptyPresent,
        beforeStruct: undefined,
        phaseStruct: undefined,
        added: emptyTicks,
        addedShared: false,
        changed: emptyTicks,
        count: 0,
        savedIn: 0,
        saved: new Uint32Array(PAGE_SIZE >>> 5),
        savedObjects: false,
        before: undefined,
        beforeNumbers: undefined,
        phaseIn: 0,
        phaseValues: undefined,
        phaseNumbers: undefined,
        phaseChanged: undefined,
        keptIn: 0
      }
      while (pages.length < index) pages.push(undefined)
      pages[index] = page
      if (index < firstLivePage[ordinal]!) firstLivePage[ordinal] = index
      if (index > lastLivePage[ordinal]!) lastLivePage[ordinal] = index
    }
    return page
  }

  /**
   * Demotes `ordinal` from hidden typed-array struct storage back to boxed
   * storage, converting every live page (and any active transaction or phase
   * backup) without losing values or fabricating false change events.
   */
  const demoteStruct = (ordinal: number): void => {
    const layout = structLayouts[ordinal]
    if (layout === undefined) {
      structDisabled[ordinal] = true
      return
    }
    structLayouts[ordinal] = undefined
    structDisabled[ordinal] = true
    layoutVersions[ordinal] = layoutVersions[ordinal]! + 1
    const fieldCount = layout.fieldCount
    const pages = stores[ordinal]!.pages
    for (let p = 0; p < pages.length; p++) {
      const page = pages[p]
      if (page === undefined || page.structData === undefined) continue
      const data = page.structData
      const present = page.present
      const values = freeValues.length > 0 ? freeValues.pop()! : filled(ABSENT)
      const inTx = inTransaction && page.savedIn === transaction
      const beforeStruct = inTx ? page.beforeStruct! : undefined
      let before: Array<unknown> | undefined
      if (inTx) {
        before = page.before ?? (page.before = filled(PRESENT))
        page.savedObjects = true
      }
      const inPh = inPhase && page.phaseIn === phase && page.phaseStruct !== undefined
      const phaseStruct = inPh ? page.phaseStruct! : undefined
      const phaseValues = inPh ? filled(ABSENT) : undefined
      for (let word = 0; word < present.length; word++) {
        let bits = present[word]! | 0
        if (bits === 0) continue
        const base = word << 5
        while (bits !== 0) {
          const lowest = bits & -bits
          const slot = base + 31 - Math.clz32(lowest)
          bits ^= lowest
          const currentObj = readStructSlot(data, slot, layout)
          values[slot] = currentObj
          if (beforeStruct !== undefined) {
            if (structSlotDiffers(beforeStruct, data, slot, fieldCount)) {
              page.saved[word] = page.saved[word]! | lowest
              before![slot] = readStructSlot(beforeStruct, slot, layout)
            }
          }
          if (phaseStruct !== undefined) {
            phaseValues![slot] = structSlotDiffers(phaseStruct, data, slot, fieldCount)
              ? readStructSlot(phaseStruct, slot, layout)
              : currentObj
          }
        }
      }
      page.values = values
      page.structData = undefined
      page.present = emptyPresent
      page.beforeStruct = undefined
      if (inPh) {
        page.phaseValues = phaseValues
        page.phaseNumbers = undefined
        page.phaseStruct = undefined
      }
    }
    for (let index = 0; index < handedOutCount; index++) {
      const accessors = handedOut[index]!.accessors
      if (accessors !== undefined) for (let at = 0; at < accessors.length; at++) accessors[at]!.reset()
    }
  }

  const holdBit = (record: EntityRecord, ordinal: number): void => {
    if (ordinal < 32) {
      record.heldMask |= 1 << ordinal
    } else {
      const word = (ordinal >>> 5) - 1
      let extra = record.heldExtra
      if (extra === undefined) {
        extra = []
        record.heldExtra = extra
      }
      while (extra.length <= word) extra.push(0)
      extra[word] = extra[word]! | (1 << (ordinal & 31))
    }
  }

  const dropBit = (record: EntityRecord, ordinal: number): void => {
    if (ordinal < 32) {
      record.heldMask &= ~(1 << ordinal)
    } else if (record.heldExtra !== undefined) {
      const word = (ordinal >>> 5) - 1
      record.heldExtra[word] = record.heldExtra[word]! & ~(1 << (ordinal & 31))
    }
  }

  /** The value of a component the entity holds (`ABSENT` when it does not). */
  const valueAt = (record: EntityRecord, ordinal: number): unknown => {
    const page = pageAt(ordinal, record.id)
    if (page === undefined) return ABSENT
    const slot = record.id & PAGE_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) return ABSENT
      return readStructSlot(page.structData, slot, structLayouts[ordinal]!)
    }
    const value = page.values[slot]
    return value === PRESENT ? page.numbers[slot] : value
  }

  /** Ensures `page.changed` is writable (materializing from `added` when lazy). */
  const ensureChangedTicks = (page: Page): Float64Array => {
    if (page.changed === emptyTicks) {
      page.changed = page.added === emptyTicks ? new Float64Array(PAGE_SIZE) : page.added.slice()
    }
    return page.changed
  }

  /** The page holding `id`'s slot, with storage to write into. */
  const ensurePage = (ordinal: number, id: number): Page => {
    const page = pageFor(ordinal, id)
    if (newestMark !== undefined) keepPage(page)
    const layout = structLayouts[ordinal]
    if (layout !== undefined) {
      if (page.structData === undefined) {
        const data = new Float64Array(PAGE_SIZE * layout.fieldCount)
        data.fill(NaN, 0, PAGE_SIZE)
        page.structData = data
        page.present = new Uint32Array(PAGE_SIZE >>> 5)
        page.added = freeTicks.length > 0 ? freeTicks.pop()! : new Float64Array(PAGE_SIZE)
        page.addedShared = false
        page.changed = changedLogFrom[ordinal] !== undefined || newestMark !== undefined || inPhase
          ? (freeTicks.length > 0 ? freeTicks.pop()! : new Float64Array(PAGE_SIZE))
          : emptyTicks
      } else if (page.addedShared) {
        page.added = page.added.slice()
        page.addedShared = false
      }
      return page
    }
    if (page.values === emptyValues) {
      page.values = freeValues.length > 0 ? freeValues.pop()! : filled(ABSENT)
      page.added = freeTicks.length > 0 ? freeTicks.pop()! : new Float64Array(PAGE_SIZE)
      page.addedShared = false
      page.changed = changedLogFrom[ordinal] !== undefined || newestMark !== undefined || inPhase
        ? (freeTicks.length > 0 ? freeTicks.pop()! : new Float64Array(PAGE_SIZE))
        : emptyTicks
    } else if (page.addedShared) {
      page.added = page.added.slice()
      page.addedShared = false
    }
    return page
  }

  const releasePage = (page: Page, recycle = true): void => {
    if (recycle) {
      if (page.values !== emptyValues && freeValues.length < 64) freeValues.push(page.values)
      if (page.numbers !== emptyNumbers && freeNumbers.length < 64) freeNumbers.push(page.numbers)
      if (page.added !== emptyTicks && !page.addedShared && freeTicks.length < 64) freeTicks.push(page.added)
      if (page.changed !== emptyTicks && freeTicks.length < 64) freeTicks.push(page.changed)
    }
    page.values = emptyValues
    page.numbers = emptyNumbers
    page.structData = undefined
    page.present = emptyPresent
    page.beforeStruct = undefined
    page.phaseStruct = undefined
    page.added = emptyTicks
    page.addedShared = false
    page.changed = emptyTicks
    page.before = undefined
    page.beforeNumbers = undefined
    const ord = page.ordinal
    const pages = stores[ord]!.pages
    const index = page.base >>> PAGE_BITS
    if (pages[index] === page) {
      pages[index] = undefined
      if (index === firstLivePage[ord]) {
        let p = index + 1
        const last = lastLivePage[ord]!
        while (p <= last && pages[p] === undefined) p += 1
        firstLivePage[ord] = p <= last ? p : Infinity
      }
      if (index === lastLivePage[ord]) {
        let p = index - 1
        const first = firstLivePage[ord]!
        while (p >= first && pages[p] === undefined) p -= 1
        lastLivePage[ord] = p >= first ? p : -1
      }
    }
  }

  const clearSlot = (record: EntityRecord, ordinal: number): void => {
    const page = pageAt(ordinal, record.id)!
    if (newestMark !== undefined) keepPage(page)
    const slot = record.id & PAGE_MASK
    if (page.structData !== undefined) {
      page.present[slot >>> 5] = page.present[slot >>> 5]! & ~(1 << (slot & 31))
      page.structData[slot] = NaN
    } else {
      page.values[slot] = ABSENT
      if (page.numbers !== emptyNumbers) page.numbers[slot] = NaN
    }
    page.count -= 1
    if (page.count === 0 && !inTransaction && !inPhase) releasePage(page)
  }

  const bumpMembership = (record: EntityRecord, ordinal: number): void => {
    const version = componentVersions[ordinal]! + 1
    componentVersions[ordinal] = version
    if (!querySubscribed[ordinal]) {
      membershipFrom[ordinal] = version
      return
    }
    // Once incremental tracking overflowed this frame, stay overflowed until advanceFrame resets frameVersions.
    if (membershipFrom[ordinal]! > frameVersions[ordinal]!) {
      membershipFrom[ordinal] = version
      return
    }
    const recordsList = membershipRecords[ordinal]!
    const limit = Math.min(512, (memberCounts[ordinal]! >>> 2) + 64)
    if (recordsList.length >= limit) {
      if (recordsList.length > 0) {
        recordsList.length = 0
        membershipVersions[ordinal]!.length = 0
      }
      membershipFrom[ordinal] = version
      return
    }
    recordsList.push(record)
    membershipVersions[ordinal]!.push(version)
    anyMembershipDirty = true
  }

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

  /**
   * Stamps a slot as changed at the current tick, logging it once per tick.
   */
  const stampChanged = (page: Page, slot: number): void => {
    const ordinal = page.ordinal
    const logged = changedLogFrom[ordinal] !== undefined
    if (!logged && newestMark === undefined && !inPhase && page.changed === emptyTicks) return
    const changed = ensureChangedTicks(page)
    if (changed[slot] === tick) return
    changed[slot] = tick
    if (logged) {
      appendLog(logFor(changedLogs, ordinal, false), page.base + slot, tick)
    }
  }

  const bumpRelation = (key: symbol): void => {
    relationVersions.set(key, (relationVersions.get(key) ?? 0) + 1)
  }

  const entityIdOf = (id: number): Entity.EntityId<any, any> => makeEntityId(id)

  const allocateEntity = (): Entity.EntityId<any, any> => {
    const id = makeEntityId(nextEntity)
    nextEntity += 1
    return id
  }

  const spawnEntity = (
    entityId: Entity.EntityId<any, any>,
    components: ReadonlyArray<Entity.StagedComponent>
  ): void => {
    if (newestMark !== undefined) keepRecord(entityId)
    let record = recordAt(entityId)
    if (record === undefined) {
      record = {
        kind: "EntityRef",
        id: entityId,
        entityId,
        heldMask: 0,
        heldExtra: undefined,
        nameAt,
        alive: true
      }
      setRecord(record.id, record)
      entitiesVersion += 1
    }
    if (hooks !== undefined) {
      hookDepth += 1
      const written: Record<string, unknown> = {}
      for (let index = 0; index < components.length; index++) {
        const component = components[index]!
        writeRecord(record, ordinalOf(component[0]), component[1])
        written[component[0].name] = component[1]
      }
      hookDepth -= 1
      hooks.spawned(record.id, written)
      return
    }
    for (let index = 0; index < components.length; index++) {
      const component = components[index]!
      writeRecord(record, ordinalOf(component[0]), component[1])
    }
  }

  const writeOutsideTransaction = (page: Page, slot: number, value: unknown): void => {
    if (newestMark !== undefined) keepPage(page)
    if (page.structData !== undefined) {
      const layout = structLayouts[page.ordinal]!
      if (!matchesStructLayout(value, layout)) {
        demoteStruct(page.ordinal)
        const before = slotValue(page, slot)
        writeSlot(page, slot, value)
        if (differs(before, value)) stampChanged(page, slot)
        return
      }
      const data = page.structData
      const keys = layout.keys
      const record = value as Record<string, number>
      let changed = false
      for (let f = 0; f < keys.length; f++) {
        const offset = (f << PAGE_BITS) + slot
        const oldVal = data[offset]!
        const newVal = record[keys[f]!]!
        if (oldVal !== newVal && (oldVal === oldVal || newVal === newVal)) changed = true
        data[offset] = newVal
      }
      if (changed) stampChanged(page, slot)
      return
    }
    const before = slotValue(page, slot)
    writeSlot(page, slot, value)
    if (differs(before, value)) stampChanged(page, slot)
  }

  const touchPage = (page: Page): void => {
    page.savedIn = transaction
    if (page.structData !== undefined) {
      const data = page.structData
      const before = page.beforeStruct ?? (page.beforeStruct = new Float64Array(data.length))
      before.set(data)
      savedPages[savedCount++] = page
      return
    }
    page.before ??= filled(PRESENT)
    if (page.numbers !== emptyNumbers) page.beforeNumbers ??= new Float64Array(PAGE_SIZE)
    savedPages[savedCount++] = page
  }

  const touchStructPage = (page: Page): void => {
    page.savedIn = transaction
    const data = page.structData!
    const before = page.beforeStruct ?? (page.beforeStruct = new Float64Array(data.length))
    before.set(data)
    savedPages[savedCount++] = page
  }

  const forEachSaved = (page: Page, visit: (slot: number) => void): void => {
    const saved = page.saved
    for (let word = 0; word < saved.length; word++) {
      let bits = saved[word]!
      while (bits !== 0) {
        const lowest = bits & -bits
        visit((word << 5) + 31 - Math.clz32(lowest))
        bits ^= lowest
      }
    }
  }

  const slotValue = (page: Page, slot: number): unknown => {
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) return ABSENT
      return readStructSlot(page.structData, slot, structLayouts[page.ordinal]!)
    }
    const value = page.values[slot]
    return value === PRESENT ? page.numbers[slot] : value
  }

  const savedNumber = (page: Page, slot: number): boolean => page.before![slot] === PRESENT

  const savedValue = (page: Page, slot: number): unknown =>
    savedNumber(page, slot) ? page.beforeNumbers![slot] : page.before![slot]

  const writeSlot = (page: Page, slot: number, value: unknown): void => {
    if (typeof value === "number") {
      const nums = page.numbers === emptyNumbers
        ? (page.numbers = freeNumbers.length > 0 ? freeNumbers.pop()! : new Float64Array(PAGE_SIZE).fill(NaN))
        : page.numbers
      nums[slot] = value
      page.values[slot] = PRESENT
    } else {
      page.values[slot] = value
      if (page.numbers !== emptyNumbers) page.numbers[slot] = NaN
    }
  }

  const savedDiffers = (page: Page, slot: number): boolean => {
    if (savedNumber(page, slot)) return differs(page.beforeNumbers![slot], page.numbers[slot])
    const after = page.values[slot]
    return differs(page.before![slot], after === PRESENT ? page.numbers[slot] : after)
  }

  const beginTransaction = (): void => {
    transaction += 1
    inTransaction = true
    transactionState.id = transaction
    transactionState.active = true
  }

  const commitTransaction = (): void => {
    inTransaction = false
    transactionState.active = false
    const hasMark = newestMark !== undefined
    const trackingPhase = inPhase
    for (let index = 0; index < savedCount; index++) {
      const page = savedPages[index]!
      if (hasMark && page.keptIn !== newestMark!.id) keepCommittedPage(page)
      if (trackingPhase && page.phaseIn !== phase) savePhasePage(page)
      const needsStamp = hasMark || trackingPhase || changedLogFrom[page.ordinal] !== undefined
      if (page.structData !== undefined) {
        if (needsStamp) commitStruct(page)
        continue
      }
      if (page.savedObjects) {
        if (needsStamp) commitMixed(page)
        else commitMixedFast(page)
      } else if (needsStamp) {
        commitNumbers(page)
      } else {
        page.saved.fill(0)
      }
    }
    savedCount = 0
  }

  /** Stamps present slots on a struct page whose numeric fields differ from `beforeStruct`. */
  const commitStruct = (page: Page): void => {
    const data = page.structData!
    const before = page.beforeStruct!
    const present = page.present
    const fieldCount = structLayouts[page.ordinal]!.fieldCount
    const changed = ensureChangedTicks(page)
    const now = tick
    const logged = changedLogFrom[page.ordinal] !== undefined
    const log = logged ? logFor(changedLogs, page.ordinal, false) : undefined
    const pageBase = page.base
    if (fieldCount === 2) {
      if (page.count === PAGE_SIZE) {
        for (let slot = 0; slot < PAGE_SIZE; slot++) {
          const a0 = before[slot]!
          const b0 = data[slot]!
          const a1 = before[PAGE_SIZE + slot]!
          const b1 = data[PAGE_SIZE + slot]!
          if (a0 !== b0 || a1 !== b1) {
            if ((a0 !== b0 && (a0 === a0 || b0 === b0)) || (a1 !== b1 && (a1 === a1 || b1 === b1))) {
              if (changed[slot] !== now) {
                changed[slot] = now
                if (log !== undefined) appendLog(log, pageBase + slot, now)
              }
            }
          }
        }
        return
      }
      for (let word = 0; word < present.length; word++) {
        let bits = present[word]! | 0
        if (bits === 0) continue
        const base = word << 5
        if (bits === -1) {
          for (let slot = base, end = base + 32; slot < end; slot++) {
            const a0 = before[slot]!
            const b0 = data[slot]!
            const a1 = before[PAGE_SIZE + slot]!
            const b1 = data[PAGE_SIZE + slot]!
            if (a0 !== b0 || a1 !== b1) {
              if ((a0 !== b0 && (a0 === a0 || b0 === b0)) || (a1 !== b1 && (a1 === a1 || b1 === b1))) {
                if (changed[slot] !== now) {
                  changed[slot] = now
                  if (log !== undefined) appendLog(log, pageBase + slot, now)
                }
              }
            }
          }
          continue
        }
        while (bits !== 0) {
          const lowest = bits & -bits
          const slot = base + 31 - Math.clz32(lowest)
          bits ^= lowest
          const a0 = before[slot]!
          const b0 = data[slot]!
          const a1 = before[PAGE_SIZE + slot]!
          const b1 = data[PAGE_SIZE + slot]!
          if (a0 !== b0 || a1 !== b1) {
            if ((a0 !== b0 && (a0 === a0 || b0 === b0)) || (a1 !== b1 && (a1 === a1 || b1 === b1))) {
              if (changed[slot] !== now) {
                changed[slot] = now
                if (log !== undefined) appendLog(log, pageBase + slot, now)
              }
            }
          }
        }
      }
      return
    }
    for (let word = 0; word < present.length; word++) {
      let bits = present[word]! | 0
      if (bits === 0) continue
      const base = word << 5
      while (bits !== 0) {
        const lowest = bits & -bits
        const slot = base + 31 - Math.clz32(lowest)
        bits ^= lowest
        if (structSlotDiffers(before, data, slot, fieldCount)) {
          if (changed[slot] !== now) {
            changed[slot] = now
            if (log !== undefined) appendLog(log, pageBase + slot, now)
          }
        }
      }
    }
  }

  /** Fast commit when nothing tracks changes on this ordinal and no checkpoint/phase is open. */
  const commitMixedFast = (page: Page): void => {
    const saved = page.saved
    const before = page.before!
    for (let word = 0; word < saved.length; word++) {
      let bits = saved[word]! | 0
      if (bits === 0) continue
      saved[word] = 0
      const base = word << 5
      if (bits === -1) {
        for (let s = base, end = base + 32; s < end; s++) before[s] = PRESENT
        continue
      }
      while (bits !== 0) {
        const lowest = bits & -bits
        before[base + 31 - Math.clz32(lowest)] = PRESENT
        bits ^= lowest
      }
    }
    page.savedObjects = false
  }

  /** Stamps a saved slot whose number differs; `NaN` equals itself. Dense pages take the all-set word path. */
  const commitNumbers = (page: Page): void => {
    const saved = page.saved
    const beforeNumbers = page.beforeNumbers!
    const numbers = page.numbers
    const changed = ensureChangedTicks(page)
    const now = tick
    const logged = changedLogFrom[page.ordinal] !== undefined
    const log = logged ? logFor(changedLogs, page.ordinal, false) : undefined
    const pageBase = page.base
    for (let word = 0; word < saved.length; word++) {
      let bits = saved[word]! | 0
      if (bits === 0) continue
      saved[word] = 0
      const base = word << 5
      if (bits === -1 && !logged) {
        for (let slot = base, end = base + 32; slot < end; slot++) {
          const a = beforeNumbers[slot]!
          const b = numbers[slot]!
          if (a !== b && (a === a || b === b)) changed[slot] = now
        }
        continue
      }
      while (bits !== 0) {
        const lowest = bits & -bits
        const slot = base + 31 - Math.clz32(lowest)
        const a = beforeNumbers[slot]!
        const b = numbers[slot]!
        if (a !== b && (a === a || b === b)) {
          if (changed[slot] !== now) {
            changed[slot] = now
            if (log !== undefined) appendLog(log, pageBase + slot, now)
          }
        }
        bits ^= lowest
      }
    }
  }

  /** Commits a page on which the transaction saved values that are not numbers, and maybe numbers. */
  const commitMixed = (page: Page): void => {
    const saved = page.saved
    const before = page.before!
    const values = page.values
    const changed = ensureChangedTicks(page)
    const now = tick
    const logged = changedLogFrom[page.ordinal] !== undefined
    const log = logged ? logFor(changedLogs, page.ordinal, false) : undefined
    const pageBase = page.base
    for (let word = 0; word < saved.length; word++) {
      let bits = saved[word]! | 0
      if (bits === 0) continue
      saved[word] = 0
      const base = word << 5
      while (bits !== 0) {
        const lowest = bits & -bits
        const slot = base + 31 - Math.clz32(lowest)
        bits ^= lowest
        const old = before[slot]
        let differ: boolean
        if (typeof old === "symbol" && old === PRESENT) {
          differ = differs(page.beforeNumbers![slot], page.numbers[slot])
        } else {
          const after = values[slot]
          differ = differs(old, typeof after === "symbol" && after === PRESENT ? page.numbers[slot] : after)
          before[slot] = PRESENT
        }
        if (differ) {
          if (changed[slot] !== now) {
            changed[slot] = now
            if (log !== undefined) appendLog(log, pageBase + slot, now)
          }
        }
      }
    }
    page.savedObjects = false
  }

  const rollbackTransaction = (): void => {
    inTransaction = false
    transactionState.active = false
    for (let index = 0; index < savedCount; index++) {
      const page = savedPages[index]!
      if (page.structData !== undefined) {
        page.structData.set(page.beforeStruct!)
        continue
      }
      const values = page.values
      const before = page.before!
      forEachSaved(page, (slot) => {
        if (savedNumber(page, slot)) {
          values[slot] = PRESENT
          page.numbers[slot] = page.beforeNumbers![slot]!
        } else {
          writeSlot(page, slot, before[slot])
          before[slot] = PRESENT
        }
      })
      page.saved.fill(0)
      page.savedObjects = false
    }
    savedCount = 0
  }

  const savePhasePage = (page: Page): void => {
    page.phaseIn = phase
    if (page.structData !== undefined) {
      page.phaseStruct = page.beforeStruct!.slice()
      page.phaseChanged = page.changed === emptyTicks ? emptyTicks : page.changed.slice()
      phasePages.push(page)
      return
    }
    const values = page.values.slice()
    const numbers = page.numbers === emptyNumbers ? undefined : page.numbers.slice()
    const before = page.before!
    forEachSaved(page, (slot) => {
      if (savedNumber(page, slot)) {
        values[slot] = PRESENT
        numbers![slot] = page.beforeNumbers![slot]!
      } else {
        const value = before[slot]
        if (typeof value === "number") {
          values[slot] = PRESENT
          numbers![slot] = value
        } else {
          values[slot] = value
          if (numbers !== undefined) numbers[slot] = NaN
        }
      }
    })
    page.phaseValues = values
    page.phaseNumbers = numbers
    page.phaseChanged = page.changed === emptyTicks ? emptyTicks : page.changed.slice()
    phasePages.push(page)
  }

  const clearPhase = (): void => {
    inPhase = false
    for (const page of phasePages) {
      page.phaseValues = undefined
      page.phaseNumbers = undefined
      page.phaseStruct = undefined
      page.phaseChanged = undefined
    }
    phasePages.length = 0
  }

  const beginPhase = (): void => {
    phase += 1
    inPhase = true
  }

  const rollbackPhase = (): void => {
    for (const page of phasePages) {
      if (page.structData !== undefined && page.phaseStruct !== undefined) {
        page.structData.set(page.phaseStruct)
      } else {
        const values = page.values
        const saved = page.phaseValues!
        for (let slot = 0; slot < PAGE_SIZE; slot++) values[slot] = saved[slot]
        if (page.phaseNumbers !== undefined) page.numbers.set(page.phaseNumbers)
        else page.numbers = emptyNumbers
      }
      if (page.phaseChanged === emptyTicks) page.changed = emptyTicks
      else ensureChangedTicks(page).set(page.phaseChanged!)
    }
    clearPhase()
    changedCaches.fill(undefined)
  }

  const marks: Array<WorldMark> = []
  let newestMark: WorldMark | undefined
  let markCount = 0

  const keptPage = (page: Page, shareAdded: boolean): KeptPage => {
    if (shareAdded && page.added !== emptyTicks) page.addedShared = true
    if (page.structData !== undefined) {
      return {
        values: emptyValues,
        numbers: emptyNumbers,
        structData: page.structData.slice(),
        present: page.present.slice(),
        structLayout: structLayouts[page.ordinal],
        added: shareAdded || page.added === emptyTicks ? page.added : page.added.slice(),
        changed: page.changed === emptyTicks ? emptyTicks : page.changed.slice(),
        count: page.count
      }
    }
    return {
      values: page.values === emptyValues ? emptyValues : page.values.slice(),
      numbers: page.numbers === emptyNumbers ? emptyNumbers : page.numbers.slice(),
      structData: undefined,
      present: undefined,
      structLayout: undefined,
      added: shareAdded || page.added === emptyTicks ? page.added : page.added.slice(),
      changed: page.changed === emptyTicks ? emptyTicks : page.changed.slice(),
      count: page.count
    }
  }

  const keepPage = (page: Page): void => {
    const mark = newestMark
    if (mark === undefined || page.keptIn === mark.id) return
    page.keptIn = mark.id
    let pagesMap = mark.pages
    if (pagesMap === undefined) {
      pagesMap = new Map()
      mark.pages = pagesMap
    }
    pagesMap.set(page, keptPage(page, false))
  }

  const keepCommittedPage = (page: Page): void => {
    const mark = newestMark!
    page.keptIn = mark.id
    if (page.structData !== undefined) {
      if (page.added !== emptyTicks) page.addedShared = true
      const kept: KeptPage = {
        values: emptyValues,
        numbers: emptyNumbers,
        structData: page.beforeStruct!.slice(),
        present: page.present.slice(),
        structLayout: structLayouts[page.ordinal],
        added: page.added,
        changed: page.changed === emptyTicks ? emptyTicks : page.changed.slice(),
        count: page.count
      }
      let pagesMap = mark.pages
      if (pagesMap === undefined) {
        pagesMap = new Map()
        mark.pages = pagesMap
      }
      pagesMap.set(page, kept)
      return
    }
    const kept = keptPage(page, true)
    const values = kept.values
    let numbers = kept.numbers
    const before = page.before!
    const saved = page.saved
    for (let word = 0; word < saved.length; word++) {
      let bits = saved[word]!
      while (bits !== 0) {
        const lowest = bits & -bits
        const slot = (word << 5) + 31 - Math.clz32(lowest)
        bits ^= lowest
        const value = before[slot]
        if (typeof value === "symbol" && value === PRESENT) {
          values[slot] = PRESENT
          numbers[slot] = page.beforeNumbers![slot]!
        } else if (typeof value === "number") {
          if (numbers === emptyNumbers) numbers = new Float64Array(PAGE_SIZE).fill(NaN)
          values[slot] = PRESENT
          numbers[slot] = value
        } else {
          values[slot] = value
          if (numbers !== emptyNumbers) numbers[slot] = NaN
        }
      }
    }
    let pagesMap = mark.pages
    if (pagesMap === undefined) {
      pagesMap = new Map()
      mark.pages = pagesMap
    }
    pagesMap.set(page, numbers === kept.numbers ? kept : { ...kept, numbers })
  }

  const keepRecord = (id: number): void => {
    const mark = newestMark
    if (mark === undefined) return
    let recordsMap = mark.records
    if (recordsMap === undefined) {
      recordsMap = new Map()
      mark.records = recordsMap
    } else if (recordsMap.has(id)) {
      return
    }
    const record = recordAt(id)
    recordsMap.set(
      id,
      record === undefined
        ? absentRecord
        : { record, heldMask: record.heldMask, heldExtra: record.heldExtra === undefined ? undefined : record.heldExtra.slice() }
    )
  }

  const keepTarget = (key: symbol, sourceId: number): void => {
    const mark = newestMark
    if (mark === undefined) return
    let targetsMap = mark.targets
    if (targetsMap === undefined) {
      targetsMap = new Map()
      mark.targets = targetsMap
    }
    let kept = targetsMap.get(key)
    if (kept === undefined) {
      kept = new Map()
      targetsMap.set(key, kept)
    }
    if (!kept.has(sourceId)) kept.set(sourceId, relationTargets.get(key)?.get(sourceId))
  }

  const keepSources = (key: symbol, targetId: number): void => {
    const mark = newestMark
    if (mark === undefined) return
    let sourcesMap = mark.sources
    if (sourcesMap === undefined) {
      sourcesMap = new Map()
      mark.sources = sourcesMap
    }
    let kept = sourcesMap.get(key)
    if (kept === undefined) {
      kept = new Map()
      sourcesMap.set(key, kept)
    }
    if (!kept.has(targetId)) kept.set(targetId, relatedSources.get(key)?.get(targetId)?.slice())
  }

  const keepScope = (id: number, scopeKey: symbol): void => {
    const mark = newestMark
    if (mark === undefined) return
    let entityScopesMap = mark.entityScopes
    if (entityScopesMap === undefined) {
      entityScopesMap = new Map()
      mark.entityScopes = entityScopesMap
    }
    if (!entityScopesMap.has(id)) entityScopesMap.set(id, scopeByEntity.get(id))
    let scopesMap = mark.scopes
    if (scopesMap === undefined) {
      scopesMap = new Map()
      mark.scopes = scopesMap
    }
    if (!scopesMap.has(scopeKey)) {
      const members = scopeMembers.get(scopeKey)
      scopesMap.set(scopeKey, members === undefined ? undefined : new Set(members))
    }
  }

  const takeMark = (): WorldMark => {
    tick += 1
    markCount += 1
    let keptRemoved: Array<KeptLog | undefined> | undefined
    if (anyRemovedLog) {
      keptRemoved = new Array<KeptLog | undefined>(removedLogs.length)
      for (let i = 0; i < removedLogs.length; i++) {
        const log = removedLogs[i]
        keptRemoved[i] = log === undefined ? undefined : keptLog(log)
      }
    }
    const mark: WorldMark = {
      id: markCount,
      tick,
      frameStart,
      nextEntity,
      pages: undefined,
      records: undefined,
      targets: undefined,
      sources: undefined,
      scopes: undefined,
      entityScopes: undefined,
      removedLogs: keptRemoved,
      despawnedLog: keptLog(despawnedLog)
    }
    marks.push(mark)
    newestMark = mark
    return mark
  }

  const holdsMark = (mark: WorldMark): boolean => marks.includes(mark)

  const releaseLogs = (): void => {
    const held = marks.length > 0
    if (anyRemovedLog) {
      for (let ordinal = 0; ordinal < removedLogs.length; ordinal++) {
        const log = removedLogs[ordinal]
        if (log !== undefined) releaseLog(log, marks.map((mark) => mark.removedLogs?.[ordinal]), held)
      }
    }
    releaseLog(despawnedLog, marks.map((mark) => mark.despawnedLog), held)
  }

  const releaseOldestMark = (): void => {
    marks.shift()
    if (marks.length === 0) newestMark = undefined
    releaseLogs()
  }

  const dropMarks = (): void => {
    marks.length = 0
    newestMark = undefined
    releaseLogs()
  }

  const rewindToMark = (mark: WorldMark, collectDiff = true): WorldRewind => {
    const index = marks.indexOf(mark)
    let pages: Map<Page, KeptPage> | undefined
    let kept: Map<number, KeptRecord> | undefined
    let targets: Map<symbol, Map<number, number | undefined>> | undefined
    let sources: Map<symbol, Map<number, ReadonlyArray<number> | undefined>> | undefined
    let scopes: Map<symbol, ReadonlySet<number> | undefined> | undefined
    let entityScopes: Map<number, symbol | undefined> | undefined

    for (let at = marks.length - 1; at >= index; at--) {
      const held = marks[at]!
      if (held.pages !== undefined) {
        pages ??= new Map()
        for (const [page, copy] of held.pages) pages.set(page, copy)
      }
      if (held.records !== undefined) {
        kept ??= new Map()
        for (const [id, record] of held.records) kept.set(id, record)
      }
      if (held.targets !== undefined) {
        targets ??= new Map()
        for (const [key, entries] of held.targets) {
          let into = targets.get(key)
          if (into === undefined) targets.set(key, into = new Map())
          for (const [id, target] of entries) into.set(id, target)
        }
      }
      if (held.sources !== undefined) {
        sources ??= new Map()
        for (const [key, entries] of held.sources) {
          let into = sources.get(key)
          if (into === undefined) sources.set(key, into = new Map())
          for (const [id, list] of entries) into.set(id, list)
        }
      }
      if (held.scopes !== undefined) {
        scopes ??= new Map()
        for (const [key, members] of held.scopes) scopes.set(key, members)
      }
      if (held.entityScopes !== undefined) {
        entityScopes ??= new Map()
        for (const [id, key] of held.entityScopes) entityScopes.set(id, key)
      }
    }

    const written = collectDiff ? new Map<number, Set<number>>() : undefined
    const back = collectDiff ? new Map<number, Set<number>>() : undefined
    const gone = collectDiff ? new Map<number, Map<number, number>>() : undefined
    const despawned = collectDiff ? new Set<number>() : undefined

    if (pages !== undefined) {
      for (const [page, copy] of pages) {
        const ordinal = page.ordinal
        if (collectDiff) {
          const curStruct = page.structData !== undefined
          const copyStruct = copy.structData !== undefined
          const curValues = page.values
          const curPresent = page.present
          const copyValues = copy.values
          const copyPresent = copy.present
          const curChanged = page.changed
          const curAdded = page.added
          const markTick = mark.tick
          const base = page.base
          for (let slot = 0; slot < PAGE_SIZE; slot++) {
            const before = curStruct
              ? (curPresent[slot >>> 5]! & (1 << (slot & 31))) !== 0
              : curValues[slot] !== ABSENT
            const after = copyStruct
              ? (copyPresent![slot >>> 5]! & (1 << (slot & 31))) !== 0
              : copyValues[slot] !== ABSENT
            const id = base + slot
            if (before && (curChanged === emptyTicks ? curAdded[slot]! : curChanged[slot]!) > markTick) {
              addTo(written!, ordinal, id)
            }
            if (before && !after) {
              let ids = gone!.get(ordinal)
              if (ids === undefined) gone!.set(ordinal, ids = new Map())
              ids.set(id, curAdded[slot]!)
            } else if (!before && after) {
              addTo(back!, ordinal, id)
            }
          }
        }
        if (copy.structData !== undefined) {
          const copyLayout = copy.structLayout!
          if (!structDisabled[ordinal] && structLayouts[ordinal] === copyLayout) {
            page.values = emptyValues
            page.numbers = emptyNumbers
            page.structData = copy.structData.slice()
            page.present = copy.present!.slice()
          } else {
            // Store was demoted after the mark was taken: materialize back into boxed values.
            const values = filled(ABSENT)
            const present = copy.present!
            const data = copy.structData
            for (let word = 0; word < present.length; word++) {
              let bits = present[word]! | 0
              if (bits === 0) continue
              const base = word << 5
              while (bits !== 0) {
                const lowest = bits & -bits
                const slot = base + 31 - Math.clz32(lowest)
                bits ^= lowest
                values[slot] = readStructSlot(data, slot, copyLayout)
              }
            }
            page.values = values
            page.numbers = emptyNumbers
            page.structData = undefined
            page.present = emptyPresent
          }
        } else {
          page.values = copy.values
          page.numbers = copy.numbers
          page.structData = undefined
          page.present = emptyPresent
        }
        page.added = copy.added
        page.addedShared = index > 0 && copy.added !== emptyTicks
        page.changed = copy.changed
        page.count = copy.count
        page.keptIn = 0
        const store = stores[ordinal]!.pages
        const at = page.base >>> PAGE_BITS
        if (copy.count > 0) {
          store[at] = page
          if (at < firstLivePage[ordinal]!) firstLivePage[ordinal] = at
          if (at > lastLivePage[ordinal]!) lastLivePage[ordinal] = at
        } else if (store[at] === page) {
          store[at] = undefined
          if (at === firstLivePage[ordinal]) {
            let p = at + 1
            const last = lastLivePage[ordinal]!
            while (p <= last && store[p] === undefined) p += 1
            firstLivePage[ordinal] = p <= last ? p : Infinity
          }
          if (at === lastLivePage[ordinal]) {
            let p = at - 1
            const first = firstLivePage[ordinal]!
            while (p >= first && store[p] === undefined) p -= 1
            lastLivePage[ordinal] = p >= first ? p : -1
          }
        }
      }
      changedCaches.fill(undefined)
    }

    if (kept !== undefined) {
      for (const [id, then] of kept) {
        const current = recordAt(id)
        const record = then.record
        if (record === undefined) {
          if (current === undefined) continue
          forEachHeld(current, (ordinal) => {
            memberCounts[ordinal] = memberCounts[ordinal]! - 1
            bumpMembership(current, ordinal)
          })
          current.alive = false
          deleteRecord(id)
          entitiesVersion += 1
          if (despawned !== undefined) despawned.add(id)
          continue
        }
        const beforeMask = current === undefined ? 0 : record.heldMask
        const beforeExtra = current === undefined ? undefined : record.heldExtra
        if (current === undefined) {
          record.alive = true
          setRecord(id, record)
          entitiesVersion += 1
        }
        // Diff ordinals 0..31 via bitwise XOR.
        let removedBits = beforeMask & ~then.heldMask
        while (removedBits !== 0) {
          const lowest = removedBits & -removedBits
          const ordinal = 31 - Math.clz32(lowest)
          memberCounts[ordinal] = memberCounts[ordinal]! - 1
          bumpMembership(record, ordinal)
          removedBits ^= lowest
        }
        let addedBits = ~beforeMask & then.heldMask
        while (addedBits !== 0) {
          const lowest = addedBits & -addedBits
          const ordinal = 31 - Math.clz32(lowest)
          memberCounts[ordinal] = memberCounts[ordinal]! + 1
          bumpMembership(record, ordinal)
          addedBits ^= lowest
        }
        // Diff overflow ordinals >= 32 if any.
        const maxExtra = Math.max(beforeExtra?.length ?? 0, then.heldExtra?.length ?? 0)
        for (let w = 0; w < maxExtra; w++) {
          const b = beforeExtra?.[w] ?? 0
          const t = then.heldExtra?.[w] ?? 0
          const base = (w + 1) << 5
          let rem = b & ~t
          while (rem !== 0) {
            const lowest = rem & -rem
            const ordinal = base + 31 - Math.clz32(lowest)
            memberCounts[ordinal] = memberCounts[ordinal]! - 1
            bumpMembership(record, ordinal)
            rem ^= lowest
          }
          let add = ~b & t
          while (add !== 0) {
            const lowest = add & -add
            const ordinal = base + 31 - Math.clz32(lowest)
            memberCounts[ordinal] = memberCounts[ordinal]! + 1
            bumpMembership(record, ordinal)
            add ^= lowest
          }
        }
        record.heldMask = then.heldMask
        record.heldExtra = then.heldExtra === undefined ? undefined : then.heldExtra.slice()
      }
    }

    if (targets !== undefined) {
      for (const [key, entries] of targets) {
        let live = relationTargets.get(key)
        for (const [id, target] of entries) {
          const had = live?.has(id) === true
          if (target === undefined) {
            if (had) {
              live!.delete(id)
              activeRelations -= 1
            }
          } else {
            if (live === undefined) relationTargets.set(key, live = new Map())
            if (!had) activeRelations += 1
            live.set(id, target)
          }
        }
        bumpRelation(key)
      }
    }
    if (sources !== undefined) {
      for (const [key, entries] of sources) {
        let live = relatedSources.get(key)
        for (const [id, list] of entries) {
          if (list === undefined) live?.delete(id)
          else {
            if (live === undefined) relatedSources.set(key, live = new Map())
            live.set(id, list as Array<number>)
          }
        }
        bumpRelation(key)
      }
    }
    if (scopes !== undefined) {
      for (const [key, list] of scopes) {
        if (list === undefined) scopeMembers.delete(key)
        else scopeMembers.set(key, list as Set<number>)
      }
    }
    if (entityScopes !== undefined) {
      for (const [id, key] of entityScopes) {
        if (key === undefined) scopeByEntity.delete(id)
        else scopeByEntity.set(id, key)
      }
    }

    nextEntity = mark.nextEntity
    frameStart = mark.frameStart
    const removedAfter: Array<readonly [number, number, number]> = []
    if (anyRemovedLog) {
      for (let ordinal = 0; ordinal < removedLogs.length; ordinal++) {
        const log = removedLogs[ordinal]
        if (log === undefined) continue
        const entries = rewindLog(log, mark.removedLogs?.[ordinal], collectDiff)
        if (collectDiff) {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i]!
            removedAfter.push([ordinal, entry[0], entry[1]])
          }
        }
      }
    }
    const despawnedAfter = rewindLog(despawnedLog, mark.despawnedLog, collectDiff)

    marks.length = index + 1
    mark.pages = undefined
    mark.records = undefined
    mark.targets = undefined
    mark.sources = undefined
    mark.scopes = undefined
    mark.entityScopes = undefined
    newestMark = mark
    if (!collectDiff) {
      return {
        tick: mark.tick,
        written: emptyMap,
        back: emptyMap,
        gone: emptyMap,
        despawned: emptySet,
        removedAfter: emptyArray,
        despawnedAfter: emptyArray
      }
    }
    return { tick: mark.tick, written: written!, back: back!, gone: gone!, despawned: despawned!, removedAfter, despawnedAfter }
  }

  const clearEntityScope = (id: number): void => {
    if (scopeByEntity.size === 0) return
    const scopeKey = scopeByEntity.get(id)
    if (scopeKey === undefined) return
    if (newestMark !== undefined) keepScope(id, scopeKey)
    scopeByEntity.delete(id)
    const members = scopeMembers.get(scopeKey)
    members?.delete(id)
    if (members?.size === 0) {
      scopeMembers.delete(scopeKey)
    }
  }

  const assignEntityScope = (id: number, scopeKey: symbol): void => {
    if (!hasRecord(id)) return
    clearEntityScope(id)
    if (newestMark !== undefined) keepScope(id, scopeKey)
    let members = scopeMembers.get(scopeKey)
    if (!members) {
      members = new Set()
      scopeMembers.set(scopeKey, members)
    }
    members.add(id)
    scopeByEntity.set(id, scopeKey)
  }

  const destroyEntityScope = (scopeKey: symbol): void => {
    const members = scopeMembers.get(scopeKey)
    if (members === undefined) return
    for (const id of [...members]) {
      destroyEntity(id)
    }
  }

  const writeRecord = (record: EntityRecord, ordinal: number, value: unknown): void => {
    let layout = structLayouts[ordinal]
    if (!structDisabled[ordinal]) {
      if (layout === undefined) {
        const detected = detectStructLayout(value)
        if (detected !== undefined) {
          structLayouts[ordinal] = detected
          layout = detected
          layoutVersions[ordinal] = layoutVersions[ordinal]! + 1
        } else {
          structDisabled[ordinal] = true
        }
      } else if (!matchesStructLayout(value, layout)) {
        demoteStruct(ordinal)
        layout = undefined
      }
    }
    const page = ensurePage(ordinal, record.id)
    const slot = record.id & PAGE_MASK
    if (layout !== undefined && page.structData !== undefined) {
      const word = slot >>> 5
      const bit = 1 << (slot & 31)
      const present = page.present
      const wasPresent = (present[word]! & bit) !== 0
      if (!wasPresent) {
        if (newestMark !== undefined) keepRecord(record.id)
        present[word] = present[word]! | bit
        page.count += 1
        holdBit(record, ordinal)
        memberCounts[ordinal] = memberCounts[ordinal]! + 1
        bumpMembership(record, ordinal)
        page.added[slot] = tick
        if (hooks !== undefined && hookDepth === 0) hooks.inserted(record.id, ordinal, value)
      } else if (hooks !== undefined && hookDepth === 0) {
        hooks.overwritten(record.id, ordinal, readStructSlot(page.structData, slot, layout), value)
      }
      writeStructSlot(page.structData, slot, value, layout)
      stampChanged(page, slot)
      return
    }
    if (page.values[slot] === ABSENT) {
      if (newestMark !== undefined) keepRecord(record.id)
      page.count += 1
      holdBit(record, ordinal)
      memberCounts[ordinal] = memberCounts[ordinal]! + 1
      bumpMembership(record, ordinal)
      page.added[slot] = tick
      if (hooks !== undefined && hookDepth === 0) hooks.inserted(record.id, ordinal, value)
    } else if (hooks !== undefined && hookDepth === 0) {
      hooks.overwritten(record.id, ordinal, slotValue(page, slot), value)
    }
    writeSlot(page, slot, value)
    stampChanged(page, slot)
  }

  const writeComponent = (id: number, descriptor: ComponentDescriptor, value: unknown): void => {
    const record = recordAt(id)
    if (record !== undefined) {
      writeRecord(record, ordinalOf(descriptor), value)
    }
  }

  const removeComponent = (id: number, descriptor: ComponentDescriptor): void => {
    const record = recordAt(id)
    if (record === undefined) return
    const ordinal = ordinalOf(descriptor)
    if (!hasOrdinal(record, ordinal)) return
    if (newestMark !== undefined) keepRecord(id)
    clearSlot(record, ordinal)
    dropBit(record, ordinal)
    memberCounts[ordinal] = memberCounts[ordinal]! - 1
    bumpMembership(record, ordinal)
    appendLog(logFor(removedLogs, ordinal, true), id, tick)
    if (hooks !== undefined) hooks.removed(id, ordinal)
  }

  const relatedSourceIds = (relation: Relation.Relation.Any, targetId: number): ReadonlyArray<number> =>
    relatedSources.get(relation.key)?.get(targetId) ?? noSources

  const relatedSourcesMap = (relation: Relation.Relation.Any): ReadonlyMap<number, ReadonlyArray<number>> | undefined =>
    relatedSources.get(relation.key)

  const relationTarget = (relation: Relation.Relation.Any, sourceId: number): number | undefined =>
    relationTargets.get(relation.key)?.get(sourceId)

  const addRelatedSource = (relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
    if (newestMark !== undefined) keepSources(relation.key, targetId)
    let store = relatedSources.get(relation.key)
    if (!store) {
      store = new Map()
      relatedSources.set(relation.key, store)
    }
    const entries = store.get(targetId)
    if (!entries) {
      store.set(targetId, [sourceId])
      return
    }
    entries.push(sourceId)
  }

  const removeRelatedSource = (relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
    if (newestMark !== undefined) keepSources(relation.key, targetId)
    const store = relatedSources.get(relation.key)
    const entries = store?.get(targetId)
    if (!store || !entries) return
    const next = entries.filter((entry) => entry !== sourceId)
    if (next.length === 0) {
      store.delete(targetId)
      return
    }
    store.set(targetId, next)
  }

  const unrelate = (sourceId: number, relation: Relation.Relation.Any): void => {
    const targets = relationTargets.get(relation.key)
    const previousTarget = targets?.get(sourceId)
    if (previousTarget === undefined) return
    if (newestMark !== undefined) keepTarget(relation.key, sourceId)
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
    if (!hasRecord(sourceId)) return Result.failure(RelationErrors.missingEntityError(sourceId))
    if (!hasRecord(targetId)) return Result.failure(RelationErrors.missingTargetEntityError(sourceId, targetId, relation.name))
    if (!relation.allowSelf && sourceId === targetId) {
      return Result.failure(RelationErrors.selfRelationNotAllowedError(sourceId, relation.name))
    }
    if (relation.relationKind === "hierarchy" && wouldCreateHierarchyCycle(relation, sourceId, targetId)) {
      return Result.failure(RelationErrors.hierarchyCycleError(sourceId, targetId, relation.name))
    }

    let targets = relationTargets.get(relation.key)
    if (!targets) {
      targets = new Map()
      relationTargets.set(relation.key, targets)
    }
    const previousTarget = targets.get(sourceId)
    if (previousTarget !== undefined && previousTarget !== targetId) {
      removeRelatedSource(relation, previousTarget, sourceId)
    }
    if (newestMark !== undefined) keepTarget(relation.key, sourceId)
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
    if (!hasRecord(parentId)) return Result.failure(RelationErrors.missingEntityError(parentId))

    const currentChildren = relatedSourceIds(relation, parentId)
    const seenChildren = new Set<number>()

    for (const childId of childIds) {
      if (!hasRecord(childId)) return Result.failure(RelationErrors.missingChildEntityError(parentId, childId, relation.name))
      if (seenChildren.has(childId)) return Result.failure(RelationErrors.duplicateChildError(parentId, childId, relation.name))
      seenChildren.add(childId)
      if (relationTarget(relation, childId) !== parentId) {
        return Result.failure(RelationErrors.childNotRelatedToParentError(parentId, childId, relation.name))
      }
    }

    if (currentChildren.length !== childIds.length) {
      return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
    }
    for (const childId of currentChildren) {
      if (!seenChildren.has(childId)) {
        return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
      }
    }

    if (childIds.length > 0) {
      if (newestMark !== undefined) keepSources(relation.key, parentId)
      relatedSources.get(relation.key)!.set(parentId, [...childIds])
      bumpRelation(relation.key)
    }
    return Result.success(undefined)
  }

  const destroyEntity = (id: number): void => {
    const record = recordAt(id)
    if (record === undefined) return
    if (newestMark !== undefined) keepRecord(id)
    if (hooks !== undefined) {
      hooks.despawned(id)
      hookDepth += 1
    }
    if (activeRelations > 0) {
      for (let i = 0; i < relationDefinitions.length; i++) {
        const relation = relationDefinitions[i]!
        const sources = relatedSourceIds(relation, id)
        if (sources.length > 0) {
          if (newestMark !== undefined) keepSources(relation.key, id)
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
    // Inline bit-scan over heldMask (ordinals 0..31) + heldExtra (>= 32).
    let bits = record.heldMask | 0
    while (bits !== 0) {
      const lowest = bits & -bits
      const ordinal = 31 - Math.clz32(lowest)
      bits ^= lowest
      clearSlot(record, ordinal)
      memberCounts[ordinal] = memberCounts[ordinal]! - 1
      bumpMembership(record, ordinal)
      if (recording) appendLog(logFor(removedLogs, ordinal, true), id, tick)
    }
    const extra = record.heldExtra
    if (extra !== undefined) {
      for (let w = 0; w < extra.length; w++) {
        let ebits = extra[w]! | 0
        const base = (w + 1) << 5
        while (ebits !== 0) {
          const lowest = ebits & -ebits
          const ordinal = base + 31 - Math.clz32(lowest)
          ebits ^= lowest
          clearSlot(record, ordinal)
          memberCounts[ordinal] = memberCounts[ordinal]! - 1
          bumpMembership(record, ordinal)
          if (recording) appendLog(logFor(removedLogs, ordinal, true), id, tick)
        }
      }
    }
    if (scopeByEntity.size > 0) clearEntityScope(id)
    if (recording) appendLog(despawnedLog, id, tick)
    record.alive = false
    deleteRecord(id)
    entitiesVersion += 1
    if (hooks !== undefined) hookDepth -= 1
  }

  const advanceTick = (): number => {
    tick += 1
    return tick
  }

  const advanceFrame = (): number => {
    if (anyMembershipDirty) {
      let stillDirty = false
      for (let ordinal = 0; ordinal < descriptors.length; ordinal++) {
        const boundary = frameVersions[ordinal]!
        const versions = membershipVersions[ordinal]!
        if (versions.length > 0) {
          let count = 0
          while (count < versions.length && versions[count]! <= boundary) count++
          if (count > 0) {
            if (count === versions.length) {
              versions.length = 0
              membershipRecords[ordinal]!.length = 0
            } else {
              versions.splice(0, count)
              membershipRecords[ordinal]!.splice(0, count)
            }
            membershipFrom[ordinal] = boundary
          }
          if (versions.length > 0) stillDirty = true
        }
        frameVersions[ordinal] = componentVersions[ordinal]!
      }
      anyMembershipDirty = stillDirty
    }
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
      trimHeldLog(despawnedLog, frameStart, despawnedReaders, lifecycleCapacity)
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

  /** Visits every live entity holding `ordinal`, in strictly ascending entity-id order. */
  const forEachMember = (ordinal: number, visit: (record: EntityRecord) => void): void => {
    const first = firstLivePage[ordinal]!
    const last = lastLivePage[ordinal]!
    if (first > last) return
    const pages = stores[ordinal]!.pages
    for (let p = first; p <= last; p++) {
      const page = pages[p]
      if (page === undefined || page.count === 0) continue
      const recPage = recordPages[p]
      if (recPage === undefined) continue
      if (page.structData !== undefined) {
        const present = page.present
        for (let word = 0; word < present.length; word++) {
          let bits = present[word]! | 0
          if (bits === 0) continue
          const base = word << 5
          while (bits !== 0) {
            const lowest = bits & -bits
            const record = recPage[base + 31 - Math.clz32(lowest)]
            if (record !== undefined) visit(record)
            bits ^= lowest
          }
        }
        continue
      }
      const values = page.values
      for (let slot = 0; slot < PAGE_SIZE; slot++) {
        if (values[slot] !== ABSENT) {
          const record = recPage[slot]
          if (record !== undefined) visit(record)
        }
      }
    }
  }

  /**
   * Plain export of every live entity: id and component values by
   * descriptor name, in spawn order (already ascending across `recordPages`),
   * leaving out `skip`ped descriptors.
   */
  const exportEntities = (
    skip: (descriptor: ComponentDescriptor) => boolean
  ): Array<{ readonly id: number; readonly components: Record<string, unknown> }> => {
    const out: Array<{ readonly id: number; readonly components: Record<string, unknown> }> = []
    forEachRecord((record) => {
      const components: Record<string, unknown> = {}
      forEachHeld(record, (ordinal) => {
        const descriptor = descriptors[ordinal]!
        if (!skip(descriptor)) components[descriptor.name] = valueAt(record, ordinal)
      })
      out.push({ id: record.id, components })
    })
    return out
  }

  const exportRelations = (): Record<string, Array<readonly [number, ReadonlyArray<number>]>> => {
    const exported: Record<string, Array<readonly [number, ReadonlyArray<number>]>> = {}
    for (const relation of relationDefinitions) {
      const map = relatedSources.get(relation.key)
      exported[relation.name] = map === undefined || map.size === 0
        ? []
        : [...map.entries()]
            .sort(([left], [right]) => left - right)
            .map(([target, sources]) => [target, [...sources]] as const)
    }
    return exported
  }

  const exportScopes = (): Array<readonly [symbol, ReadonlyArray<number>]> =>
    scopeMembers.size === 0
      ? []
      : [...scopeMembers]
          .sort(([left], [right]) => (left.description ?? "") < (right.description ?? "") ? -1 : (left.description ?? "") > (right.description ?? "") ? 1 : 0)
          .map(([key, members]) => [key, [...members].sort((left, right) => left - right)] as const)

  /**
   * Clears every live entity for `restore` in O(pages), dropping every removal
   * and despawn record.
   */
  const replaceAll = (): void => {
    if (hooks !== undefined) {
      // Debug tracing active: fire per-entity despawn hooks cleanly.
      const listener = droppedEdge
      droppedEdge = undefined
      for (let i = 0; i < removedLogs.length; i++) if (removedLogs[i] !== undefined) forgetLog(removedLogs[i]!)
      forgetLog(despawnedLog)
      recording = false
      const ids: Array<number> = []
      forEachRecord((r) => ids.push(r.id))
      for (let i = 0; i < ids.length; i++) destroyEntity(ids[i]!)
      recording = true
      droppedEdge = listener
      replacedAt = tick
      return
    }
    for (let i = 0; i < removedLogs.length; i++) if (removedLogs[i] !== undefined) forgetLog(removedLogs[i]!)
    forgetLog(despawnedLog)
    // Mark every live record dead and drop all record pages.
    for (let p = 0; p < recordPages.length; p++) {
      const page = recordPages[p]
      if (page === undefined) continue
      for (let slot = 0; slot < PAGE_SIZE; slot++) {
        const record = page[slot]
        if (record !== undefined) record.alive = false
      }
      recordPages[p] = undefined
      recordPageCounts[p] = 0
    }
    recordPages.length = 0
    recordPageCounts.length = 0
    firstRecordPage = Infinity
    lastRecordPage = -1
    liveEntityCount = 0
    entitiesVersion += 1
    // Clear every component store and bump versions so queries rebuild.
    for (let ordinal = 0; ordinal < descriptors.length; ordinal++) {
      const pages = stores[ordinal]!.pages
      for (let p = 0; p < pages.length; p++) {
        const page = pages[p]
        if (page !== undefined) releasePage(page, false)
      }
      pages.length = 0
      firstLivePage[ordinal] = Infinity
      lastLivePage[ordinal] = -1
      memberCounts[ordinal] = 0
      const version = componentVersions[ordinal]! + 1
      componentVersions[ordinal] = version
      membershipRecords[ordinal]!.length = 0
      membershipVersions[ordinal]!.length = 0
      membershipFrom[ordinal] = version
      frameVersions[ordinal] = version
      changedCaches[ordinal] = undefined
      if (structLayouts[ordinal] !== undefined || (!freezesValues && structDisabled[ordinal])) {
        structLayouts[ordinal] = undefined
        structDisabled[ordinal] = freezesValues
        layoutVersions[ordinal] = layoutVersions[ordinal]! + 1
      }
    }
    anyMembershipDirty = false
    if (activeRelations > 0) {
      for (const key of relationTargets.keys()) bumpRelation(key)
      relationTargets.clear()
      relatedSources.clear()
      activeRelations = 0
    }
    if (scopeByEntity.size > 0) {
      scopeByEntity.clear()
      scopeMembers.clear()
    }
    replacedAt = tick
  }

  const nextEntityValue = (): number => nextEntity

  const forEachJournaled = (visit: (id: number, ordinal: number, before: unknown, after: unknown) => void): void => {
    for (let index = 0; index < savedCount; index++) {
      const page = savedPages[index]!
      if (page.structData !== undefined) {
        const data = page.structData
        const before = page.beforeStruct!
        const present = page.present
        const layout = structLayouts[page.ordinal]!
        const fieldCount = layout.fieldCount
        for (let word = 0; word < present.length; word++) {
          let bits = present[word]! | 0
          if (bits === 0) continue
          const base = word << 5
          while (bits !== 0) {
            const lowest = bits & -bits
            const slot = base + 31 - Math.clz32(lowest)
            bits ^= lowest
            if (structSlotDiffers(before, data, slot, fieldCount)) {
              visit(page.base + slot, page.ordinal, readStructSlot(before, slot, layout), readStructSlot(data, slot, layout))
            }
          }
        }
        continue
      }
      forEachSaved(page, (slot) => {
        if (savedDiffers(page, slot)) visit(page.base + slot, page.ordinal, savedValue(page, slot), slotValue(page, slot))
      })
    }
  }

  const setNextEntity = (value: number): void => {
    nextEntity = value
  }

  return {
    recordAt,
    hasRecord,
    recordCount: (): number => liveEntityCount,
    forEachRecord,
    relationDefinitions,
    ordinalOf,
    nameAt,
    has: hasOrdinal,
    forEachHeld,
    valueAt,
    pagesOf: (ordinal: number): Array<Page | undefined> => stores[ordinal]!.pages,
    entityIdOf,
    allocateEntity,
    spawnEntity,
    transactionState: transactionState as Readonly<TransactionState>,
    freezesValues,
    beginRun: (): void => {
      inRun = true
    },
    endRun: (): void => {
      inRun = false
      for (let index = 0; index < handedOutCount; index++) {
        const stamp = handedOut[index]!
        stamp.live = false
        const accessors = stamp.accessors
        if (accessors !== undefined) for (let at = 0; at < accessors.length; at++) accessors[at]!.reset()
      }
      handedOutCount = 0
    },
    handOut: (stamp: { live: boolean; accessors?: ReadonlyArray<{ reset(): void }> }): void => {
      if (inRun && !stamp.live) {
        stamp.live = true
        handedOut[handedOutCount++] = stamp
      }
    },
    touchPage,
    touchStructPage,
    demoteStruct,
    structLayoutOf: (ordinal: number): StructLayout | undefined => structLayouts[ordinal],
    layoutVersion: (ordinal: number): number => layoutVersions[ordinal]!,
    writeOutsideTransaction,
    writeComponent,
    removeComponent,
    destroyEntity,
    assignEntityScope,
    destroyEntityScope,
    beginTransaction,
    commitTransaction,
    rollbackTransaction,
    beginPhase,
    commitPhase: clearPhase,
    rollbackPhase,
    takeMark,
    holdsMark,
    rewindToMark,
    releaseOldestMark,
    dropMarks,
    markCount: (): number => marks.length,
    keptLifecycleEntries: (): number =>
      removedLogs.reduce((count, log) => count + (log?.grave?.positions.length ?? 0), despawnedLog.grave?.positions.length ?? 0),
    tryRelate,
    unrelate,
    reorderChildren,
    relationTarget,
    relatedSourceIds,
    relatedSourcesMap,
    advanceTick,
    advanceFrame,
    exportEntities,
    exportRelations,
    exportScopes,
    replaceAll,
    nextEntityValue,
    setNextEntity,
    forEachJournaled,
    setDroppedEdge: (next: (sourceId: number, relation: Relation.Relation.Any, targetId: number) => void): void => {
      droppedEdge = next
    },
    setHooks: (next: WorldHooks | undefined): void => {
      hooks = next
      hookDepth = 0
    },
    retainedAfter: (): number => retainedAfter,
    descriptorAt: (ordinal: number): ComponentDescriptor => descriptors[ordinal]!,
    memberCount: (ordinal: number): number => memberCounts[ordinal]!,
    forEachMember,
    subscribeMembership: (ordinal: number): void => {
      if (!querySubscribed[ordinal]) {
        querySubscribed[ordinal] = true
        frameVersions[ordinal] = componentVersions[ordinal]!
        membershipFrom[ordinal] = componentVersions[ordinal]!
      }
    },
    membershipChangesSince: (ordinal: number, version: number): ReadonlyArray<EntityRecord> | undefined => {
      if (version < membershipFrom[ordinal]!) return undefined
      const versions = membershipVersions[ordinal]!
      if (versions.length === 0) return emptyArray
      let low = 0
      let high = versions.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (versions[middle]! > version) high = middle
        else low = middle + 1
      }
      return low === versions.length ? emptyArray : membershipRecords[ordinal]!.slice(low)
    },
    componentVersion: (ordinal: number): number => componentVersions[ordinal]!,
    relationVersion: (key: symbol): number => relationVersions.get(key) ?? 0,
    entitiesVersion: (): number => entitiesVersion,
    currentTick: (): number => tick,
    addedSince: (record: EntityRecord, ordinal: number, since: number): boolean => {
      const page = pageAt(ordinal, record.id)
      const slot = record.id & PAGE_MASK
      return page !== undefined && slotPresent(page, slot) && page.added[slot]! > since
    },
    changedSince: (record: EntityRecord, ordinal: number, since: number): boolean => {
      const page = pageAt(ordinal, record.id)
      if (page === undefined) return false
      const slot = record.id & PAGE_MASK
      if (!slotPresent(page, slot)) return false
      const ticks = page.changed === emptyTicks ? page.added : page.changed
      return ticks[slot]! > since
    },
    changedCandidatesView: (ordinal: number, since: number): CandidateSlice | undefined => {
      const from = changedLogFrom[ordinal]
      if (from === undefined || since < from || since < retainedAfter) return undefined
      const log = changedLogs[ordinal]
      if (log === undefined || log.base === log.tailPos) return { ids: emptyArray, start: 0, end: 0 }
      const startPos = firstAfterPos(log, since)
      if (startPos >= log.tailPos) return { ids: emptyArray, start: 0, end: 0 }
      return { ids: log.ids, start: log.head + (startPos - log.base), end: log.ids.length }
    },
    /** Range `[fromPos, toPos)` of changes to `ordinal` after `since`, or `undefined` if not covered by the log. */
    changedRange: (ordinal: number, since: number): readonly [fromPos: number, toPos: number] | undefined => {
      const from = changedLogFrom[ordinal]
      if (from === undefined || since < from || since < retainedAfter) return undefined
      const log = changedLogs[ordinal]
      if (log === undefined) return [0, 0]
      return [firstAfterPos(log, since), log.tailPos]
    },
    changedCache: (ordinal: number): ChangedQueryCache | undefined => changedCaches[ordinal],
    setChangedCache: (ordinal: number, cache: ChangedQueryCache): void => {
      changedCaches[ordinal] = cache
    },
    trackChanges: (ordinal: number): void => {
      if (changedLogFrom[ordinal] === undefined) {
        changedLogFrom[ordinal] = tick
        // Materialize lazy `changed` arrays for existing pages so future stamps record cleanly.
        const pages = stores[ordinal]!.pages
        for (let p = 0; p < pages.length; p++) {
          const page = pages[p]
          if (page !== undefined && page.changed === emptyTicks && page.added !== emptyTicks) {
            page.changed = page.added.slice()
          }
        }
      }
    },
    removedSince: (ordinal: number, since: number): ReadonlyArray<number> => entriesSince(removedLogs[ordinal], since),
    despawnedSince: (since: number): ReadonlyArray<number> => entriesSince(despawnedLog, since),
    registerRemovedReader: (ordinal: number, reader: LifecycleCursor): void => {
      let readers = removedReaders[ordinal]
      if (readers === undefined) {
        readers = new Set()
        removedReaders[ordinal] = readers
      }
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
      Math.max(despawnedLog.droppedThrough, replacedAt) > Math.max(since, registeredAt)
  }
}
