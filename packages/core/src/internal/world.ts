/**
 * World storage behind the runtime.
 *
 * Layout:
 *
 * - every component ordinal has a store: its values in pages of
 *   `PAGE_SIZE` entities indexed by physical address (`ABSENT` marks an entity
 *   without it), next to the tick each value was added and (when tracked or
 *   checkpointed) last changed at. A page exists while one of its entities
 *   holds the component: one left empty leaves its store, so ids no entity
 *   holds any more cost nothing
 * - every live entity is one `EntityRecord` stored in paged arrays indexed by
 *   address (`recordPages`), holding a 32-bit `heldMask` for ordinals 0..31 (and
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
import * as Entity from "./modules/Entity.ts"
import { makeEntityId } from "./entity.ts"
import * as Relation from "./modules/Relation.ts"
import * as RelationErrors from "./relations.ts"
import * as Result from "../Result.ts"
import type { Schema } from "../Schema.ts"

/**
 * Marks a component slot that the entity does not currently have.
 */
export const ABSENT: unique symbol = Symbol("ritmo/absent")

/** Entities per page: page and slot use the physical address only. */
export const PAGE_BITS = 8
export const PAGE_SIZE = 1 << PAGE_BITS
export const PAGE_MASK = PAGE_SIZE - 1

/**
 * `PAGE_SIZE` consecutive addresses of one component's store. Once none of
 * its entities holds the component, its arrays become the shared empty ones
 * (every slot `ABSENT`), which nothing writes to, and it leaves the store.
 * Cells look a page up in the store when they enter it and forget it with the
 * end of their run, so none holds a page that left; a checkpoint mark that
 * kept one puts it back when rewound to.
 */
export interface Page {
  readonly ordinal: number
  /** The address of the page's first slot. */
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
   * number to `before`. Until the first object save, an absent `before`
   * represents a page of PRESENT markers.
   */
  savedIn: number
  readonly saved: Uint32Array
  /** Whether the running transaction saved a value that is not a number: commit then checks `before` per slot. */
  savedObjects: boolean
  /** A conservative proof for bulk writes. Once mixed, this page stays on the general path. */
  numericOnly: boolean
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
// All slots in a full numeric snapshot have the same marker. Keep this
// array private to snapshots and materialize a writable copy on rewind.
const numericMarkers = filled(PRESENT)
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

/** Allocate the reference journal only when a write needs an object slot. */
export const beforeValuesOf = (page: Page): Array<unknown> =>
  page.before ??= filled(PRESENT)

/** The page's `beforeNumbers`, created on the first number a transaction saves. */
export const beforeNumbersOf = (page: Page): Float64Array =>
  page.beforeNumbers ??= new Float64Array(PAGE_SIZE)

interface RecordBlock {
  readonly nameAt: (ordinal: number) => string
  readonly live: boolean
}

export interface EntityRecord {
  /** What an entity from a query is typed as for `commands`. */
  readonly kind: "EntityRef"
  readonly id: number
  /**
   * Dense physical address, independent of the logical id after a restore.
   */
  readonly address: number
  /**
   * Bitmask of held component ordinals 0..31.
   */
  heldMask: number
  /**
   * Overflow 32-bit words for ordinals >= 32 (word 0 holds ordinals 32..63, etc.).
   * `undefined` whenever the entity holds no ordinal >= 32.
   */
  heldExtra: Array<number> | undefined
  /** Each live page gets a distinct key. Dead records retain the world's diagnostic names. */
  block: RecordBlock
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
  // Rank arbitrary saved ids once. Fresh reservations extend that ordering.
  // Only populated blocks of ranks need physical addresses. A record keeps
  // its address until it dies, including across every retained rewind.
  let restoredIds: number[] = []
  let restoredAddresses = new Map<number, number>()
  let firstFresh = 1
  const rankOf = (id: number): number =>
    id >= firstFresh ? (id - firstFresh) + restoredIds.length : restoredAddresses.get(id) ?? -1
  const blocks = new Map<number, number>()
  const blockAt: number[] = []
  const identities: RecordBlock[] = []
  const vacant: number[] = []
  const retired = new Map<number, number>()
  const ordered: number[] = []
  let orderDirty = false

  const orderedPages = (): readonly number[] => {
    if (orderDirty) {
      ordered.length = 0
      for (const page of blocks.values()) ordered.push(page)
      ordered.sort((a, b) => blockAt[a]! - blockAt[b]!)
      orderDirty = false
    }
    return ordered
  }

  const allocateAddress = (id: number): number => {
    const rank = rankOf(id)
    const block = rank >>> PAGE_BITS
    let page = blockAt[block] === block ? block : blocks.get(block)
    if (page === undefined) {
      page = vacant.pop() ?? blockAt.length
      blockAt[page] = block
      identities[page] = { nameAt, live: true }
      blocks.set(block, page)
      if (!orderDirty) {
        if (ordered.length === 0 || blockAt[ordered[ordered.length - 1]!]! < block) ordered.push(page)
        else orderDirty = true
      }
    }
    return page * PAGE_SIZE + (rank & PAGE_MASK)
  }

  const logicalId = (address: number): number => {
    const rank = blockAt[address >>> PAGE_BITS]! * PAGE_SIZE + (address & PAGE_MASK)
    return rank < restoredIds.length ? restoredIds[rank]! : firstFresh + (rank - restoredIds.length)
  }

  const vacate = (page: number): void => {
    blocks.delete(blockAt[page]!)
    blockAt[page] = -1
    vacant.push(page)
    orderDirty = true
  }

  // A mark that remembers an occupant can still restore its page. After
  // the last such mark expires, no observer can revive that mapping.
  const reclaim = (): void => {
    if (retired.size === 0) return
    const oldest = marks[0]?.id ?? Infinity
    for (const [page, last] of retired) {
      if (last >= oldest) continue
      retired.delete(page)
      vacate(page)
    }
  }

  const recordPages: Array<Array<EntityRecord | undefined> | undefined> = []
  const recordPageCounts: Array<number> = []
  const freeRecordPages: Array<Array<EntityRecord | undefined>> = []
  let liveEntityCount = 0

  const recordAt = (id: number): EntityRecord | undefined => {
    const address = rankOf(id)
    if (address < 0 || address >= 0x1_0000_0000) return undefined
    const block = address >>> PAGE_BITS
    const page = recordPages[blockAt[block] === block ? block : blocks.get(block) ?? -1]
    if (page === undefined) return undefined
    const record = page[address & PAGE_MASK]
    return record !== undefined && record.id === id ? record : undefined
  }

  const hasRecord = (id: number): boolean => recordAt(id) !== undefined

  const setRecord = (record: EntityRecord): void => {
    const address = record.address
    const pIdx = address >>> PAGE_BITS
    record.block = identities[pIdx]!
    let page = recordPages[pIdx]
    if (page === undefined) {
      retired.delete(pIdx)
      page = freeRecordPages.length > 0 ? freeRecordPages.pop()! : new Array<EntityRecord | undefined>(PAGE_SIZE)
      while (recordPages.length < pIdx) {
        recordPages.push(undefined)
        recordPageCounts.push(0)
      }
      recordPages[pIdx] = page
      recordPageCounts[pIdx] = 0
    }
    const slot = address & PAGE_MASK
    if (page[slot] === undefined) {
      recordPageCounts[pIdx] = recordPageCounts[pIdx]! + 1
      liveEntityCount += 1
    }
    page[slot] = record
  }

  const deleteRecord = (record: EntityRecord): void => {
    const address = record.address
    const pIdx = address >>> PAGE_BITS
    const page = recordPages[pIdx]
    if (page === undefined) return
    const slot = address & PAGE_MASK
    if (page[slot] !== undefined) {
      page[slot] = undefined
      liveEntityCount -= 1
      const nextCount = recordPageCounts[pIdx]! - 1
      recordPageCounts[pIdx] = nextCount
      if (nextCount === 0) {
        recordPages[pIdx] = undefined
        if (newestMark === undefined) vacate(pIdx)
        else retired.set(pIdx, newestMark.id)
        if (freeRecordPages.length < 64) freeRecordPages.push(page)
      }
    }
  }

  const forEachRecord = (visit: (record: EntityRecord) => void): void => {
    if (liveEntityCount === 0) return
    for (const p of orderedPages()) {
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
  // Keep large columns contiguous without moving existing pages. Current
  // and undo pages can swap views, but no slice is issued twice. Never
  // recycle an individual slice into another column and pin the entire
  // backing store. Small columns continue to use single-page allocations.
  const slabs: Array<Float64Array | undefined> = []
  const offsets: Array<number> = []
  const allocateNumbers = (ordinal: number): Float64Array => {
    if (memberCounts[ordinal]! < 16 * PAGE_SIZE) return new Float64Array(PAGE_SIZE)
    let slab = slabs[ordinal]
    let offset = offsets[ordinal] ?? 0
    if (slab === undefined || offset === slab.length) {
      slab = slabs[ordinal] = new Float64Array(32 * PAGE_SIZE)
      offset = 0
    }
    offsets[ordinal] = offset + PAGE_SIZE
    return slab.subarray(offset, offset + PAGE_SIZE)
  }
  const freeTicks: Array<Float64Array> = []
  const componentVersions: Array<number> = []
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
  let timeline = 0
  /** Whether any query tracks membership incrementally on this ordinal. */
  const querySubscribed: Array<boolean> = []
  // Every bump either appends one record or discards the entire prefix.
  // Thus index i has version membershipFrom + i + 1, including after a
  // trim, overflow, first subscription or full restore.
  const membershipRecords: Array<Array<EntityRecord>> = []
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
  // Nested inspectors have separate lifetimes. Only allocate a token if
  // this invocation actually hands out slots.
  type Run = { owner: EntityRecord["block"]["nameAt"] | undefined; slots: Array<{ reset(): void }> }
  const runs: Array<Run | undefined> = []
  let depth = 0
  const invocation = { serial: 0, depth: 0, dataSerial: -1, system: undefined as object | undefined }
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

  // The lookup function doubles as the live ownership token. A tombstone
  // can still name a component for diagnostics, but must never authenticate
  // as this world's live block (or as an expired stamp with no owner).
  const dead = { nameAt: (ordinal: number) => nameAt(ordinal), live: false }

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
    membershipFrom.push(0)
    frameVersions.push(0)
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
        base: index * PAGE_SIZE,
        values: emptyValues,
        numbers: emptyNumbers,
        added: emptyTicks,
        addedShared: false,
        changed: emptyTicks,
        count: 0,
        savedIn: 0,
        saved: new Uint32Array(PAGE_SIZE >>> 5),
        savedObjects: false,
        numericOnly: true,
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
    const page = pageAt(ordinal, record.address)
    if (page === undefined) return ABSENT
    const slot = record.address & PAGE_MASK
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

  // Inspectors can rewind or run a schedule. A surviving record keeps
  // its block even when a component page is replaced or recycled into
  // another column. Forget every borrowed page, keeping the runs live.
  const invalidateBorrowedPages = (): void => {
    for (let i = 0; i < depth; i++) {
      const run = runs[i]
      if (run !== undefined) for (const cell of run.slots) cell.reset()
    }
  }

  const releasePage = (page: Page, recycle = true): void => {
    if (depth !== 0) invalidateBorrowedPages()
    if (recycle) {
      if (page.values !== emptyValues && freeValues.length < 64) freeValues.push(page.values)
      if (page.numbers !== emptyNumbers && freeNumbers.length < 64 && page.numbers.buffer.byteLength === page.numbers.byteLength) {
        freeNumbers.push(page.numbers)
      }
      if (page.added !== emptyTicks && !page.addedShared && freeTicks.length < 64) freeTicks.push(page.added)
      if (page.changed !== emptyTicks && freeTicks.length < 64) freeTicks.push(page.changed)
    }
    page.values = emptyValues
    page.numbers = emptyNumbers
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
        if (p < first) slabs[ord] = undefined
      }
    }
  }

  const clearSlot = (record: EntityRecord, ordinal: number): void => {
    const page = pageAt(ordinal, record.address)!
    if (newestMark !== undefined) keepPage(page)
    const slot = record.address & PAGE_MASK
    page.values[slot] = ABSENT
    if (page.numbers !== emptyNumbers) page.numbers[slot] = NaN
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
    const limit = Math.min(8192, (memberCounts[ordinal]! >>> 2) + 64)
    if (recordsList.length >= limit) {
      if (recordsList.length > 0) {
        recordsList.length = 0
      }
      membershipFrom[ordinal] = version
      return
    }
    recordsList.push(record)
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
      appendLog(logFor(changedLogs, ordinal, false), logicalId(page.base + slot), tick)
    }
  }

  const bumpRelation = (key: symbol): void => {
    relationVersions.set(key, (relationVersions.get(key) ?? 0) + 1)
  }

  const entityIdOf = (id: number): Entity.EntityId<any, any> => makeEntityId(id)

  // A failed reservation poisons only this transaction. A game may catch
  // the signal inside the system, but cannot accidentally commit the prefix.
  let exhausted: object | undefined
  let reservationStart = nextEntity
  const allocateEntity = (): Entity.EntityId<any, any> => {
    if (nextEntity >= Number.MAX_SAFE_INTEGER || rankOf(nextEntity) >= 0x1_0000_0000) {
      throw (exhausted ??= Object.freeze({ _tag: "EntityIdExhausted" }))
    }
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
        address: allocateAddress(entityId),
        block: dead,
        heldMask: 0,
        heldExtra: undefined
      }
      setRecord(record)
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
    const before = slotValue(page, slot)
    writeSlot(page, slot, value)
    if (differs(before, value)) stampChanged(page, slot)
  }

  const touchPage = (page: Page): void => {
    page.savedIn = transaction
    if (page.numbers !== emptyNumbers) page.beforeNumbers ??= allocateNumbers(page.ordinal)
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
    const value = page.values[slot]
    return value === PRESENT ? page.numbers[slot] : value
  }

  const savedNumber = (page: Page, slot: number): boolean => page.before === undefined || page.before[slot] === PRESENT

  const savedValue = (page: Page, slot: number): unknown =>
    savedNumber(page, slot) ? page.beforeNumbers![slot] : page.before![slot]

  const writeSlot = (page: Page, slot: number, value: unknown): void => {
    if (typeof value === "number") {
      const nums = page.numbers === emptyNumbers
        ? (page.numbers = freeNumbers.length > 0 ? freeNumbers.pop()! : allocateNumbers(page.ordinal).fill(NaN))
        : page.numbers
      nums[slot] = value
      page.values[slot] = PRESENT
    } else {
      page.numericOnly = false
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
    reservationStart = nextEntity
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
            if (log !== undefined) appendLog(log, logicalId(pageBase + slot), now)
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
      // No number has occupied any slot, so plain identity is exact.
      if (bits === -1 && !logged && page.numbers === emptyNumbers) {
        for (let slot = base, end = base + 32; slot < end; slot++) {
          if (before[slot] !== values[slot]) changed[slot] = now
          before[slot] = PRESENT
        }
        continue
      }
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
            if (log !== undefined) appendLog(log, logicalId(pageBase + slot), now)
          }
        }
      }
    }
    page.savedObjects = false
  }

  const rollbackTransaction = (): void => {
    // Reservations made by this system have not reached applyDeferred.
    // Its commands are discarded together, including on ordinary failure.
    nextEntity = reservationStart
    exhausted = undefined
    inTransaction = false
    transactionState.active = false
    for (let index = 0; index < savedCount; index++) {
      const page = savedPages[index]!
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
      page.phaseChanged = undefined
    }
    phasePages.length = 0
  }

  // An exit phase can unwind several successful systems. Its command
  // prefix and the corresponding allocator boundary must agree on retry.
  let phaseReservationStart = nextEntity
  const beginPhase = (): void => {
    phaseReservationStart = nextEntity
    phase += 1
    inPhase = true
  }

  const rollbackPhase = (): void => {
    nextEntity = phaseReservationStart
    for (const page of phasePages) {
      const values = page.values
      const saved = page.phaseValues!
      for (let slot = 0; slot < PAGE_SIZE; slot++) values[slot] = saved[slot]
      if (page.phaseNumbers !== undefined) page.numbers.set(page.phaseNumbers)
      else page.numbers = emptyNumbers
      if (page.phaseChanged === emptyTicks) page.changed = emptyTicks
      else ensureChangedTicks(page).set(page.phaseChanged!)
    }
    clearPhase()
    timeline++
  }

  const marks: Array<WorldMark> = []
  let newestMark: WorldMark | undefined
  let markCount = 0

  const keptPage = (page: Page, shareAdded: boolean, values = page.values, numbers = page.numbers): KeptPage => {
    if (shareAdded && page.added !== emptyTicks) page.addedShared = true
    return {
      values: values === emptyValues || values === numericMarkers ? values : values.slice(),
      numbers: numbers === emptyNumbers ? emptyNumbers : numbers.slice(),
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

  const fullySaved = (saved: Uint32Array): boolean => {
    for (let i = 0; i < saved.length; i++) if (saved[i] !== 0xffffffff) return false
    return true
  }

  const keepCommittedPage = (page: Page): void => {
    const mark = newestMark!
    page.keptIn = mark.id
    // A full homogeneous journal already is the checkpoint image. Copy
    // straight from it instead of cloning the new page and undoing every
    // slot. Numeric markers stay PRESENT. Mixed pages need conversion.
    if (page.count === PAGE_SIZE && (page.numericOnly || page.numbers === emptyNumbers) && fullySaved(page.saved)) {
      const snapshot = page.numericOnly
        ? keptPage(page, true, numericMarkers, page.beforeNumbers)
        : keptPage(page, true, page.before)
      const pages = mark.pages ??= new Map()
      pages.set(page, snapshot)
      return
    }
    const kept = keptPage(page, true)
    const values = kept.values
    let numbers = kept.numbers
    const before = page.before
    const saved = page.saved
    for (let word = 0; word < saved.length; word++) {
      let bits = saved[word]!
      while (bits !== 0) {
        const lowest = bits & -bits
        const slot = (word << 5) + 31 - Math.clz32(lowest)
        bits ^= lowest
        const value = before === undefined ? PRESENT : before[slot]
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
    // Each mark pins this log. Evicting the oldest cannot change the
    // newest end, and an empty grave has no dropped entries to prune.
    if (!held || despawnedLog.grave?.positions.length) {
      releaseLog(despawnedLog, marks.map((mark) => mark.despawnedLog), held)
    }
  }

  const releaseOldestMark = (): void => {
    marks.shift()
    if (marks.length === 0) newestMark = undefined
    releaseLogs()
    reclaim()
  }

  const dropMarks = (): void => {
    marks.length = 0
    newestMark = undefined
    releaseLogs()
    reclaim()
  }

  const rewindToMark = (mark: WorldMark, collectDiff = true): WorldRewind => {
    // Rewind runs between transactions. The journal's unused tail can
    // otherwise pin the undo arrays of pages from an abandoned branch.
    savedPages.length = 0
    invalidateBorrowedPages()
    timeline++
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
          const curValues = page.values
          const copyValues = copy.values
          const curChanged = page.changed
          const curAdded = page.added
          const markTick = mark.tick
          const base = page.base
          for (let slot = 0; slot < PAGE_SIZE; slot++) {
            const before = curValues[slot] !== ABSENT
            const after = copyValues[slot] !== ABSENT
            const id = logicalId(base + slot)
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
        page.values = copy.values === numericMarkers ? numericMarkers.slice() : copy.values
        page.numbers = copy.numbers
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
            if (p < first) slabs[ordinal] = undefined
          }
        }
      }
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
          current.block = dead
          deleteRecord(current)
          entitiesVersion += 1
          if (despawned !== undefined) despawned.add(id)
          continue
        }
        const beforeMask = current === undefined ? 0 : record.heldMask
        const beforeExtra = current === undefined ? undefined : record.heldExtra
        if (current === undefined) {
          setRecord(record)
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
    const page = ensurePage(ordinal, record.address)
    const slot = record.address & PAGE_MASK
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
    record.block = dead
    deleteRecord(record)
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
        const records = membershipRecords[ordinal]!
        if (records.length > 0) {
          const count = boundary - membershipFrom[ordinal]!
          if (count > 0) {
            if (count === records.length) records.length = 0
            else records.splice(0, count)
            membershipFrom[ordinal] = boundary
          }
          if (records.length > 0) stillDirty = true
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
    for (const p of orderedPages()) {
      if (p < first || p > last) continue
      const page = pages[p]
      if (page === undefined || page.count === 0) continue
      const values = page.values
      const recPage = recordPages[p]
      if (recPage === undefined) continue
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
   * descriptor name, in ascending logical id order,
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
    timeline++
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
        if (record !== undefined) record.block = dead
      }
      recordPages[p] = undefined
      recordPageCounts[p] = 0
    }
    recordPages.length = 0
    recordPageCounts.length = 0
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
      slabs[ordinal] = undefined
      memberCounts[ordinal] = 0
      const version = componentVersions[ordinal]! + 1
      componentVersions[ordinal] = version
      membershipRecords[ordinal]!.length = 0
      membershipFrom[ordinal] = version
      frameVersions[ordinal] = version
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
      forEachSaved(page, (slot) => {
        if (savedDiffers(page, slot)) visit(logicalId(page.base + slot), page.ordinal, savedValue(page, slot), slotValue(page, slot))
      })
    }
  }

  const setNextEntity = (value: number, ids: ReadonlySet<number>): void => {
    blocks.clear()
    retired.clear()
    blockAt.length = 0
    identities.length = 0
    vacant.length = 0
    ordered.length = 0
    orderDirty = false
    restoredIds = [...ids].sort((a, b) => a - b)
    restoredAddresses = new Map()
    for (let i = 0; i < restoredIds.length; i++) restoredAddresses.set(restoredIds[i]!, i)
    firstFresh = value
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
    isExhaustion: (defect: unknown): boolean => exhausted !== undefined && exhausted === defect,
    reservationFailed: (): boolean => exhausted !== undefined,
    allocateEntity,
    spawnEntity,
    transactionState: transactionState as Readonly<TransactionState>,
    freezesValues,
    invocation,
    beginRun: (system?: object): void => {
      if (depth === 0) {
        invocation.serial++
        invocation.system = system
      }
      invocation.depth = ++depth
    },
    endRun: (): void => {
      const run = runs[--depth]
      invocation.depth = depth
      if (depth === 0) invocation.system = undefined
      if (run !== undefined) {
        run.owner = undefined
        for (let i = 0; i < run.slots.length; i++) run.slots[i]!.reset()
        run.slots.length = 0
        runs[depth] = undefined
      }
    },
    currentRun: (): Run => {
      if (depth === 0) throw new Error("Query data requires a running system or inspector")
      return runs[depth - 1] ??= { owner: nameAt, slots: [] }
    },
    touchPage,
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
    collectMembershipChanges: (ordinal: number, version: number, into: Array<EntityRecord>, limit: number): boolean => {
      const start = version - membershipFrom[ordinal]!
      const records = membershipRecords[ordinal]!
      if (start < 0 || into.length + records.length - start > limit) return false
      for (let i = start; i < records.length; i++) into.push(records[i]!)
      return true
    },
    componentVersion: (ordinal: number): number => componentVersions[ordinal]!,
    relationVersion: (key: symbol): number => relationVersions.get(key) ?? 0,
    entitiesVersion: (): number => entitiesVersion,
    currentTick: (): number => tick,
    addedSince: (record: EntityRecord, ordinal: number, since: number): boolean => {
      const page = pageAt(ordinal, record.address)
      const slot = record.address & PAGE_MASK
      return page !== undefined && page.values[slot] !== ABSENT && page.added[slot]! > since
    },
    changedSince: (record: EntityRecord, ordinal: number, since: number): boolean => {
      const page = pageAt(ordinal, record.address)
      if (page === undefined) return false
      const slot = record.address & PAGE_MASK
      if (page.values[slot] === ABSENT) return false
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
    timeline: (): number => timeline,
    // Compare and refresh one dependency's absolute log interval. A missing
    // prefix means the caller must consult authoritative per-slot ticks.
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
