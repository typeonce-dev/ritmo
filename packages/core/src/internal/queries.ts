/**
 * Archetype batch query engine.
 *
 * Queries match `Archetype`s by component bitmask (cached and refreshed only
 * when `world.archetypeEpoch()` advances).
 *
 * - **Direct batch path** (unfiltered queries without relation filters/slots):
 *   returns cached per-chunk `QueryBatch` views directly over the chunk's
 *   contiguous columns with zero per-frame allocations. Writable column
 *   getters lazily snapshot their chunk column into `chunk.before[c]` right
 *   before the user's inner loop (warming L1/L2 cache).
 * - **Staged batch path** (queries with `added`/`changed`/`anyOf` filters or
 *   relation filters/slots): filters per archetype so `optional(...)` columns
 *   remain homogeneous (`ReadonlyColumn<T> | undefined`). Writable staged
 *   columns are copies, compared with what they last wrote and written back
 *   to chunk storage before anything else reads or writes the same values and
 *   at commit (`StagedWriteColumn`), and are discarded on rollback.
 * - **Deterministic order:** within every archetype, entities are strictly in
 *   ascending entity id order; across archetypes, batches are ordered by
 *   canonical component-name key (`arch.canonicalNameKey`), completely
 *   independent of registration order, spawn history, or JS engine. `rows()`
 *   returns plain objects in strictly ascending global entity id order.
 */
import type { Descriptor } from "../Descriptor.ts"
import * as DescriptorModule from "../Descriptor.ts"
import type * as Entity from "./modules/Entity.ts"
import * as Query from "./modules/Query.ts"
import type * as Relation from "./modules/Relation.ts"
import * as Result from "../Result.ts"
import * as Cells from "./cells.ts"
import { deepFreeze } from "./freeze.ts"
import type { Construction } from "./schema.ts"
import { constructionOf } from "./schema.ts"
import type { Archetype, Chunk, ColumnWatch, StagedWrite, World } from "./world.ts"
import { COMP_SCALAR, COMP_STRUCT, COMP_TAG, REPR_F64, TAG_COLUMN } from "./world.ts"

type AnyQuery = Query.Query.Any<any>

/**
 * What a rewind changed for one reader that did not rewind, per component
 * ordinal.
 */
export interface Reverts {
  readonly added: Map<number, Set<number>>
  readonly changed: Map<number, Set<number>>
  readonly seen: Map<number, Set<number>>
}

type SlotPlan =
  | { readonly slot: string; readonly mode: "read"; readonly ordinal: number; readonly kind: number; readonly fields: ReadonlyArray<string> | undefined }
  | { readonly slot: string; readonly mode: "optional"; readonly ordinal: number; readonly kind: number; readonly fields: ReadonlyArray<string> | undefined }
  | {
      readonly slot: string
      readonly mode: "write"
      readonly ordinal: number
      readonly kind: number
      readonly fields: ReadonlyArray<string> | undefined
      readonly constructor: Construction | undefined
      readonly entityState: Cells.EntityStatePlan | undefined
    }
  | {
      readonly slot: string
      readonly mode: "readRelation" | "readRelated" | "optionalRelation" | "optionalRelated"
      readonly relation: Relation.Relation.Any
    }

interface LifecycleFilterPlan {
  readonly kind: "added" | "changed"
  readonly ordinal: number
}

type FilterPlan = ReadonlyArray<LifecycleFilterPlan>

interface QueryState {
  readonly ordinal: number
  readonly required: ReadonlyArray<number>
  readonly without: ReadonlyArray<number>
  readonly reqMask0: number
  readonly withoutMask0: number
  readonly reqExtra: ReadonlyArray<number> | undefined
  readonly withoutExtra: ReadonlyArray<number> | undefined
  readonly simpleMask: boolean
  readonly hasRelationFilters: boolean
  readonly hasRelationSlots: boolean
  readonly isDirect: boolean
  /** Unfiltered query whose slots are purely relation slots (safe to cache across ticks when structEpoch & relationVersions are unchanged). */
  readonly isPureRelation: boolean
  readonly relationKeys: ReadonlyArray<symbol>
  relBatches: Array<Record<string, unknown>> | undefined
  relSeenStructEpoch: number
  relSeenVersions: Array<number>
  readonly withRelations: ReadonlyArray<Relation.Relation.Any>
  readonly withoutRelations: ReadonlyArray<Relation.Relation.Any>
  readonly withRelated: ReadonlyArray<Relation.Relation.Any>
  readonly withoutRelated: ReadonlyArray<Relation.Relation.Any>
  readonly filters: ReadonlyArray<FilterPlan>
  readonly singleFilter: LifecycleFilterPlan | undefined
  readonly slots: ReadonlyArray<SlotPlan>
  readonly slotByName: ReadonlyMap<string, SlotPlan>
  /** The components whose columns a batch of this query shows: its staged writes are flushed before `each()` hands batches out. */
  readonly slotOrdinals: ReadonlyArray<number>
  /** Whether the query has a write slot: `each()` then keeps the batches it stages for the transaction (see `each`). */
  readonly hasWriteSlots: boolean
  readonly firstSlotName: string
  /** Archetypes matching `(reqMask, withoutMask)`, sorted by `canonicalNameKey`. */
  matchingArchetypes: Array<Archetype>
  seenArchetypeEpoch: number
  /** Cached direct batches for unfiltered, non-relation queries (`depth === 1`). */
  directBatches: Array<Record<string, unknown>>
  seenStructEpoch: number
  /** Cached per-chunk batch object for `depth === 1` zero-alloc steady state. */
  readonly chunkBatchCache: WeakMap<Chunk, Record<string, unknown>>
  /** ONE shared monomorphic batch factory across ALL matching archetypes (1 V8 Hidden Class even with 26+ archetypes!). */
  batchFactory: ((chunk: Chunk, cols: Int32Array, serial: number) => Record<string, unknown>) | undefined
  /** ONE shared monomorphic staged-batch factory per QueryState (zero Object.defineProperty per tick!). */
  stagedFactory: ((arch: Archetype, srcChunks: ReadonlyArray<Chunk>, srcRows: ReadonlyArray<number>, ids: ReadonlyArray<number>, serial: number, reuseRead: boolean) => Record<string, unknown>) | undefined
  /** Active run serial of the last resolved single-entity match (`depth === 1`). */
  resolvedSerial: number
  /** Resolved entity ids in the current run (populated in debug mode only). */
  resolvedIds: Set<number> | undefined
  /** Resolved `(serial, id)` pairs during nested runs (`depth > 1`). */
  nestedResolved: Array<number> | undefined
  /** Precomputed slot -> physical start column index per archetype. */
  readonly archSlotCols: Map<Archetype, Int32Array>
  /** Cached slot readers for `rows()` per archetype. */
  readonly archRowReaders: Map<Archetype, ReadonlyArray<readonly [string, (ch: Chunk, r: number, id: number) => unknown]>>
  /** Active run serial stamped onto cached batches for `depth === 1`. */
  activeSerial: number
  /** Run serial that currently owns the cross-run staged scratch buffers (`depth === 1`). */
  stagedScratchSerial: number
  readonly stagedScratchChunks: Array<Chunk>
  readonly stagedScratchRows: Array<number>
  readonly stagedScratchIds: Array<number>
  readonly stagedScratchReadBufs: Array<Array<unknown> | Float64Array | undefined>
  /** The transaction that was active, or the last one that was, when `each()` staged `stagedRunResult` (`hasWriteSlots` only, see `each`). */
  stagedRunTx: number
  /** The `since` and `reverts` that call was given. */
  stagedRunSince: number
  stagedRunReverts: Reverts | undefined
  /** What that call returned, for the later calls of the transaction to return again. */
  stagedRunResult: ReadonlyArray<Record<string, unknown>>
}

/** A registered write column as its batch keeps it (see `StagedWriteColumn`). */
interface StagedWriteCopy {
  readonly buf: Array<unknown> | Float64Array
  readonly orig: Array<unknown> | Float64Array
}

/** The own fields of a staged batch. Its slot getters are on the prototype `getStagedFactory` builds. */
interface StagedBatchSelf {
  _arch: Archetype
  _srcChunks: ReadonlyArray<Chunk>
  _srcRows: ReadonlyArray<number>
  _ids: ReadonlyArray<number>
  _serial: number
  _reuseRead: boolean
  /** The copies handed out since the last `each()` that returned this batch, by buffer index. */
  _bufs: Array<unknown> | undefined
  /** The write columns handed out since the batch was made, by buffer index: each stays registered with the world. */
  _writes: Array<StagedWriteCopy | undefined> | undefined
  _structs: Array<unknown> | undefined
}

const unique = <T>(values: ReadonlyArray<T>): ReadonlyArray<T> => [...new Set(values)]
const emptyBatches: ReadonlyArray<Record<string, unknown>> = Object.freeze([])

const compareArch = (a: Archetype, b: Archetype): number =>
  a.canonicalNameKey < b.canonicalNameKey ? -1 : a.canonicalNameKey > b.canonicalNameKey ? 1 : 0

export type QueryEngine = ReturnType<typeof makeQueryEngine>

export const makeQueryEngine = (world: World) => {
  const states = new WeakMap<AnyQuery, QueryState>()
  let nextOrdinal = 0
  const inv = world.invocation
  const tx = world.transactionState

  // Reusable O(k) k-way merge buffers for `eachById` (shared across queries on this world; nested calls use local buffers).
  let mergeDepth = 0
  let mergeCap = 0
  let mergeHeapBatch = new Int32Array(0)
  let mergeHeapRow = new Int32Array(0)
  let mergeHeapId = new Float64Array(0)
  let mergeCounts = new Int32Array(0)
  let mergeEnts: Array<ArrayLike<number> | undefined> = []
  let stopped0 = false
  const stop0 = (): void => { stopped0 = true }

  const siftDown = (
    pos: number,
    size: number,
    bi: number,
    row: number,
    id: number,
    heapBatch: Int32Array,
    heapRow: Int32Array,
    heapId: Float64Array
  ): void => {
    const half = size >>> 1
    while (pos < half) {
      let child = (pos << 1) + 1
      let childId = heapId[child]!
      const right = child + 1
      if (right < size) {
        const rightId = heapId[right]!
        if (rightId < childId) {
          child = right
          childId = rightId
        }
      }
      if (id <= childId) break
      heapBatch[pos] = heapBatch[child]!
      heapRow[pos] = heapRow[child]!
      heapId[pos] = childId
      pos = child
    }
    heapBatch[pos] = bi
    heapRow[pos] = row
    heapId[pos] = id
  }

  const registeredOrdinal = (descriptor: Descriptor.Any): number => {
    const ordinal = world.ordinalOf(descriptor as never)
    const registered = world.descriptorAt(ordinal) as Descriptor.Any
    if (registered === descriptor) return ordinal
    const traits = (candidate: Descriptor.Any) => [
      DescriptorModule.isEntityState(candidate as never) ? "an entity state" : undefined,
      DescriptorModule.hasConstructor(candidate) ? "constructed" : undefined,
      DescriptorModule.isImmutable(candidate) ? "immutable" : undefined,
      DescriptorModule.isTransient(candidate) ? "transient" : undefined,
      DescriptorModule.isStruct(candidate) ? "struct" : undefined
    ].filter((trait) => trait !== undefined).join(", ")
    const expected = traits(registered)
    const actual = traits(descriptor)
    if (expected !== actual) {
      throw new Error(`${descriptor.name} is ${expected} in this schema, but this query names a descriptor that is ${actual}: use the descriptor the schema registers`)
    }
    return ordinal
  }

  const trackFilters = (query: AnyQuery): void => {
    const filters = query.filters
    for (let i = 0; i < filters.length; i++) {
      const filter = filters[i]!
      if (filter.kind === "anyOf") {
        for (let j = 0; j < filter.filters.length; j++) {
          world.trackChanges(world.ordinalOf(filter.filters[j]!.descriptor))
        }
      } else {
        world.trackChanges(world.ordinalOf(filter.descriptor))
      }
    }
  }

  const compile = (query: AnyQuery): QueryState => {
    const required: Array<number> = query.with.map((descriptor) => world.ordinalOf(descriptor))
    const withRelations: Array<Relation.Relation.Any> = [...query.withRelations]
    const withRelated: Array<Relation.Relation.Any> = [...query.withRelated]
    const slots: Array<SlotPlan> = []
    const slotByName = new Map<string, SlotPlan>()
    let hasRelationSlots = false

    for (const [slot, access] of Object.entries(query.selection)) {
      let plan: SlotPlan
      switch (access.mode) {
        case "read": {
          const ordinal = registeredOrdinal(access.descriptor)
          required.push(ordinal)
          plan = { slot, mode: "read", ordinal, kind: world.compKindAt(ordinal), fields: world.structFieldsAt(ordinal) }
          break
        }
        case "write": {
          const ordinal = registeredOrdinal(access.descriptor)
          required.push(ordinal)
          plan = {
            slot,
            mode: "write",
            ordinal,
            kind: world.compKindAt(ordinal),
            fields: world.structFieldsAt(ordinal),
            constructor: constructionOf(access.descriptor),
            entityState: DescriptorModule.isEntityState(access.descriptor)
              ? Cells.entityStatePlan(access.descriptor.name, access.descriptor.states)
              : undefined
          }
          break
        }
        case "optional": {
          const ordinal = registeredOrdinal(access.descriptor)
          plan = { slot, mode: "optional", ordinal, kind: world.compKindAt(ordinal), fields: world.structFieldsAt(ordinal) }
          break
        }
        case "readRelation":
          withRelations.push(access.descriptor)
          hasRelationSlots = true
          plan = { slot, mode: "readRelation", relation: access.descriptor }
          break
        case "readRelated":
          withRelated.push(access.descriptor)
          hasRelationSlots = true
          plan = { slot, mode: "readRelated", relation: access.descriptor }
          break
        case "optionalRelation":
        case "optionalRelated":
          hasRelationSlots = true
          plan = { slot, mode: access.mode, relation: access.descriptor }
          break
      }
      slots.push(plan)
      slotByName.set(slot, plan)
    }

    const filters: Array<FilterPlan> = query.filters.map((filter) =>
      (filter.kind === "anyOf" ? filter.filters : [filter]).map((member) => {
        const ordinal = world.ordinalOf(member.descriptor)
        world.trackChanges(ordinal)
        return { kind: member.kind, ordinal }
      })
    )
    for (let i = 0; i < filters.length; i++) {
      const f = filters[i]!
      if (f.length === 1) required.push(f[0]!.ordinal)
    }

    const uniqueRequired = unique(required)
    const uniqueWithout = unique(query.without.map((descriptor) => world.ordinalOf(descriptor)))
    const uniqueWithRelations = unique(withRelations)
    const uniqueWithRelated = unique(withRelated)

    let reqMask0 = 0
    let withoutMask0 = 0
    let reqExtra: Array<number> | undefined
    let withoutExtra: Array<number> | undefined
    for (const ordinal of uniqueRequired) {
      if (ordinal < 32) reqMask0 |= 1 << ordinal
      else {
        const w = (ordinal >>> 5) - 1
        reqExtra ??= []
        while (reqExtra.length <= w) reqExtra.push(0)
        reqExtra[w]! |= 1 << (ordinal & 31)
      }
    }
    for (const ordinal of uniqueWithout) {
      if (ordinal < 32) withoutMask0 |= 1 << ordinal
      else {
        const w = (ordinal >>> 5) - 1
        withoutExtra ??= []
        while (withoutExtra.length <= w) withoutExtra.push(0)
        withoutExtra[w]! |= 1 << (ordinal & 31)
      }
    }

    const hasRelationFilters =
      uniqueWithRelations.length + query.withoutRelations.length + uniqueWithRelated.length + query.withoutRelated.length > 0
    const simpleMask = reqExtra === undefined && withoutExtra === undefined
    const singleFilter = filters.length === 1 && filters[0]!.length === 1 ? filters[0]![0]! : undefined
    const firstSlot = slots[0]
    const firstSlotName = firstSlot !== undefined
      ? ("relation" in firstSlot ? firstSlot.relation.name : world.nameAt(firstSlot.ordinal))
      : "query"

    const isPureRelation =
      filters.length === 0
      && (hasRelationFilters || hasRelationSlots)
      && slots.every((s) => "relation" in s)
    const relKeySet = new Set<symbol>()
    if (isPureRelation) {
      for (const r of uniqueWithRelations) relKeySet.add(r.key)
      for (const r of query.withoutRelations) relKeySet.add(r.key)
      for (const r of uniqueWithRelated) relKeySet.add(r.key)
      for (const r of query.withoutRelated) relKeySet.add(r.key)
      for (const s of slots) if ("relation" in s) relKeySet.add(s.relation.key)
    }
    const relationKeys = [...relKeySet]

    return {
      ordinal: nextOrdinal++,
      required: uniqueRequired,
      without: uniqueWithout,
      reqMask0,
      withoutMask0,
      reqExtra,
      withoutExtra,
      simpleMask,
      hasRelationFilters,
      hasRelationSlots,
      isDirect: filters.length === 0 && !hasRelationFilters && !hasRelationSlots,
      isPureRelation,
      relationKeys,
      relBatches: undefined,
      relSeenStructEpoch: -1,
      relSeenVersions: new Array<number>(relationKeys.length).fill(-1),
      withRelations: uniqueWithRelations,
      withoutRelations: query.withoutRelations,
      withRelated: uniqueWithRelated,
      withoutRelated: query.withoutRelated,
      filters,
      singleFilter,
      slots,
      slotByName,
      slotOrdinals: unique(slots.flatMap((s) => "relation" in s ? [] : [s.ordinal])),
      hasWriteSlots: slots.some((s) => s.mode === "write"),
      firstSlotName,
      matchingArchetypes: [],
      seenArchetypeEpoch: -1,
      directBatches: [],
      seenStructEpoch: -1,
      chunkBatchCache: new WeakMap(),
      batchFactory: undefined,
      stagedFactory: undefined,
      resolvedSerial: 0,
      resolvedIds: undefined,
      nestedResolved: undefined,
      archSlotCols: new Map(),
      archRowReaders: new Map(),
      activeSerial: 0,
      stagedScratchSerial: -1,
      stagedScratchChunks: [],
      stagedScratchRows: [],
      stagedScratchIds: [],
      stagedScratchReadBufs: [],
      stagedRunTx: -1,
      stagedRunSince: -1,
      stagedRunReverts: undefined,
      stagedRunResult: emptyBatches
    }
  }

  const stateOf = (query: AnyQuery): QueryState => {
    let state = states.get(query)
    if (state === undefined) {
      state = compile(query)
      states.set(query, state)
    }
    return state
  }

  const archMatchesMask = (state: QueryState, arch: Archetype): boolean => {
    if ((arch.mask0 & state.reqMask0) !== state.reqMask0 || (arch.mask0 & state.withoutMask0) !== 0) return false
    if (state.simpleMask) return true
    const reqExtra = state.reqExtra
    if (reqExtra !== undefined) {
      const extra = arch.maskExtra
      if (extra === undefined || extra.length < reqExtra.length) return false
      for (let w = 0; w < reqExtra.length; w++) {
        const need = reqExtra[w]!
        if ((extra[w]! & need) !== need) return false
      }
    }
    const withoutExtra = state.withoutExtra
    if (withoutExtra !== undefined) {
      const extra = arch.maskExtra
      if (extra !== undefined) {
        const len = Math.min(withoutExtra.length, extra.length)
        for (let w = 0; w < len; w++) {
          if ((extra[w]! & withoutExtra[w]!) !== 0) return false
        }
      }
    }
    return true
  }

  const refreshArchetypes = (state: QueryState): void => {
    const epoch = world.archetypeEpoch()
    if (state.seenArchetypeEpoch === epoch) return
    const all = world.archetypes
    const matched: Array<Archetype> = []
    for (let i = 0; i < all.length; i++) {
      const arch = all[i]!
      if (archMatchesMask(state, arch)) matched.push(arch)
    }
    if (matched.length > 1) matched.sort(compareArch)
    state.matchingArchetypes = matched
    state.seenArchetypeEpoch = epoch
    state.seenStructEpoch = -1
  }

  const matchesRelations = (state: QueryState, id: number): boolean => {
    for (let i = 0; i < state.withRelations.length; i++) {
      if (world.relationTarget(state.withRelations[i]!, id) === undefined) return false
    }
    for (let i = 0; i < state.withoutRelations.length; i++) {
      if (world.relationTarget(state.withoutRelations[i]!, id) !== undefined) return false
    }
    for (let i = 0; i < state.withRelated.length; i++) {
      if (world.relatedSourceIds(state.withRelated[i]!, id).length === 0) return false
    }
    for (let i = 0; i < state.withoutRelated.length; i++) {
      if (world.relatedSourceIds(state.withoutRelated[i]!, id).length > 0) return false
    }
    return true
  }

  const reverted = (reverts: Reverts, member: LifecycleFilterPlan, chunk: Chunk, id: number, ticked: boolean): boolean => {
    if (member.kind === "added" && reverts.seen.get(member.ordinal)?.has(id) === true) return false
    return ticked || (
      (member.kind === "added" ? reverts.added : reverts.changed).get(member.ordinal)?.has(id) === true
      && chunk.arch.ordToLocal[member.ordinal] !== -1
    )
  }

  const matchesFilters = (state: QueryState, chunk: Chunk, row: number, id: number, since: number, reverts: Reverts | undefined): boolean => {
    const filters = state.filters
    for (let f = 0; f < filters.length; f++) {
      const group = filters[f]!
      let matched = false
      for (let m = 0; m < group.length; m++) {
        const member = group[m]!
        matched = member.kind === "added"
          ? world.addedSinceChunk(chunk, row, member.ordinal, since)
          : world.changedSinceChunk(chunk, row, member.ordinal, since)
        if (reverts !== undefined) matched = reverted(reverts, member, chunk, id, matched)
        if (matched) break
      }
      if (!matched) return false
    }
    return true
  }

  const relatedIds = (relation: Relation.Relation.Any, id: number): ReadonlyArray<Entity.EntityId<any, any>> =>
    world.relatedSourceIds(relation, id).map(world.entityIdOf)

  const relatedOrNone = (relation: Relation.Relation.Any, id: number): ReadonlyArray<Entity.EntityId<any, any>> | undefined => {
    const ids = relatedIds(relation, id)
    return ids.length === 0 ? undefined : ids
  }

  // --- Monomorphic per-QueryState direct batch factory (1 V8 Hidden Class across ALL archetypes!) ---

  interface BatchSelf {
    _chunk: Chunk
    _cols: Int32Array
    _c0: number
    _c1: number
    _serial: number
    _sub: Array<unknown> | undefined
  }

  interface StructSelf {
    _chunk: Chunk
    _startCol: number
    _serial: number
  }

  const getArchSlotCols = (state: QueryState, arch: Archetype): Int32Array => {
    let cols = state.archSlotCols.get(arch)
    if (cols !== undefined) return cols
    const slots = state.slots
    cols = new Int32Array(slots.length)
    for (let s = 0; s < slots.length; s++) {
      const plan = slots[s]!
      cols[s] = "ordinal" in plan ? arch.compStartCol[plan.ordinal]! : -1
    }
    state.archSlotCols.set(arch, cols)
    return cols
  }

  const getBatchFactory = (state: QueryState): ((chunk: Chunk, cols: Int32Array, serial: number) => Record<string, unknown>) => {
    if (state.batchFactory !== undefined) return state.batchFactory

    const buildProto = (direct: boolean) => {
      const proto: Record<string, unknown> = {}
      const subBuilders: Array<(chunk: Chunk, cols: Int32Array, serial: number) => unknown> = []
      const firstName = state.firstSlotName

      if (direct) {
        Object.defineProperty(proto, "count", {
          enumerable: true,
          get(this: BatchSelf) {
            if (!this._chunk.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(firstName)
            return this._chunk.len
          }
        })
        Object.defineProperty(proto, "entities", {
          enumerable: true,
          get(this: BatchSelf) {
            if (!this._chunk.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(firstName)
            return this._chunk.ids
          }
        })
      } else {
        Object.defineProperty(proto, "count", {
          enumerable: true,
          get(this: BatchSelf) {
            const s = this._serial
            if (!this._chunk.live || (inv.serial !== s && !world.isRunActive(s))) Cells.staleRun(firstName)
            return this._chunk.len
          }
        })
        Object.defineProperty(proto, "entities", {
          enumerable: true,
          get(this: BatchSelf) {
            const s = this._serial
            if (!this._chunk.live || (inv.serial !== s && !world.isRunActive(s))) Cells.staleRun(firstName)
            return this._chunk.ids
          }
        })
      }

      const slots = state.slots
      for (let s = 0; s < slots.length; s++) {
        const plan = slots[s]!
        const slotIdx = s
        if (plan.mode === "read" || plan.mode === "optional") {
          const ord = plan.ordinal
          const slotName = plan.slot
          const compName = world.nameAt(ord)
          if (plan.kind === COMP_TAG) {
            if (plan.mode === "read") {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                  return TAG_COLUMN
                }
              })
            } else {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                  return this._cols[slotIdx] === -1 ? undefined : TAG_COLUMN
                }
              })
            }
          } else if (plan.kind === COMP_SCALAR) {
            if (plan.mode === "read") {
              if (direct && slotIdx === 0) {
                Object.defineProperty(proto, slotName, {
                  enumerable: true,
                  get(this: BatchSelf) {
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                    return this._chunk.cols[this._c0]
                  }
                })
              } else if (direct && slotIdx === 1) {
                Object.defineProperty(proto, slotName, {
                  enumerable: true,
                  get(this: BatchSelf) {
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                    return this._chunk.cols[this._c1]
                  }
                })
              } else {
                Object.defineProperty(proto, slotName, {
                  enumerable: true,
                  get(this: BatchSelf) {
                    const ser = direct ? state.activeSerial : this._serial
                    if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                    return this._chunk.cols[this._cols[slotIdx]!]
                  }
                })
              }
            } else {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                  const colIdx = this._cols[slotIdx]!
                  return colIdx < 0 ? undefined : this._chunk.cols[colIdx]
                }
              })
            }
          } else {
            const fields = plan.fields!
            const sProto: Record<string, unknown> = {}
            for (let f = 0; f < fields.length; f++) {
              const fieldOffset = f
              Object.defineProperty(sProto, fields[f]!, {
                enumerable: true,
                get: direct
                  ? function (this: StructSelf) {
                      if (!this._chunk.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                      return this._chunk.cols[this._startCol + fieldOffset]
                    }
                  : function (this: StructSelf) {
                      const ser = this._serial
                      if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                      return this._chunk.cols[this._startCol + fieldOffset]
                    }
              })
            }
            const subIdx = subBuilders.length
            subBuilders.push((chunk, cols, serial) => {
              const startCol = cols[slotIdx]!
              if (startCol < 0) return undefined
              const obj = Object.create(sProto) as StructSelf
              obj._chunk = chunk
              obj._startCol = startCol
              obj._serial = serial
              return obj
            })
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get: direct
                ? function (this: BatchSelf) {
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
                : function (this: BatchSelf) {
                    const ser = this._serial
                    if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
            })
          }
        } else if (plan.mode === "write") {
          const ord = plan.ordinal
          const slotName = plan.slot
          const compName = world.nameAt(ord)
          if (plan.entityState !== undefined && plan.constructor !== undefined) {
            const ctor = plan.constructor
            const esPlan = plan.entityState
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get(this: BatchSelf) {
                const ser = direct ? state.activeSerial : this._serial
                const ch = this._chunk
                if (!ch.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                const colIdx = this._cols[slotIdx]!
                return Cells.bindDirectEntityStateColumn(
                  ch.cols[colIdx] as Array<unknown>,
                  world,
                  ch,
                  colIdx,
                  ser,
                  ctor,
                  esPlan,
                  ch.len
                )
              }
            })
          } else if (plan.kind === COMP_SCALAR) {
            const saveCol = world.isColumnF64(ord) ? world.saveF64Column : world.saveGenericColumn
            if (direct && slotIdx === 0) {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ch = this._chunk
                  if (!ch.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                  const colIdx = this._c0
                  if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(ch, colIdx)
                  return ch.cols[colIdx]
                }
              })
            } else if (direct && slotIdx === 1) {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ch = this._chunk
                  if (!ch.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                  const colIdx = this._c1
                  if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(ch, colIdx)
                  return ch.cols[colIdx]
                }
              })
            } else {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  const ch = this._chunk
                  if (!ch.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                  const colIdx = this._cols[slotIdx]!
                  if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(ch, colIdx)
                  return ch.cols[colIdx]
                }
              })
            }
          } else if (plan.kind === COMP_STRUCT) {
            const fields = plan.fields!
            const sProto: Record<string, unknown> = {}
            for (let f = 0; f < fields.length; f++) {
              const fieldOffset = f
              const saveCol = world.isColumnF64(ord, f) ? world.saveF64Column : world.saveGenericColumn
              Object.defineProperty(sProto, fields[f]!, {
                enumerable: true,
                get: direct
                  ? function (this: StructSelf) {
                      const ch = this._chunk
                      if (!ch.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                      const colIdx = this._startCol + fieldOffset
                      if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(ch, colIdx)
                      return ch.cols[colIdx]
                    }
                  : function (this: StructSelf) {
                      const ser = this._serial
                      const ch = this._chunk
                      if (!ch.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                      const colIdx = this._startCol + fieldOffset
                      if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(ch, colIdx)
                      return ch.cols[colIdx]
                    }
              })
            }
            const subIdx = subBuilders.length
            subBuilders.push((chunk, cols, serial) => {
              const obj = Object.create(sProto) as StructSelf
              obj._chunk = chunk
              obj._startCol = cols[slotIdx]!
              obj._serial = serial
              return obj
            })
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get: direct
                ? function (this: BatchSelf) {
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world.isRunActive(state.activeSerial))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
                : function (this: BatchSelf) {
                    const ser = this._serial
                    if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
            })
          } else {
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get(this: BatchSelf) {
                const ser = direct ? state.activeSerial : this._serial
                if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                return TAG_COLUMN
              }
            })
          }
        }
      }

      return { proto, subBuilders }
    }

    const directSpec = buildProto(true)
    let nestedSpec: ReturnType<typeof buildProto> | undefined

    const factory = (chunk: Chunk, cols: Int32Array, serial: number): Record<string, unknown> => {
      const spec = serial === 0 ? directSpec : (nestedSpec ??= buildProto(false))
      const batch = Object.create(spec.proto) as BatchSelf
      batch._chunk = chunk
      batch._cols = cols
      batch._c0 = cols.length > 0 ? cols[0]! : -1
      batch._c1 = cols.length > 1 ? cols[1]! : -1
      batch._serial = serial
      const subBuilders = spec.subBuilders
      const subCount = subBuilders.length
      if (subCount > 0) {
        const subs = new Array<unknown>(subCount)
        for (let i = 0; i < subCount; i++) subs[i] = subBuilders[i]!(chunk, cols, serial)
        batch._sub = subs
      } else {
        batch._sub = undefined
      }
      return batch as unknown as Record<string, unknown>
    }
    state.batchFactory = factory
    return factory
  }

  const refreshDirectBatches = (state: QueryState): void => {
    refreshArchetypes(state)
    const se = world.structEpoch()
    if (state.seenStructEpoch === se) return
    const batches: Array<Record<string, unknown>> = []
    const archs = state.matchingArchetypes
    if (archs.length > 0) {
      const factory = getBatchFactory(state)
      for (let a = 0; a < archs.length; a++) {
        const arch = archs[a]!
        const chunks = arch.chunks
        if (chunks.length === 0) continue
        const cols = getArchSlotCols(state, arch)
        for (let ci = 0; ci < chunks.length; ci++) {
          const ch = chunks[ci]!
          if (ch.len === 0) continue
          let b = state.chunkBatchCache.get(ch)
          if (b === undefined) {
            b = factory(ch, cols, 0)
            state.chunkBatchCache.set(ch, b)
          }
          batches.push(b)
        }
      }
    }
    state.directBatches = batches
    state.seenStructEpoch = se
  }

  // --- Staged batch path (lifecycle filters / relations) ---

  interface StagedStructSelf {
    _batch: StagedBatchSelf
    _startCol: number
  }

  /**
   * How many rows one staged column writes through the world's single-row log before it saves the chunk column
   * and writes into it, as a direct batch does. The log suits a few rows of a large chunk, but commit compares
   * every entry with every earlier one, so a column with many assigned rows must not fill it.
   */
  const STAGED_SPARSE_ROWS = 16

  /**
   * Whether a staged row was assigned another value than it last held: `differs`, and also `-0` over `0` or `0`
   * over `-0`, which `!==` takes for equal and which are two values to store. `queries.x.write` stores them, so a
   * batch must too, whether or not it is a copy. The zero test runs only for rows that are equal, and asks for the
   * type first: comparing a `null`, a string or an object row with `0` made the flush of a generic column up to
   * half slower.
   */
  const assigned = (before: unknown, after: unknown): boolean =>
    before !== after
      ? (before === before || after === after)
      : (typeof after === "number" && after === 0 && 1 / (before as number) !== 1 / after)

  /**
   * One write column of a staged batch. `buf` is the copy the system assigns into, and `orig` is what each row
   * held when it was last copied from its chunk or written to it, so a row where the two differ was assigned
   * since. The world keeps the column until the transaction ends (see `stagedWrites` there).
   */
  class StagedWriteColumn implements StagedWrite {
    readonly batch: StagedBatchSelf
    readonly buf: Array<unknown> | Float64Array
    readonly orig: Array<unknown> | Float64Array
    readonly colIdx: number
    readonly ordinal: number
    readonly kind: number
    /** Rows written so far through the single-row log (see `STAGED_SPARSE_ROWS`). */
    sparse: number
    /** The row `rowOf` found last: a system mostly looks entities up in the order of the batch's rows. */
    near: number

    constructor(
      batch: StagedBatchSelf,
      buf: Array<unknown> | Float64Array,
      orig: Array<unknown> | Float64Array,
      colIdx: number,
      ordinal: number,
      kind: number
    ) {
      this.batch = batch
      this.buf = buf
      this.orig = orig
      this.colIdx = colIdx
      this.ordinal = ordinal
      this.kind = kind
      this.sparse = 0
      this.near = 0
    }

    writeRow(i: number, after: unknown): void {
      const ch = this.batch._srcChunks[i]!
      const row = this.batch._srcRows[i]!
      if (this.kind === COMP_SCALAR && (this.sparse < STAGED_SPARSE_ROWS || !tx.active)) {
        this.sparse += 1
        world.writeChunkValueInTx(ch, row, this.ordinal, after)
      } else {
        const colIdx = this.colIdx
        if (tx.active && ch.colSavedIn[colIdx] !== tx.id) world.saveGenericColumn(ch, colIdx)
        // A debug runtime freezes a value as it enters the world, as `writeChunkValueInTx` does for the rows above.
        if (world.freezesValues) deepFreeze(after)
        ;(ch.cols[colIdx] as Array<unknown>)[row] = after
      }
      this.orig[i] = after
    }

    flush(): void {
      const count = this.batch._ids.length
      if (this.buf instanceof Float64Array) {
        // What `assigned` answers, for numbers, where `Object.is` is the faster zero test: a held column is
        // compared again at every flush.
        const buf = this.buf
        const orig = this.orig as Float64Array
        for (let i = 0; i < count; i++) {
          const after = buf[i]!
          const before = orig[i]!
          if (before !== after ? (before === before || after === after) : (after === 0 && !Object.is(before, after))) {
            this.writeRow(i, after)
          }
        }
        return
      }
      const buf = this.buf
      const orig = this.orig
      for (let i = 0; i < count; i++) {
        const after = buf[i]
        if (assigned(orig[i], after)) this.writeRow(i, after)
      }
    }

    flushColumn(arch: Archetype, colIdx: number): void {
      if (this.colIdx === colIdx && this.batch._arch === arch) this.flush()
    }

    /** The row of entity `id` in the batch, or -1. */
    rowOf(id: number): number {
      // The ids of a batch strictly ascend, with no entity twice (see `collectFilteredByArch`).
      const ids = this.batch._ids
      const near = this.near
      if (ids[near] === id) return near
      let hi = ids.length - 1
      if (near < hi && ids[near + 1] === id) return this.near = near + 1
      let lo = 0
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const at = ids[mid]!
        if (at < id) lo = mid + 1
        else if (at > id) hi = mid - 1
        else return this.near = mid
      }
      return -1
    }

    flushRow(id: number): void {
      const i = this.rowOf(id)
      if (i < 0) return
      const after = this.buf[i]
      if (assigned(this.orig[i], after)) this.writeRow(i, after)
    }

    refreshRow(id: number): void {
      const i = this.rowOf(id)
      if (i < 0) return
      const value = this.batch._srcChunks[i]!.cols[this.colIdx]![this.batch._srcRows[i]!]
      ;(this.buf as Array<unknown>)[i] = value
      ;(this.orig as Array<unknown>)[i] = value
    }

    reportPastCount(watch: ColumnWatch): void {
      const buf = this.buf
      // An array copy is made with the batch's rows and no flush touches a row past them, so one that is longer
      // was assigned there by the system. The copy lives for this transaction only, and is asked once. A
      // `Float64Array` copy is exactly as long as the batch and drops an index past its end: it is never longer.
      const rows = this.batch._ids.length
      const end = buf.length
      if (end <= rows) return
      let written = 0
      let first = -1
      for (let i = rows; i < end; i++) {
        if (i in buf) {
          if (written === 0) first = i
          written += 1
        }
      }
      if (written > 0) watch.pastCount(this.ordinal, this.batch._arch.colFieldIdx[this.colIdx]!, first, rows, written)
    }
  }

  const getStagedFactory = (
    state: QueryState
  ): ((arch: Archetype, srcChunks: ReadonlyArray<Chunk>, srcRows: ReadonlyArray<number>, ids: ReadonlyArray<number>, serial: number, reuseRead: boolean) => Record<string, unknown>) => {
    if (state.stagedFactory !== undefined) return state.stagedFactory

    const proto: Record<string, unknown> = {}
    const firstName = state.firstSlotName
    let bufCount = 0
    let structCount = 0

    Object.defineProperty(proto, "count", {
      enumerable: true,
      get(this: StagedBatchSelf) {
        const ser = this._serial === 0 ? state.activeSerial : this._serial
        if (inv.serial !== ser && !world.isRunActive(ser)) Cells.staleRun(firstName)
        return this._ids.length
      }
    })
    Object.defineProperty(proto, "entities", {
      enumerable: true,
      get(this: StagedBatchSelf) {
        const ser = this._serial === 0 ? state.activeSerial : this._serial
        if (inv.serial !== ser && !world.isRunActive(ser)) Cells.staleRun(firstName)
        return this._ids
      }
    })

    const readPhysicalCol = (self: StagedBatchSelf, bufIdx: number, colIdx: number, ord: number): Array<unknown> | Float64Array => {
      let bufs = self._bufs
      if (bufs === undefined) self._bufs = bufs = new Array<unknown>(bufCount)
      let buf = bufs[bufIdx] as Array<unknown> | Float64Array | undefined
      if (buf === undefined) {
        // The copy is made now, not when `each()` ran: it must show what the system staged for these cells since.
        // Only a staged column of this physical column of this archetype can hold them (`flushStagedColumn`).
        if (world.hasStagedWrites()) world.flushStagedColumn(ord, self._arch, colIdx)
        const srcChunks = self._srcChunks
        const srcRows = self._srcRows
        const count = self._ids.length
        if (self._arch.colRepr[colIdx] === REPR_F64) {
          let backing = self._reuseRead ? state.stagedScratchReadBufs[bufIdx] : undefined
          if (!(backing instanceof Float64Array) || backing.length < count) {
            backing = new Float64Array(self._reuseRead ? Math.max(count, 64) : count)
            if (self._reuseRead) state.stagedScratchReadBufs[bufIdx] = backing
          }
          const f = backing.length === count ? backing : backing.subarray(0, count)
          for (let i = 0; i < count; i++) f[i] = srcChunks[i]!.cols[colIdx]![srcRows[i]!] as number
          buf = f
        } else {
          let a: Array<unknown>
          if (self._reuseRead) {
            const cached = state.stagedScratchReadBufs[bufIdx]
            if (Array.isArray(cached)) {
              a = cached
              a.length = count
            } else {
              a = new Array<unknown>(count)
              state.stagedScratchReadBufs[bufIdx] = a
            }
          } else {
            a = new Array<unknown>(count)
          }
          for (let i = 0; i < count; i++) a[i] = srcChunks[i]!.cols[colIdx]![srcRows[i]!]
          buf = a
        }
        bufs[bufIdx] = buf
      }
      return buf
    }

    const writePhysicalCol = (
      self: StagedBatchSelf,
      bufIdx: number,
      colIdx: number,
      ord: number,
      kind: number
    ): Array<unknown> | Float64Array => {
      let bufs = self._bufs
      if (bufs === undefined) self._bufs = bufs = new Array<unknown>(bufCount)
      let buf = bufs[bufIdx] as Array<unknown> | Float64Array | undefined
      if (buf === undefined) {
        let writes = self._writes
        if (writes === undefined) self._writes = writes = new Array<StagedWriteCopy | undefined>(bufCount)
        // As for a read column: a staged column of these cells may hold rows not written yet. That includes this
        // slot's own column when `each()` returned the batch again since it was handed out (`forgetCopies`): the
        // system may have kept it and assigned into it, and the copy below would overwrite those rows.
        if (world.hasStagedWrites()) world.flushStagedColumn(ord, self._arch, colIdx)
        const srcChunks = self._srcChunks
        const srcRows = self._srcRows
        const count = self._ids.length
        // The column the slot registered earlier is filled again, not replaced: the world then compares one
        // column for the slot however many times the system calls `each()`, and a column the system kept is this
        // one. Its rows take the cells' values as written, so a later flush writes none of them back.
        const earlier = writes[bufIdx]
        let orig: Array<unknown> | Float64Array
        if (self._arch.colRepr[colIdx] === REPR_F64) {
          const fa = earlier === undefined ? new Float64Array(count) : earlier.buf as Float64Array
          const oa = earlier === undefined ? new Float64Array(count) : earlier.orig as Float64Array
          for (let i = 0; i < count; i++) {
            const v = srcChunks[i]!.cols[colIdx]![srcRows[i]!] as number
            fa[i] = v
            oa[i] = v
          }
          buf = fa
          orig = oa
        } else {
          const a = earlier === undefined ? new Array<unknown>(count) : earlier.buf as Array<unknown>
          const oa = earlier === undefined ? new Array<unknown>(count) : earlier.orig as Array<unknown>
          for (let i = 0; i < count; i++) {
            const v = srcChunks[i]!.cols[colIdx]![srcRows[i]!]
            a[i] = v
            oa[i] = v
          }
          buf = a
          orig = oa
        }
        bufs[bufIdx] = buf
        if (earlier === undefined) {
          // Registered once, for the rest of the transaction: the system may keep `buf` and assign into it at any
          // point of its run, and no later access goes through this getter to say so.
          const column = new StagedWriteColumn(self, buf, orig, colIdx, ord, kind)
          writes[bufIdx] = column
          world.registerStagedWrite(column)
        }
      }
      return buf
    }

    const slots = state.slots
    for (let s = 0; s < slots.length; s++) {
      const plan = slots[s]!
      const slotName = plan.slot
      if (plan.mode === "read" || plan.mode === "optional") {
        const ord = plan.ordinal
        const compName = world.nameAt(ord)
        if (plan.kind === COMP_TAG) {
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world.isRunActive(this._serial)) Cells.staleRun(compName)
              return this._arch.compStartCol[ord] === -1 ? undefined : TAG_COLUMN
            }
          })
        } else if (plan.kind === COMP_SCALAR) {
          const bufIdx = bufCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world.isRunActive(this._serial)) Cells.staleRun(compName)
              const startCol = this._arch.compStartCol[ord]!
              if (startCol < 0) return undefined
              return readPhysicalCol(this, bufIdx, startCol, ord)
            }
          })
        } else {
          const fields = plan.fields!
          const sProto: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const fieldOffset = f
            const bufIdx = bufCount++
            Object.defineProperty(sProto, fields[f]!, {
              enumerable: true,
              get(this: StagedStructSelf) {
                const b = this._batch
                if (inv.serial !== b._serial && !world.isRunActive(b._serial)) Cells.staleRun(compName)
                return readPhysicalCol(b, bufIdx, this._startCol + fieldOffset, ord)
              }
            })
          }
          const structIdx = structCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world.isRunActive(this._serial)) Cells.staleRun(compName)
              const startCol = this._arch.compStartCol[ord]!
              if (startCol < 0) return undefined
              let structs = this._structs
              if (structs === undefined) this._structs = structs = new Array<unknown>(structCount)
              let obj = structs[structIdx] as StagedStructSelf | undefined
              if (obj === undefined) {
                obj = Object.create(sProto) as StagedStructSelf
                obj._batch = this
                obj._startCol = startCol
                structs[structIdx] = obj
              }
              return obj
            }
          })
        }
      } else if (plan.mode === "write") {
        const ord = plan.ordinal
        const compName = world.nameAt(ord)
        if (plan.entityState !== undefined && plan.constructor !== undefined) {
          const bufIdx = bufCount++
          const ctor = plan.constructor
          const esPlan = plan.entityState
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world.isRunActive(this._serial)) Cells.staleRun(compName)
              const startCol = this._arch.compStartCol[ord]!
              const buf = writePhysicalCol(this, bufIdx, startCol, ord, COMP_SCALAR) as Array<unknown>
              return Cells.bindStagedEntityStateColumn(buf, world, this._serial, ctor, esPlan, this._ids.length)
            }
          })
        } else if (plan.kind === COMP_SCALAR) {
          const bufIdx = bufCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world.isRunActive(this._serial)) Cells.staleRun(compName)
              return writePhysicalCol(this, bufIdx, this._arch.compStartCol[ord]!, ord, COMP_SCALAR)
            }
          })
        } else if (plan.kind === COMP_STRUCT) {
          const fields = plan.fields!
          const sProto: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const fieldOffset = f
            const bufIdx = bufCount++
            Object.defineProperty(sProto, fields[f]!, {
              enumerable: true,
              get(this: StagedStructSelf) {
                const b = this._batch
                if (inv.serial !== b._serial && !world.isRunActive(b._serial)) Cells.staleRun(compName)
                return writePhysicalCol(b, bufIdx, this._startCol + fieldOffset, ord, COMP_STRUCT)
              }
            })
          }
          const structIdx = structCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world.isRunActive(this._serial)) Cells.staleRun(compName)
              let structs = this._structs
              if (structs === undefined) this._structs = structs = new Array<unknown>(structCount)
              let obj = structs[structIdx] as StagedStructSelf | undefined
              if (obj === undefined) {
                obj = Object.create(sProto) as StagedStructSelf
                obj._batch = this
                obj._startCol = this._arch.compStartCol[ord]!
                structs[structIdx] = obj
              }
              return obj
            }
          })
        } else {
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world.isRunActive(this._serial)) Cells.staleRun(compName)
              return TAG_COLUMN
            }
          })
        }
      } else {
        const rel = plan.relation
        const relName = plan.mode === "readRelated" || plan.mode === "optionalRelated" ? rel.relatedName : rel.name
        const isTarget = plan.mode === "readRelation" || plan.mode === "optionalRelation"
        const bufIdx = bufCount++
        Object.defineProperty(proto, slotName, {
          enumerable: true,
          get(this: StagedBatchSelf) {
            const ser = this._serial === 0 ? state.activeSerial : this._serial
            if (inv.serial !== ser && !world.isRunActive(ser)) Cells.staleRun(relName)
            let bufs = this._bufs
            if (bufs === undefined) this._bufs = bufs = new Array<unknown>(bufCount)
            let relBuf = bufs[bufIdx] as Array<unknown> | undefined
            if (relBuf === undefined) {
              const ids = this._ids
              const count = ids.length
              relBuf = new Array<unknown>(count)
              if (isTarget) {
                for (let i = 0; i < count; i++) {
                  const t = world.relationTarget(rel, ids[i]!)
                  relBuf[i] = t === undefined ? undefined : world.entityIdOf(t)
                }
              } else {
                for (let i = 0; i < count; i++) {
                  relBuf[i] = relatedOrNone(rel, ids[i]!)
                }
              }
              bufs[bufIdx] = relBuf
            }
            return relBuf
          }
        })
      }
    }

    const factory = (
      arch: Archetype,
      srcChunks: ReadonlyArray<Chunk>,
      srcRows: ReadonlyArray<number>,
      ids: ReadonlyArray<number>,
      serial: number,
      reuseRead: boolean
    ): Record<string, unknown> => {
      const batch = Object.create(proto) as StagedBatchSelf
      batch._arch = arch
      batch._srcChunks = srcChunks
      batch._srcRows = srcRows
      batch._ids = ids
      batch._serial = serial
      batch._reuseRead = reuseRead
      batch._bufs = undefined
      batch._writes = undefined
      batch._structs = undefined
      return batch as unknown as Record<string, unknown>
    }
    state.stagedFactory = factory
    return factory
  }

  /**
   * Collects matching rows from a single candidate view with zero `Set`/`Map` allocation when IDs are ascending and 1 archetype matches.
   *
   * A candidate log holds an entity once per system run that changed it, in the order the runs wrote, so an id can
   * repeat and ids need not ascend. Each id is taken once: while the ids ascend none can repeat, and from the first
   * id that does not, `seen` holds every id visited so far, the ascending ones after it included. `countFiltered`
   * walks a log the same way, so `count()` agrees with the rows of `each()`.
   */
  const collectSingleViewCandidates = (
    state: QueryState,
    archs: ReadonlyArray<Archetype>,
    view: { readonly ids: ReadonlyArray<number>; readonly start: number; readonly end: number },
    isAdded: boolean,
    ord: number,
    since: number,
    checkAllFilters: boolean,
    useScratch: boolean
  ): Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> => {
    const vIds = view.ids
    const start = view.start
    const end = view.end
    let prevId = -1
    let seen: Set<number> | undefined
    if (archs.length === 1) {
      const onlyArch = archs[0]!
      const gChunks: Array<Chunk> = useScratch ? state.stagedScratchChunks : []
      const gRows: Array<number> = useScratch ? state.stagedScratchRows : []
      const gIds: Array<number> = useScratch ? state.stagedScratchIds : []
      if (useScratch) {
        gChunks.length = 0
        gRows.length = 0
        gIds.length = 0
      }
      let sorted = true
      let lastAdded = -1
      for (let i = start; i < end; i++) {
        const id = vIds[i]!
        if (id > prevId) {
          prevId = id
          if (seen !== undefined) seen.add(id)
        } else {
          if (seen === undefined) {
            seen = new Set<number>()
            for (let j = start; j < i; j++) seen.add(vIds[j]!)
          }
          if (seen.has(id)) continue
          seen.add(id)
        }
        const ch = world.chunkOf(id)
        if (ch === undefined || ch.arch !== onlyArch) continue
        const row = world.rowOf(id)
        const pass = checkAllFilters
          ? matchesFilters(state, ch, row, id, since, undefined)
          : (isAdded ? world.addedSinceChunk(ch, row, ord, since) : world.changedSinceChunk(ch, row, ord, since))
        if (!pass) continue
        if (id < lastAdded) sorted = false
        lastAdded = id
        gChunks.push(ch)
        gRows.push(row)
        gIds.push(id)
      }
      if (gIds.length === 0) return []
      if (!sorted) {
        const order = gIds.map((_, idx) => idx).sort((x, y) => gIds[x]! - gIds[y]!)
        const sc: Array<Chunk> = new Array(order.length)
        const sr: Array<number> = new Array(order.length)
        const si: Array<number> = new Array(order.length)
        for (let i = 0; i < order.length; i++) {
          const k = order[i]!
          sc[i] = gChunks[k]!
          sr[i] = gRows[k]!
          si[i] = gIds[k]!
        }
        return [{ arch: onlyArch, chunks: sc, rows: sr, ids: si }]
      }
      return [{ arch: onlyArch, chunks: gChunks, rows: gRows, ids: gIds }]
    }

    const byArch = new Map<Archetype, { chunks: Array<Chunk>; rows: Array<number>; ids: Array<number> }>()
    for (let i = start; i < end; i++) {
      const id = vIds[i]!
      if (id > prevId) {
        prevId = id
        if (seen !== undefined) seen.add(id)
      } else {
        if (seen === undefined) {
          seen = new Set<number>()
          for (let j = start; j < i; j++) seen.add(vIds[j]!)
        }
        if (seen.has(id)) continue
        seen.add(id)
      }
      const ch = world.chunkOf(id)
      if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
      const row = world.rowOf(id)
      const pass = checkAllFilters
        ? matchesFilters(state, ch, row, id, since, undefined)
        : (isAdded ? world.addedSinceChunk(ch, row, ord, since) : world.changedSinceChunk(ch, row, ord, since))
      if (!pass) continue
      let bucket = byArch.get(ch.arch)
      if (bucket === undefined) {
        bucket = { chunks: [], rows: [], ids: [] }
        byArch.set(ch.arch, bucket)
      }
      bucket.chunks.push(ch)
      bucket.rows.push(row)
      bucket.ids.push(id)
    }
    if (byArch.size === 0) return []
    return finalizeArchBuckets(archs, byArch)
  }

  /**
   * Collects matching rows grouped by archetype (preserving canonical archetype order and ascending id order).
   *
   * Every matching entity is in exactly one group, once, and the ids of a group strictly ascend, whichever path
   * below finds them (a chunk scan visits each row once; the candidate-log paths drop repeats and sort). A staged
   * batch is built from one group, and `StagedWriteColumn.flushRow` finds an entity's row by binary search over
   * these ids: a repeated id would leave a second copy of the row that is written later, over newer values.
   */
  const collectFilteredByArch = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined,
    useScratch = false
  ): Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> => {
    refreshArchetypes(state)
    const archs = state.matchingArchetypes
    if (archs.length === 0) return []

    // Fast candidate-log path for single lifecycle filter OR single `anyOf(...)` group without reverts or relation filters.
    if (state.filters.length === 1 && reverts === undefined && !state.hasRelationFilters) {
      const group = state.filters[0]!
      if (group.length === 1) {
        const member = group[0]!
        const view = world.changedCandidatesView(member.ordinal, since)
        if (view !== undefined) {
          const candCount = view.end - view.start
          if (candCount === 0) return []
          let total = 0
          for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
          if (candCount * 4 < total) {
            return collectSingleViewCandidates(state, archs, view, member.kind === "added", member.ordinal, since, false, useScratch)
          }
        }
      } else {
        // Multi-member `anyOf(...)`: check all member candidate logs.
        let allValid = true
        let candTotal = 0
        let nonEmptyCount = 0
        let singleNonEmptyIdx = -1
        const views: Array<{ readonly ids: ReadonlyArray<number>; readonly start: number; readonly end: number }> = new Array(group.length)
        for (let m = 0; m < group.length; m++) {
          const v = world.changedCandidatesView(group[m]!.ordinal, since)
          if (v === undefined) {
            allValid = false
            break
          }
          views[m] = v
          const cnt = v.end - v.start
          if (cnt > 0) {
            candTotal += cnt
            nonEmptyCount += 1
            singleNonEmptyIdx = m
          }
        }
        if (allValid) {
          if (candTotal === 0) return []
          let total = 0
          for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
          if (candTotal * 4 < total) {
            if (nonEmptyCount === 1) {
              const member = group[singleNonEmptyIdx]!
              return collectSingleViewCandidates(state, archs, views[singleNonEmptyIdx]!, member.kind === "added", member.ordinal, since, true, useScratch)
            }
            const byArch = new Map<Archetype, { chunks: Array<Chunk>; rows: Array<number>; ids: Array<number> }>()
            const seen = new Set<number>()
            for (let m = 0; m < views.length; m++) {
              const v = views[m]!
              for (let i = v.start; i < v.end; i++) {
                const id = v.ids[i]!
                if (seen.has(id)) continue
                seen.add(id)
                const ch = world.chunkOf(id)
                if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
                const row = world.rowOf(id)
                if (!matchesFilters(state, ch, row, id, since, undefined)) continue
                let bucket = byArch.get(ch.arch)
                if (bucket === undefined) {
                  bucket = { chunks: [], rows: [], ids: [] }
                  byArch.set(ch.arch, bucket)
                }
                bucket.chunks.push(ch)
                bucket.rows.push(row)
                bucket.ids.push(id)
              }
            }
            if (byArch.size === 0) return []
            return finalizeArchBuckets(archs, byArch)
          }
        }
      }
    }

    const out: Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> = []
    const hasFilters = state.filters.length > 0
    const hasRelFilters = state.hasRelationFilters
    const singleScratch = useScratch && archs.length === 1
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      if (arch.entityCount === 0) continue
      const chunks = arch.chunks
      let gChunks: Array<Chunk> | undefined
      let gRows: Array<number> | undefined
      let gIds: Array<number> | undefined
      if (singleScratch) {
        gChunks = state.stagedScratchChunks
        gRows = state.stagedScratchRows
        gIds = state.stagedScratchIds
        gChunks.length = 0
        gRows.length = 0
        gIds.length = 0
      }
      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci]!
        const len = ch.len
        const cIds = ch.ids
        for (let r = 0; r < len; r++) {
          const id = cIds[r]!
          if (hasRelFilters && !matchesRelations(state, id)) continue
          if (hasFilters && !matchesFilters(state, ch, r, id, since, reverts)) continue
          if (gChunks === undefined) {
            gChunks = [ch]
            gRows = [r]
            gIds = [id]
          } else {
            gChunks.push(ch)
            gRows!.push(r)
            gIds!.push(id)
          }
        }
      }
      if (gChunks !== undefined && gChunks.length > 0) {
        out.push({ arch, chunks: gChunks, rows: gRows!, ids: gIds! })
      }
    }
    return out
  }

  const finalizeArchBuckets = (
    archs: ReadonlyArray<Archetype>,
    byArch: Map<Archetype, { chunks: Array<Chunk>; rows: Array<number>; ids: Array<number> }>
  ): Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> => {
    const out: Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> = []
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      const group = byArch.get(arch)
      if (group === undefined) continue
      const gIds = group.ids
      let sorted = true
      for (let i = 1; i < gIds.length; i++) {
        if (gIds[i]! < gIds[i - 1]!) {
          sorted = false
          break
        }
      }
      if (!sorted) {
        const order = gIds.map((_, idx) => idx).sort((x, y) => gIds[x]! - gIds[y]!)
        const sc: Array<Chunk> = new Array(order.length)
        const sr: Array<number> = new Array(order.length)
        const si: Array<number> = new Array(order.length)
        for (let i = 0; i < order.length; i++) {
          const k = order[i]!
          sc[i] = group.chunks[k]!
          sr[i] = group.rows[k]!
          si[i] = gIds[k]!
        }
        out.push({ arch, chunks: sc, rows: sr, ids: si })
      } else {
        out.push({ arch, ...group })
      }
    }
    return out
  }

  /** Zero-allocation count for filtered queries (hoists chunk-level tick arrays out of row loops). */
  const countFiltered = (state: QueryState, since: number, reverts: Reverts | undefined): number => {
    const archs = state.matchingArchetypes
    if (state.filters.length === 1 && reverts === undefined && !state.hasRelationFilters) {
      const group = state.filters[0]!
      if (group.length === 1) {
        const member = group[0]!
        const isAdded = member.kind === "added"
        const ord = member.ordinal
        const view = world.changedCandidatesView(ord, since)
        if (view !== undefined) {
          const candCount = view.end - view.start
          if (candCount === 0) return 0
          let total = 0
          for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
          if (candCount * 4 < total) {
            let prevId = -1
            let seen: Set<number> | undefined
            let matched = 0
            const vIds = view.ids
            for (let i = view.start; i < view.end; i++) {
              const id = vIds[i]!
              if (id > prevId) {
                prevId = id
                if (seen !== undefined) seen.add(id)
              } else {
                if (seen === undefined) {
                  seen = new Set<number>()
                  for (let j = view.start; j < i; j++) seen.add(vIds[j]!)
                }
                if (seen.has(id)) continue
                seen.add(id)
              }
              const ch = world.chunkOf(id)
              if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
              const row = world.rowOf(id)
              if (isAdded ? world.addedSinceChunk(ch, row, ord, since) : world.changedSinceChunk(ch, row, ord, since)) {
                matched += 1
              }
            }
            return matched
          }
        }
        // Hoisted direct chunk scan (O(1) per uniform chunk, tight Float64Array loop otherwise — zero function calls!).
        let matched = 0
        for (let a = 0; a < archs.length; a++) {
          const arch = archs[a]!
          if (arch.entityCount === 0) continue
          const local = arch.ordToLocal[ord]!
          if (local < 0) continue
          const chunks = arch.chunks
          if (isAdded) {
            for (let ci = 0; ci < chunks.length; ci++) {
              const ch = chunks[ci]!
              const len = ch.len
              const ad = ch.added[local]
              if (ad === undefined) {
                if (ch.defaultAddedTick[local]! > since) matched += len
              } else {
                for (let r = 0; r < len; r++) if (ad[r]! > since) matched += 1
              }
            }
          } else {
            for (let ci = 0; ci < chunks.length; ci++) {
              const ch = chunks[ci]!
              const len = ch.len
              const chg = ch.changed[local]
              if (chg !== undefined) {
                for (let r = 0; r < len; r++) if (chg[r]! > since) matched += 1
              } else {
                const ad = ch.added[local]
                if (ad === undefined) {
                  if (ch.defaultAddedTick[local]! > since) matched += len
                } else {
                  for (let r = 0; r < len; r++) if (ad[r]! > since) matched += 1
                }
              }
            }
          }
        }
        return matched
      } else {
        let allValid = true
        let candTotal = 0
        const views: Array<{ readonly ids: ReadonlyArray<number>; readonly start: number; readonly end: number }> = new Array(group.length)
        for (let m = 0; m < group.length; m++) {
          const v = world.changedCandidatesView(group[m]!.ordinal, since)
          if (v === undefined) {
            allValid = false
            break
          }
          views[m] = v
          candTotal += v.end - v.start
        }
        if (allValid) {
          if (candTotal === 0) return 0
          let total = 0
          for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
          if (candTotal * 4 < total) {
            const seen = new Set<number>()
            let matched = 0
            for (let m = 0; m < views.length; m++) {
              const v = views[m]!
              for (let i = v.start; i < v.end; i++) {
                const id = v.ids[i]!
                if (seen.has(id)) continue
                seen.add(id)
                const ch = world.chunkOf(id)
                if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
                if (matchesFilters(state, ch, world.rowOf(id), id, since, undefined)) matched += 1
              }
            }
            return matched
          }
        }
      }
    }

    let matched = 0
    const hasFilters = state.filters.length > 0
    const hasRelFilters = state.hasRelationFilters
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      if (arch.entityCount === 0) continue
      const chunks = arch.chunks
      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci]!
        const len = ch.len
        const cIds = ch.ids
        for (let r = 0; r < len; r++) {
          const id = cIds[r]!
          if (hasRelFilters && !matchesRelations(state, id)) continue
          if (hasFilters && !matchesFilters(state, ch, r, id, since, reverts)) continue
          matched += 1
        }
      }
    }
    return matched
  }

  // --- Public QueryEngine methods ---
  //
  // Staged writes (see `stagedWrites` in world.ts) are written to their chunks before anything else reads or writes
  // the same values, so each method flushes what it is about to touch: `each()` the components of its slots, since
  // a batch shows their whole columns; a slot method (`read`, `write`, `update`, ...) the one cell it names; `rows()`
  // everything. `get`, `single` and `count` flush nothing: they answer from the archetype, relations and change
  // ticks, which a flush inside a transaction does not move (ticks are stamped at commit). A method that writes a
  // cell (`write`, `update`, `transition`, `setRaw`, `updateRaw`) then copies it back into the staged columns that
  // hold it (`refreshStagedRow`), so a held column reads the new value and a later assignment of any value differs.
  // `write` and `setRaw` replace the cell without reading it, so they flush nothing first: the copy-back replaces
  // what a staged column held for the cell, and commit compares the cell with what it held before the run either way.

  /**
   * Makes a staged batch copy its rows again: `each()` is returning it a second time, and its cells may hold other
   * values than when its columns were handed out. Nothing is copied here. The next access to a slot through the
   * batch copies that one column (a read or relation column into a new array, a write column into the registered
   * one, see `writePhysicalCol`), so a call pays for no column the system does not ask for again. A column the
   * system kept from before the call is left as it was until then, and a write column among them stays registered.
   * A batch that is a whole chunk has no `_bufs`: its columns are the storage, and there is nothing to forget.
   */
  const forgetCopies = (batch: { _bufs?: Array<unknown> | undefined; _reuseRead?: boolean }): void => {
    const bufs = batch._bufs
    if (bufs === undefined) return
    for (let b = 0; b < bufs.length; b++) bufs[b] = undefined
    // The first call's read copies are in buffers the query keeps across runs: a new copy must not fill the same
    // buffer, which the system may hold.
    batch._reuseRead = false
  }

  const flushStagedSlots = (state: QueryState): void => {
    const ordinals = state.slotOrdinals
    for (let i = 0; i < ordinals.length; i++) world.flushStagedComponent(ordinals[i]!)
  }

  const each = (state: QueryState, since: number, reverts: Reverts | undefined): ReadonlyArray<Record<string, unknown>> => {
    const serial = inv.serial
    if (serial === 0) throw new Error("Query data requires a running system or inspector")

    // Ultra-fast steady-state path: unfiltered direct query, no structural change, depth 1.
    if (state.isDirect && inv.depth === 1) {
      if (world.hasStagedWrites()) flushStagedSlots(state)
      if (state.seenStructEpoch !== world.structEpoch()) {
        refreshDirectBatches(state)
      }
      if (state.directBatches.length === 0) return emptyBatches
      state.activeSerial = serial
      return state.directBatches
    }

    if (world.hasStagedWrites()) flushStagedSlots(state)

    // Cached pure-relation query path (e.g. RenderSync hierarchy `parented` query): zero allocations when unchanged!
    if (state.isPureRelation && inv.depth === 1) {
      const se = world.structEpoch()
      const keys = state.relationKeys
      const seenVers = state.relSeenVersions
      let fresh = state.relBatches !== undefined && state.relSeenStructEpoch === se
      if (fresh) {
        for (let k = 0; k < keys.length; k++) {
          if (world.relationVersion(keys[k]!) !== seenVers[k]) {
            fresh = false
            break
          }
        }
      }
      if (!fresh) {
        const groups = collectFilteredByArch(state, since, reverts)
        if (groups.length === 0) {
          state.relBatches = emptyBatches as Array<Record<string, unknown>>
        } else {
          const stagedFactory = getStagedFactory(state)
          const batches = new Array<Record<string, unknown>>(groups.length)
          for (let i = 0; i < groups.length; i++) {
            const g = groups[i]!
            batches[i] = stagedFactory(g.arch, g.chunks, g.rows, g.ids, 0, false)
          }
          state.relBatches = batches
        }
        state.relSeenStructEpoch = se
        for (let k = 0; k < keys.length; k++) seenVers[k] = world.relationVersion(keys[k]!)
      }
      if (state.relBatches!.length === 0) return emptyBatches
      state.activeSerial = serial
      return state.relBatches!
    }

    if (state.isDirect) {
      refreshDirectBatches(state)
      if (state.directBatches.length === 0) return emptyBatches
      // Nested run (e.g. tick launched inside inspector): bind fresh batches with this run's serial.
      const nested: Array<Record<string, unknown>> = []
      const archs = state.matchingArchetypes
      const factory = getBatchFactory(state)
      for (let a = 0; a < archs.length; a++) {
        const arch = archs[a]!
        const chunks = arch.chunks
        if (chunks.length === 0) continue
        const cols = getArchSlotCols(state, arch)
        for (let ci = 0; ci < chunks.length; ci++) {
          if (chunks[ci]!.len > 0) nested.push(factory(chunks[ci]!, cols, serial))
        }
      }
      return nested
    }

    // A system may call `each()` on one query many times in a run, and keep a write column from any of those
    // calls. Every write column is registered with the world until the transaction ends, so were each call to
    // stage new copies, the k-th call would leave k sets of columns to compare at every later flush. A query with
    // a write slot therefore returns, at every later call of a transaction, what its first call returned: the
    // same batches, whose write columns are registered once. A query with none keeps nothing, and every call
    // stages new batches.
    //
    // The later call matches the rows of the first with no row compared. What a query matches follows from the
    // world and from `since` and `reverts`. The two are compared, and the world is the same: both calls run in
    // the one active transaction, which is one run of one system (`enterStep`, `beginSystemTransaction`), and a
    // run moves no entity and stamps no tick (commands and relation edits apply between runs, change ticks are
    // stamped at commit). A run with no transaction never takes this path: an inspector can tick a schedule
    // between two calls, and its second call then matches other rows.
    const keeps = state.hasWriteSlots
    if (
      keeps
      && tx.active
      && state.stagedRunTx === tx.id
      && state.stagedRunSince === since
      && state.stagedRunReverts === reverts
    ) {
      const again = state.stagedRunResult
      for (let i = 0; i < again.length; i++) forgetCopies(again[i]!)
      return again
    }

    const canUseScratch = inv.depth === 1 && state.stagedScratchSerial !== serial
    if (canUseScratch) state.stagedScratchSerial = serial
    const groups = collectFilteredByArch(state, since, reverts, canUseScratch)
    if (groups.length === 0) return emptyBatches
    const batches = new Array<Record<string, unknown>>(groups.length)
    const reuseRead = canUseScratch && groups.length === 1
    let stagedFactory: ReturnType<typeof getStagedFactory> | undefined
    let directFactory: ReturnType<typeof getBatchFactory> | undefined
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]!
      const n = g.ids.length
      if (inv.depth === 1 && !state.hasRelationSlots && n > 0) {
        const firstCh = g.chunks[0]!
        if (n === firstCh.len && firstCh === g.chunks[n - 1]!) {
          let b = state.chunkBatchCache.get(firstCh)
          if (b === undefined) {
            directFactory ??= getBatchFactory(state)
            b = directFactory(firstCh, getArchSlotCols(state, g.arch), 0)
            state.chunkBatchCache.set(firstCh, b)
          }
          state.activeSerial = serial
          batches[i] = b
          continue
        }
      }
      stagedFactory ??= getStagedFactory(state)
      batches[i] = stagedFactory(g.arch, g.chunks, g.rows, g.ids, serial, reuseRead)
    }
    if (keeps) {
      state.stagedRunTx = tx.id
      state.stagedRunSince = since
      state.stagedRunReverts = reverts
      state.stagedRunResult = batches
    }
    return batches
  }

  /**
   * Visits every matching entity in strictly ascending entity id order across
   * all batches returned by `each()`, reusing O(k) merge buffers in steady state.
   */
  const eachByIdNested = (
    batches: ReadonlyArray<Record<string, unknown>>,
    visit: (batch: Record<string, unknown>, index: number, stop: () => void) => void
  ): void => {
    const k = batches.length
    let stopped = false
    const stop = (): void => { stopped = true }
    if (k === 1) {
      const b0 = batches[0]!
      const n0 = b0.count as number
      for (let i = 0; i < n0; i++) {
        visit(b0, i, stop)
        if (stopped) return
      }
      return
    }
    if (k === 2) {
      const b0 = batches[0]!
      const b1 = batches[1]!
      const n0 = b0.count as number
      const n1 = b1.count as number
      if (n0 === 0) {
        for (let i = 0; i < n1; i++) {
          visit(b1, i, stop)
          if (stopped) return
        }
        return
      }
      if (n1 === 0) {
        for (let i = 0; i < n0; i++) {
          visit(b0, i, stop)
          if (stopped) return
        }
        return
      }
      const e0 = b0.entities as ArrayLike<number>
      const e1 = b1.entities as ArrayLike<number>
      if (e0[n0 - 1]! < e1[0]!) {
        for (let i = 0; i < n0; i++) {
          visit(b0, i, stop)
          if (stopped) return
        }
        for (let i = 0; i < n1; i++) {
          visit(b1, i, stop)
          if (stopped) return
        }
        return
      }
      if (e1[n1 - 1]! < e0[0]!) {
        for (let i = 0; i < n1; i++) {
          visit(b1, i, stop)
          if (stopped) return
        }
        for (let i = 0; i < n0; i++) {
          visit(b0, i, stop)
          if (stopped) return
        }
        return
      }
      let i0 = 0
      let i1 = 0
      let id0 = e0[0]!
      let id1 = e1[0]!
      while (true) {
        if (id0 < id1) {
          visit(b0, i0, stop)
          if (stopped) return
          if (++i0 === n0) break
          id0 = e0[i0]!
        } else {
          visit(b1, i1, stop)
          if (stopped) return
          if (++i1 === n1) break
          id1 = e1[i1]!
        }
      }
      while (i0 < n0) {
        visit(b0, i0++, stop)
        if (stopped) return
      }
      while (i1 < n1) {
        visit(b1, i1++, stop)
        if (stopped) return
      }
      return
    }
    const heapBatch = new Int32Array(k)
    const heapRow = new Int32Array(k)
    const heapId = new Float64Array(k)
    const counts = new Int32Array(k)
    const entsList = new Array<ArrayLike<number> | undefined>(k)
    let heapSize = 0
    let inOrder = true
    let prevMax = -1
    for (let bi = 0; bi < k; bi++) {
      const b = batches[bi]!
      const n = b.count as number
      if (n === 0) continue
      const ents = b.entities as ArrayLike<number>
      const first = ents[0]!
      if (first <= prevMax) inOrder = false
      prevMax = ents[n - 1]!
      counts[bi] = n
      entsList[bi] = ents
      heapBatch[heapSize] = bi
      heapRow[heapSize] = 0
      heapId[heapSize] = first
      heapSize += 1
    }
    if (heapSize === 0) return
    if (inOrder) {
      for (let h = 0; h < heapSize; h++) {
        const bi = heapBatch[h]!
        const b = batches[bi]!
        const n = counts[bi]!
        for (let r = 0; r < n; r++) {
          visit(b, r, stop)
          if (stopped) return
        }
      }
      return
    }
    for (let start = (heapSize - 2) >> 1; start >= 0; start--) {
      siftDown(start, heapSize, heapBatch[start]!, heapRow[start]!, heapId[start]!, heapBatch, heapRow, heapId)
    }
    while (heapSize > 1) {
      const bi = heapBatch[0]!
      const row = heapRow[0]!
      visit(batches[bi]!, row, stop)
      if (stopped) return
      const nextRow = row + 1
      if (nextRow < counts[bi]!) {
        const nextId = entsList[bi]![nextRow]!
        const leftId = heapId[1]!
        if (nextId <= leftId && (heapSize === 2 || nextId <= heapId[2]!)) {
          heapRow[0] = nextRow
          heapId[0] = nextId
        } else {
          siftDown(0, heapSize, bi, nextRow, nextId, heapBatch, heapRow, heapId)
        }
      } else {
        heapSize -= 1
        if (heapSize > 1) {
          siftDown(0, heapSize, heapBatch[heapSize]!, heapRow[heapSize]!, heapId[heapSize]!, heapBatch, heapRow, heapId)
        } else {
          const lastBi = heapBatch[1]!
          let lastRow = heapRow[1]!
          const lastBatch = batches[lastBi]!
          const lastCount = counts[lastBi]!
          while (lastRow < lastCount) {
            visit(lastBatch, lastRow++, stop)
            if (stopped) return
          }
          return
        }
      }
    }
    if (heapSize === 1) {
      const lastBi = heapBatch[0]!
      let lastRow = heapRow[0]!
      const lastBatch = batches[lastBi]!
      const lastCount = counts[lastBi]!
      while (lastRow < lastCount) {
        visit(lastBatch, lastRow++, stop)
        if (stopped) return
      }
    }
  }

  const eachById = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined,
    visit: (batch: Record<string, unknown>, index: number, stop: () => void) => void
  ): void => {
    const batches = each(state, since, reverts)
    const k = batches.length
    if (k === 0) return

    if (mergeDepth > 0) {
      mergeDepth += 1
      try {
        eachByIdNested(batches, visit)
      } finally {
        mergeDepth -= 1
      }
      return
    }

    stopped0 = false
    mergeDepth = 1
    let usedEnts = 0
    try {
      if (k === 1) {
        const b0 = batches[0]!
        const n0 = b0.count as number
        for (let i = 0; i < n0; i++) {
          visit(b0, i, stop0)
          if (stopped0) return
        }
        return
      }
      if (k === 2) {
        const b0 = batches[0]!
        const b1 = batches[1]!
        const n0 = b0.count as number
        const n1 = b1.count as number
        if (n0 === 0) {
          for (let i = 0; i < n1; i++) {
            visit(b1, i, stop0)
            if (stopped0) return
          }
          return
        }
        if (n1 === 0) {
          for (let i = 0; i < n0; i++) {
            visit(b0, i, stop0)
            if (stopped0) return
          }
          return
        }
        const e0 = b0.entities as ArrayLike<number>
        const e1 = b1.entities as ArrayLike<number>
        if (e0[n0 - 1]! < e1[0]!) {
          for (let i = 0; i < n0; i++) {
            visit(b0, i, stop0)
            if (stopped0) return
          }
          for (let i = 0; i < n1; i++) {
            visit(b1, i, stop0)
            if (stopped0) return
          }
          return
        }
        if (e1[n1 - 1]! < e0[0]!) {
          for (let i = 0; i < n1; i++) {
            visit(b1, i, stop0)
            if (stopped0) return
          }
          for (let i = 0; i < n0; i++) {
            visit(b0, i, stop0)
            if (stopped0) return
          }
          return
        }
        let i0 = 0
        let i1 = 0
        let id0 = e0[0]!
        let id1 = e1[0]!
        while (true) {
          if (id0 < id1) {
            visit(b0, i0, stop0)
            if (stopped0) return
            if (++i0 === n0) break
            id0 = e0[i0]!
          } else {
            visit(b1, i1, stop0)
            if (stopped0) return
            if (++i1 === n1) break
            id1 = e1[i1]!
          }
        }
        while (i0 < n0) {
          visit(b0, i0++, stop0)
          if (stopped0) return
        }
        while (i1 < n1) {
          visit(b1, i1++, stop0)
          if (stopped0) return
        }
        return
      }

      if (k > mergeCap) {
        let next = mergeCap === 0 ? 16 : mergeCap
        while (next < k) next <<= 1
        mergeCap = next
        mergeHeapBatch = new Int32Array(next)
        mergeHeapRow = new Int32Array(next)
        mergeHeapId = new Float64Array(next)
        mergeCounts = new Int32Array(next)
        mergeEnts = new Array<ArrayLike<number> | undefined>(next)
      }

      const heapBatch = mergeHeapBatch
      const heapRow = mergeHeapRow
      const heapId = mergeHeapId
      const counts = mergeCounts
      const entsList = mergeEnts
      let heapSize = 0
      let inOrder = true
      let prevMax = -1
      for (let bi = 0; bi < k; bi++) {
        const b = batches[bi]!
        const n = b.count as number
        if (n === 0) continue
        const ents = b.entities as ArrayLike<number>
        const first = ents[0]!
        if (first <= prevMax) inOrder = false
        prevMax = ents[n - 1]!
        counts[bi] = n
        entsList[bi] = ents
        heapBatch[heapSize] = bi
        heapRow[heapSize] = 0
        heapId[heapSize] = first
        heapSize += 1
      }
      usedEnts = k
      if (heapSize === 0) return
      if (inOrder) {
        for (let h = 0; h < heapSize; h++) {
          const bi = heapBatch[h]!
          const b = batches[bi]!
          const n = counts[bi]!
          for (let r = 0; r < n; r++) {
            visit(b, r, stop0)
            if (stopped0) return
          }
        }
        return
      }
      for (let start = (heapSize - 2) >> 1; start >= 0; start--) {
        siftDown(start, heapSize, heapBatch[start]!, heapRow[start]!, heapId[start]!, heapBatch, heapRow, heapId)
      }
      while (heapSize > 1) {
        const bi = heapBatch[0]!
        const row = heapRow[0]!
        visit(batches[bi]!, row, stop0)
        if (stopped0) return
        const nextRow = row + 1
        if (nextRow < counts[bi]!) {
          const nextId = entsList[bi]![nextRow]!
          const leftId = heapId[1]!
          if (nextId <= leftId && (heapSize === 2 || nextId <= heapId[2]!)) {
            heapRow[0] = nextRow
            heapId[0] = nextId
          } else {
            siftDown(0, heapSize, bi, nextRow, nextId, heapBatch, heapRow, heapId)
          }
        } else {
          heapSize -= 1
          if (heapSize > 1) {
            siftDown(0, heapSize, heapBatch[heapSize]!, heapRow[heapSize]!, heapId[heapSize]!, heapBatch, heapRow, heapId)
          } else {
            const lastBi = heapBatch[1]!
            let lastRow = heapRow[1]!
            const lastBatch = batches[lastBi]!
            const lastCount = counts[lastBi]!
            while (lastRow < lastCount) {
              visit(lastBatch, lastRow++, stop0)
              if (stopped0) return
            }
            return
          }
        }
      }
      if (heapSize === 1) {
        const lastBi = heapBatch[0]!
        let lastRow = heapRow[0]!
        const lastBatch = batches[lastBi]!
        const lastCount = counts[lastBi]!
        while (lastRow < lastCount) {
          visit(lastBatch, lastRow++, stop0)
          if (stopped0) return
        }
      }
    } finally {
      for (let i = 0; i < usedEnts; i++) mergeEnts[i] = undefined
      mergeDepth = 0
    }
  }

  const count = (state: QueryState, since: number, reverts: Reverts | undefined): number => {
    refreshArchetypes(state)
    const archs = state.matchingArchetypes
    if (archs.length === 0) return 0
    if (state.filters.length === 0 && !state.hasRelationFilters) {
      let total = 0
      for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
      return total
    }
    return countFiltered(state, since, reverts)
  }

  const isDebug = world.freezesValues
  const moved = Object.freeze(Result.success(undefined))
  const nobody = Object.freeze(Result.success(undefined))

  const slotDisplayName = (state: QueryState, slotName: string): string => {
    const plan = state.slotByName.get(slotName)
    if (plan === undefined) return slotName
    if ("relation" in plan) return plan.mode === "readRelated" || plan.mode === "optionalRelated" ? plan.relation.relatedName : plan.relation.name
    return world.nameAt(plan.ordinal)
  }

  const recordResolved = (state: QueryState, id: number, serial: number): void => {
    if (inv.depth === 1) {
      if (state.resolvedSerial !== serial) {
        state.resolvedSerial = serial
        if (isDebug && state.resolvedIds !== undefined && state.resolvedIds.size > 0) state.resolvedIds.clear()
        if (state.nestedResolved !== undefined && state.nestedResolved.length > 0) state.nestedResolved.length = 0
      }
      if (isDebug) {
        if (state.resolvedIds === undefined) state.resolvedIds = new Set()
        state.resolvedIds.add(id)
      }
      return
    }
    let nested = state.nestedResolved
    if (nested === undefined) state.nestedResolved = nested = []
    nested.push(serial, id)
  }

  const checkResolved = (state: QueryState, id: number, slotName: string): void => {
    const s = inv.serial
    if (s === 0) Cells.staleMatch(slotDisplayName(state, slotName))
    if (inv.depth === 1) {
      if (state.resolvedSerial !== s) Cells.staleMatch(slotDisplayName(state, slotName))
      if (isDebug && (state.resolvedIds === undefined || !state.resolvedIds.has(id))) {
        Cells.staleMatch(slotDisplayName(state, slotName))
      }
      return
    }
    const nested = state.nestedResolved
    if (nested !== undefined) {
      for (let i = nested.length - 2; i >= 0; i -= 2) {
        if (nested[i] === s && nested[i + 1] === id) return
      }
    }
    Cells.staleMatch(slotDisplayName(state, slotName))
  }

  /** The chunk that holds component `ordinal` of entity `id`, for a method that replaces the cell without reading it. */
  const slotChunkOf = (id: number, ordinal: number): Chunk => {
    const chunk = world.chunkOf(id)
    if (chunk === undefined) return Cells.staleEntity(world.nameAt(ordinal), false)
    if (chunk.arch.ordToLocal[ordinal] === -1) return Cells.staleEntity(world.nameAt(ordinal), true)
    return chunk
  }

  /** The same, for a method that reads the cell: what a staged column holds for it is written first. */
  const resolveSlotChunk = (id: number, ordinal: number): Chunk => {
    if (world.hasStagedWrites()) world.flushStagedRow(ordinal, id)
    return slotChunkOf(id, ordinal)
  }

  const readSlot = (state: QueryState, id: number, slotName: string): unknown => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined) throw new Error(`Unknown query slot: ${slotName}`)
    if (plan.mode === "read" || plan.mode === "write") {
      const chunk = resolveSlotChunk(id, plan.ordinal)
      return world.readChunkValue(chunk, world.rowOf(id), plan.ordinal)
    }
    if (plan.mode === "optional") {
      if (world.hasStagedWrites()) world.flushStagedRow(plan.ordinal, id)
      const chunk = world.chunkOf(id)
      if (chunk === undefined) return Cells.staleEntity(world.nameAt(plan.ordinal), false)
      if (chunk.arch.ordToLocal[plan.ordinal] === -1) return undefined
      return world.readChunkValue(chunk, world.rowOf(id), plan.ordinal)
    }
    if (plan.mode === "readRelation" || plan.mode === "optionalRelation") {
      if (!world.isLive(id)) Cells.staleEntity(plan.relation.name, false)
      const target = world.relationTarget(plan.relation, id)
      if (target === undefined) {
        if (plan.mode === "readRelation") Cells.staleEntity(plan.relation.name, true)
        return undefined
      }
      return world.entityIdOf(target)
    }
    if (!world.isLive(id)) Cells.staleEntity(plan.relation.relatedName, false)
    const related = relatedOrNone(plan.relation, id)
    if (related === undefined && plan.mode === "readRelated") Cells.staleEntity(plan.relation.relatedName, true)
    return related
  }

  const writeSlot = (state: QueryState, id: number, slotName: string, value: unknown): void => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined || plan.mode !== "write") {
      throw new Error(`write requires a writable slot on this query (got ${slotName})`)
    }
    const chunk = slotChunkOf(id, plan.ordinal)
    world.writeChunkValueInTx(chunk, world.rowOf(id), plan.ordinal, value)
    if (world.hasStagedWrites()) world.refreshStagedRow(plan.ordinal, id)
  }

  const updateSlot = (state: QueryState, id: number, slotName: string, fnOrChange: unknown): unknown => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined || plan.mode !== "write") {
      throw new Error(`update requires a writable slot on this query (got ${slotName})`)
    }
    const chunk = resolveSlotChunk(id, plan.ordinal)
    const row = world.rowOf(id)
    if (plan.entityState !== undefined) {
      const req = fnOrChange as { readonly state: string; readonly data: (current: object) => object }
      const current = world.readChunkValue(chunk, row, plan.ordinal) as { readonly _tag: string }
      if (current._tag !== req.state) {
        return Result.failure({
          _tag: "EntityStateMismatch",
          component: plan.entityState.component,
          expected: req.state,
          actual: current._tag
        })
      }
      world.writeChunkValueInTx(chunk, row, plan.ordinal, { _tag: req.state, ...req.data(current) })
      if (world.hasStagedWrites()) world.refreshStagedRow(plan.ordinal, id)
      return moved
    }
    const current = world.readChunkValue(chunk, row, plan.ordinal)
    const next = (fnOrChange as (cur: unknown) => unknown)(current)
    world.writeChunkValueInTx(chunk, row, plan.ordinal, next)
    if (world.hasStagedWrites()) world.refreshStagedRow(plan.ordinal, id)
    return undefined
  }

  const transitionSlot = (
    state: QueryState,
    id: number,
    slotName: string,
    move: { readonly from: string; readonly to: string; readonly data?: object }
  ): Result.Result<void, Cells.EntityStateMismatch> => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined || plan.mode !== "write" || plan.entityState === undefined) {
      throw new Error(`transition requires a writable EntityState slot on this query (got ${slotName})`)
    }
    const chunk = resolveSlotChunk(id, plan.ordinal)
    const row = world.rowOf(id)
    const actual = (world.readChunkValue(chunk, row, plan.ordinal) as { readonly _tag: string })._tag
    if (actual !== move.from) {
      return Result.failure({
        _tag: "EntityStateMismatch",
        component: plan.entityState.component,
        expected: move.from,
        actual
      })
    }
    const next = move.data === undefined
      ? plan.entityState.empty.get(move.to) ?? { _tag: move.to }
      : { _tag: move.to, ...move.data }
    world.writeChunkValueInTx(chunk, row, plan.ordinal, next)
    if (world.hasStagedWrites()) world.refreshStagedRow(plan.ordinal, id)
    return moved
  }

  const updateRawSlot = (
    state: QueryState,
    id: number,
    slotName: string,
    fn: (current: unknown) => unknown
  ): Result.Result<void, unknown> => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined || plan.mode !== "write" || plan.constructor === undefined) {
      throw new Error(`updateRaw requires a writable constructed slot on this query (got ${slotName})`)
    }
    const chunk = resolveSlotChunk(id, plan.ordinal)
    const current = world.readChunkValue(chunk, world.rowOf(id), plan.ordinal)
    return Cells.validateAndWriteRaw(world, id, plan.ordinal, plan.constructor, fn(current))
  }

  const get = (
    id: number,
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<number, Query.Query.LookupError> => {
    const chunk = world.chunkOf(id)
    if (chunk === undefined) return Result.failure(Query.missingEntityError(id))
    if (!archMatchesMask(state, chunk.arch)) return Result.failure(Query.queryMismatchError(id))
    if (state.hasRelationFilters && !matchesRelations(state, id)) return Result.failure(Query.queryMismatchError(id))
    if (state.filters.length > 0 && !matchesFilters(state, chunk, world.rowOf(id), id, since, reverts)) {
      return Result.failure(Query.queryMismatchError(id))
    }
    const serial = inv.serial
    if (serial === 0) throw new Error("Query data requires a running system or inspector")
    const eid = world.entityIdOf(id)
    recordResolved(state, eid, serial)
    return Result.success(eid)
  }

  const single = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<number, Query.Query.SingleError> => {
    refreshArchetypes(state)
    const serial = inv.serial
    if (serial === 0) throw new Error("Query data requires a running system or inspector")
    if (state.filters.length === 0 && !state.hasRelationFilters) {
      const archs = state.matchingArchetypes
      let total = 0
      let foundChunk: Chunk | undefined
      for (let a = 0; a < archs.length; a++) {
        const arch = archs[a]!
        const c = arch.entityCount
        if (c > 0) {
          total += c
          if (foundChunk === undefined) {
            for (let ci = 0; ci < arch.chunks.length; ci++) {
              if (arch.chunks[ci]!.len > 0) {
                foundChunk = arch.chunks[ci]
                break
              }
            }
          }
        }
      }
      if (total === 0) return Result.failure(Query.noEntitiesError())
      if (total > 1) return Result.failure(Query.multipleEntitiesError(total))
      const eid = world.entityIdOf(foundChunk!.ids[0]!)
      recordResolved(state, eid, serial)
      return Result.success(eid)
    }
    const groups = collectFilteredByArch(state, since, reverts)
    let total = 0
    for (let i = 0; i < groups.length; i++) total += groups[i]!.ids.length
    if (total === 0) return Result.failure(Query.noEntitiesError())
    if (total > 1) return Result.failure(Query.multipleEntitiesError(total))
    const g = groups[0]!
    const eid = world.entityIdOf(g.ids[0]!)
    recordResolved(state, eid, serial)
    return Result.success(eid)
  }

  const singleOptional = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<number | undefined, Query.Query.MultipleEntitiesError> => {
    const res = single(state, since, reverts)
    if (res.ok) return res
    return res.error._tag === "NoEntities" ? nobody : Result.failure(res.error)
  }

  const setRaw = (
    id: number,
    state: QueryState,
    slotName: string,
    raw: unknown
  ): Result.Result<void, unknown> => {
    if (inv.serial === 0) throw new Error("setRaw requires a running system")
    const plan = state.slotByName.get(slotName)
    if (plan === undefined || plan.mode !== "write" || plan.constructor === undefined) {
      throw new Error(`setRaw requires a writable constructed slot on this query (got ${slotName})`)
    }
    return Cells.validateAndWriteRaw(world, id, plan.ordinal, plan.constructor, raw)
  }

  const readRowValues = (state: QueryState, chunk: Chunk, row: number, id: number): Record<string, unknown> => {
    const values: Record<string, unknown> = {}
    const slots = state.slots
    const arch = chunk.arch
    for (let s = 0; s < slots.length; s++) {
      const plan = slots[s]!
      switch (plan.mode) {
        case "read":
        case "write":
          values[plan.slot] = world.readChunkValue(chunk, row, plan.ordinal)
          break
        case "optional":
          values[plan.slot] = arch.ordToLocal[plan.ordinal] === -1
            ? undefined
            : world.readChunkValue(chunk, row, plan.ordinal)
          break
        case "readRelation":
        case "optionalRelation": {
          const found = world.relationTarget(plan.relation, id)
          values[plan.slot] = found === undefined ? undefined : world.entityIdOf(found)
          break
        }
        case "readRelated":
        case "optionalRelated":
          values[plan.slot] = relatedOrNone(plan.relation, id)
          break
      }
    }
    return values
  }

  /** Builds a fast archetype-specialized reader for `rows()` (hoists all slot/column/field metadata out of the inner loop). */
  const getArchRowReaders = (state: QueryState, arch: Archetype): ReadonlyArray<readonly [string, (ch: Chunk, r: number, id: number) => unknown]> => {
    const cached = state.archRowReaders.get(arch)
    if (cached !== undefined) return cached
    const slots = state.slots
    const readers: Array<readonly [string, (ch: Chunk, r: number, id: number) => unknown]> = new Array(slots.length)
    for (let s = 0; s < slots.length; s++) {
      const plan = slots[s]!
      if (plan.mode === "read" || plan.mode === "write" || plan.mode === "optional") {
        const startCol = arch.compStartCol[plan.ordinal]!
        if (startCol === -1) {
          readers[s] = [plan.slot, () => undefined]
        } else if (startCol === -2) {
          readers[s] = [plan.slot, () => true]
        } else if (plan.kind === COMP_SCALAR) {
          readers[s] = [plan.slot, (ch, r) => ch.cols[startCol]![r]]
        } else {
          const fields = plan.fields!
          if (fields.length === 2) {
            const f0 = fields[0]!
            const f1 = fields[1]!
            const c0 = startCol
            const c1 = startCol + 1
            readers[s] = [plan.slot, (ch, r) => {
              const obj: Record<string, unknown> = {}
              obj[f0] = ch.cols[c0]![r]
              obj[f1] = ch.cols[c1]![r]
              return obj
            }]
          } else {
            const ord = plan.ordinal
            readers[s] = [plan.slot, (ch, r) => world.readChunkValue(ch, r, ord)]
          }
        }
      } else if (plan.mode === "readRelation" || plan.mode === "optionalRelation") {
        const rel = plan.relation
        readers[s] = [plan.slot, (_ch, _r, id) => {
          const found = world.relationTarget(rel, id)
          return found === undefined ? undefined : world.entityIdOf(found)
        }]
      } else {
        const rel = plan.relation
        readers[s] = [plan.slot, (_ch, _r, id) => relatedOrNone(rel, id)]
      }
    }
    state.archRowReaders.set(arch, readers)
    return readers
  }

  const makeRowCtor = (): (new (id: number, values: Record<string, unknown>) => { readonly id: number; readonly values: Record<string, unknown> }) => {
    function Row(this: { id: number; values: Record<string, unknown> }, id: number, values: Record<string, unknown>) {
      this.id = id
      this.values = values
    }
    Row.prototype = Object.prototype
    return Row as unknown as new (id: number, values: Record<string, unknown>) => { readonly id: number; readonly values: Record<string, unknown> }
  }
  const RowCtor = makeRowCtor()

  const makeRowValues2Ctor = (k0: string, k1: string): {
    readonly ctor: new (v0: unknown, v1: unknown) => Record<string, unknown>
    readonly pin: unknown
  } => {
    function RV2(this: Record<string, unknown>, v0: unknown, v1: unknown) {
      this[k0] = v0
      this[k1] = v1
    }
    RV2.prototype = Object.prototype
    const ctor = RV2 as unknown as new (v0: unknown, v1: unknown) => Record<string, unknown>
    // Complete slack tracking (8 calls) and retain one empty sentinel so full GC
    // does not collect the weak hidden-class transition off Object.prototype.
    let pin: unknown
    for (let i = 0; i < 8; i++) pin = new RowCtor(0, new ctor(undefined, undefined))
    return { ctor, pin }
  }

  const rowValues2Cache = new Map<string, { readonly ctor: new (v0: unknown, v1: unknown) => Record<string, unknown>; readonly pin: unknown }>()

  const fillScalarRows2 = (
    archs: ReadonlyArray<Archetype>,
    total: number,
    k0: string,
    ord0: number,
    k1: string,
    ord1: number
  ): Array<{ readonly id: number; readonly values: Record<string, unknown> }> => {
    const cacheKey = `${k0}\0${k1}`
    let entry = rowValues2Cache.get(cacheKey)
    if (entry === undefined) {
      entry = makeRowValues2Ctor(k0, k1)
      rowValues2Cache.set(cacheKey, entry)
    }
    const RV2 = entry.ctor
    const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(total)
    let outIdx = 0
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      if (arch.entityCount === 0) continue
      const c0 = arch.compStartCol[ord0]!
      const c1 = arch.compStartCol[ord1]!
      const chunks = arch.chunks
      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci]!
        const len = ch.len
        if (len === 0) continue
        const ids = ch.ids
        const col0 = c0 >= 0 ? ch.cols[c0]! : undefined
        const col1 = c1 >= 0 ? ch.cols[c1]! : undefined
        if (ids[len - 1]! <= 0x3fffffff) {
          if (col0 !== undefined && col1 !== undefined) {
            for (let r = 0; r < len; r++) {
              out[outIdx++] = new RowCtor(ids[r]! | 0, new RV2(col0[r], col1[r]))
            }
          } else {
            for (let r = 0; r < len; r++) {
              out[outIdx++] = new RowCtor(ids[r]! | 0, new RV2(col0 === undefined ? undefined : col0[r], col1 === undefined ? undefined : col1[r]))
            }
          }
        } else {
          for (let r = 0; r < len; r++) {
            out[outIdx++] = new RowCtor(ids[r]!, new RV2(col0 === undefined ? undefined : col0[r], col1 === undefined ? undefined : col1[r]))
          }
        }
      }
    }
    if (archs.length > 1) out.sort((a, b) => a.id - b.id)
    return out
  }

  const rows = (
    query: AnyQuery,
    since: number,
    reverts: Reverts | undefined
  ): Array<{ readonly id: number; readonly values: Record<string, unknown> }> => {
    if (world.hasStagedWrites()) world.flushStagedWrites()
    const state = stateOf(query)
    if (state.filters.length === 0 && !state.hasRelationFilters) {
      refreshArchetypes(state)
      const archs = state.matchingArchetypes
      let total = 0
      for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
      if (total === 0) return []
      const slots = state.slots
      if (slots.length === 2) {
        const s0 = slots[0]!
        const s1 = slots[1]!
        if (
          (s0.mode === "read" || s0.mode === "write" || s0.mode === "optional") && s0.kind === COMP_SCALAR &&
          (s1.mode === "read" || s1.mode === "write" || s1.mode === "optional") && s1.kind === COMP_SCALAR
        ) {
          return fillScalarRows2(archs, total, s0.slot, s0.ordinal, s1.slot, s1.ordinal)
        }
      }
      const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(total)
      let outIdx = 0
      for (let a = 0; a < archs.length; a++) {
        const arch = archs[a]!
        if (arch.entityCount === 0) continue
        const readers = getArchRowReaders(state, arch)
        const rLen = readers.length
        const chunks = arch.chunks
        if (rLen === 1) {
          const k0 = readers[0]![0]
          const fn0 = readers[0]![1]
          for (let ci = 0; ci < chunks.length; ci++) {
            const ch = chunks[ci]!
            const len = ch.len
            if (len === 0) continue
            const ids = ch.ids
            for (let r = 0; r < len; r++) {
              const id = ids[r]!
              const v: Record<string, unknown> = {}
              v[k0] = fn0(ch, r, id)
              out[outIdx++] = { id, values: v }
            }
          }
        } else if (rLen === 2) {
          const k0 = readers[0]![0]
          const fn0 = readers[0]![1]
          const k1 = readers[1]![0]
          const fn1 = readers[1]![1]
          for (let ci = 0; ci < chunks.length; ci++) {
            const ch = chunks[ci]!
            const len = ch.len
            if (len === 0) continue
            const ids = ch.ids
            for (let r = 0; r < len; r++) {
              const id = ids[r]!
              const v: Record<string, unknown> = {}
              v[k0] = fn0(ch, r, id)
              v[k1] = fn1(ch, r, id)
              out[outIdx++] = { id, values: v }
            }
          }
        } else {
          for (let ci = 0; ci < chunks.length; ci++) {
            const ch = chunks[ci]!
            const len = ch.len
            if (len === 0) continue
            const ids = ch.ids
            for (let r = 0; r < len; r++) {
              const id = ids[r]!
              const values: Record<string, unknown> = {}
              for (let s = 0; s < rLen; s++) {
                const entry = readers[s]!
                values[entry[0]] = entry[1](ch, r, id)
              }
              out[outIdx++] = { id, values }
            }
          }
        }
      }
      if (archs.length > 1) out.sort((a, b) => a.id - b.id)
      return out
    }
    const groups = collectFilteredByArch(state, since, reverts)
    const out: Array<{ readonly id: number; readonly values: Record<string, unknown> }> = []
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g]!
      for (let i = 0; i < group.ids.length; i++) {
        const id = group.ids[i]!
        out.push({ id, values: readRowValues(state, group.chunks[i]!, group.rows[i]!, id) })
      }
    }
    if (groups.length > 1) out.sort((a, b) => a.id - b.id)
    return out
  }

  const matchesQueryStructure = (query: AnyQuery, id: number): boolean => {
    const chunk = world.chunkOf(id)
    if (chunk === undefined) return false
    const state = stateOf(query)
    if (!archMatchesMask(state, chunk.arch)) return false
    if (state.hasRelationFilters && !matchesRelations(state, id)) return false
    return true
  }

  const bindMatcher = (query: AnyQuery): ((id: number) => boolean) => {
    const state = stateOf(query)
    if (!state.hasRelationFilters) {
      let lastChunkId = -1
      let lastStructEpoch = -1
      let lastArch: Archetype | undefined
      return (id: number): boolean => {
        const cid = world.chunkIdOf(id)
        if (cid < 0) return false
        const se = world.structEpoch()
        if (cid === lastChunkId && se === lastStructEpoch) return true
        const chunk = world.chunkOf(id)
        if (chunk === undefined) return false
        const arch = chunk.arch
        if (arch !== lastArch) {
          if (!archMatchesMask(state, arch)) return false
          lastArch = arch
        }
        lastChunkId = cid
        lastStructEpoch = se
        return true
      }
    }
    return (id: number): boolean => {
      const chunk = world.chunkOf(id)
      if (chunk === undefined) return false
      if (!archMatchesMask(state, chunk.arch)) return false
      return matchesRelations(state, id)
    }
  }

  const failGetMissing = (id: number): Result.Result<never, Query.Query.LookupError> =>
    Result.failure(Query.missingEntityError(id))

  const failGetMismatch = (id: number): Result.Result<never, Query.Query.LookupError> =>
    Result.failure(Query.queryMismatchError(id))

  const failNoRun = (): never => {
    throw new Error("Query data requires a running system or inspector")
  }

  const findSingleChunk = (state: QueryState): Chunk | number => {
    refreshArchetypes(state)
    const archs = state.matchingArchetypes
    let total = 0
    let foundChunk: Chunk | undefined
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      const c = arch.entityCount
      if (c > 0) {
        total += c
        if (foundChunk === undefined) {
          for (let ci = 0; ci < arch.chunks.length; ci++) {
            if (arch.chunks[ci]!.len > 0) {
              foundChunk = arch.chunks[ci]
              break
            }
          }
        }
      }
    }
    return total === 1 ? foundChunk! : total
  }

  const failSingleCount = (total: number): Result.Result<never, Query.Query.SingleError> =>
    total === 0 ? Result.failure(Query.noEntitiesError()) : Result.failure(Query.multipleEntitiesError(total))

  const bindQuery = (query: AnyQuery) => {
    const state = stateOf(query)
    const slots = state.slots
    const p0 = slots[0]
    const p1 = slots[1]
    const k0 = p0 !== undefined && !("relation" in p0) ? p0.slot : ""
    const ord0 = p0 !== undefined && !("relation" in p0) ? p0.ordinal : -1
    const p0Scalar = p0 !== undefined && !("relation" in p0) && p0.kind === COMP_SCALAR
    const p0Opt = p0 !== undefined && p0.mode === "optional"
    const p0WriteScalar = p0Scalar && p0.mode === "write" && p0.entityState === undefined
    const k1 = p1 !== undefined && !("relation" in p1) ? p1.slot : ""
    const ord1 = p1 !== undefined && !("relation" in p1) ? p1.ordinal : -1
    const p1Scalar = p1 !== undefined && !("relation" in p1) && p1.kind === COMP_SCALAR
    const p1Opt = p1 !== undefined && p1.mode === "optional"

    // The three fast paths below, for a run that has staged writes. Each does what its fast path does under the
    // same conditions, around the staged copies of the one cell: written to the chunk first, and after a write
    // copied back from it (see the note above `flushStagedSlots`).
    const fastWhileStaged = (): boolean => inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial

    const stagedRead = (id: number, slot: string): unknown => {
      if (fastWhileStaged()) {
        const first = slot === k0 && p0Scalar
        if (first || (slot === k1 && p1Scalar)) {
          const ord = first ? ord0 : ord1
          world.flushStagedRow(ord, id)
          const ch = world.chunkOf(id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord]!
            if (colIdx >= 0) return ch.cols[colIdx]![world.rowOf(id)]
            if (first ? p0Opt : p1Opt) return undefined
          }
        }
      }
      return readSlot(state, id, slot)
    }

    const stagedWrite = (id: number, slot: string, value: unknown): void => {
      if (fastWhileStaged() && slot === k0 && p0WriteScalar) {
        const ch = world.chunkOf(id)
        if (ch !== undefined && ch.arch.ordToLocal[ord0] !== -1) {
          world.writeChunkValueInTx(ch, world.rowOf(id), ord0, value)
          world.refreshStagedRow(ord0, id)
          return
        }
      }
      writeSlot(state, id, slot, value)
    }

    const stagedUpdate = (id: number, slot: string, fnOrChange: unknown): unknown => {
      if (fastWhileStaged() && slot === k0 && p0WriteScalar) {
        world.flushStagedRow(ord0, id)
        const ch = world.chunkOf(id)
        if (ch !== undefined) {
          const colIdx = ch.arch.compStartCol[ord0]!
          if (colIdx >= 0) {
            const row = world.rowOf(id)
            const cur = ch.cols[colIdx]![row]
            const next = (fnOrChange as (v: unknown) => unknown)(cur)
            world.writeChunkValueInTx(ch, row, ord0, next)
            world.refreshStagedRow(ord0, id)
            return undefined
          }
        }
      }
      return updateSlot(state, id, slot, fnOrChange)
    }

    const fastRead = (id: number, slot: string): unknown => {
      if (inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial && !world.hasStagedWrites()) {
        if (slot === k0 && p0Scalar) {
          const ch = world.chunkOf(id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord0]!
            if (colIdx >= 0) return ch.cols[colIdx]![world.rowOf(id)]
            if (p0Opt) return undefined
          }
        } else if (slot === k1 && p1Scalar) {
          const ch = world.chunkOf(id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord1]!
            if (colIdx >= 0) return ch.cols[colIdx]![world.rowOf(id)]
            if (p1Opt) return undefined
          }
        }
      }
      if (world.hasStagedWrites()) return stagedRead(id, slot)
      return readSlot(state, id, slot)
    }

    const fastWrite = (id: number, slot: string, value: unknown): void => {
      if (inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial && !world.hasStagedWrites()) {
        if (slot === k0 && p0WriteScalar) {
          const ch = world.chunkOf(id)
          if (ch !== undefined && ch.arch.ordToLocal[ord0] !== -1) {
            world.writeChunkValueInTx(ch, world.rowOf(id), ord0, value)
            return
          }
        }
      }
      if (world.hasStagedWrites()) return stagedWrite(id, slot, value)
      writeSlot(state, id, slot, value)
    }

    const fastUpdate = (id: number, slot: string, fnOrChange: unknown): unknown => {
      if (inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial && !world.hasStagedWrites()) {
        if (slot === k0 && p0WriteScalar) {
          const ch = world.chunkOf(id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord0]!
            if (colIdx >= 0) {
              const row = world.rowOf(id)
              const cur = ch.cols[colIdx]![row]
              const next = (fnOrChange as (v: unknown) => unknown)(cur)
              world.writeChunkValueInTx(ch, row, ord0, next)
              return undefined
            }
          }
        }
      }
      if (world.hasStagedWrites()) return stagedUpdate(id, slot, fnOrChange)
      return updateSlot(state, id, slot, fnOrChange)
    }

    const transition = (
      id: number,
      slot: string,
      move: { readonly from: string; readonly to: string; readonly data?: object }
    ) => transitionSlot(state, id, slot, move)
    const setRawBound = (id: number, slot: string, raw: unknown) => setRaw(id, state, slot, raw)
    const updateRawBound = (id: number, slot: string, fn: (current: unknown) => unknown) => updateRawSlot(state, id, slot, fn)

    if (state.isDirect && state.simpleMask) {
      const req0 = state.reqMask0
      const wo0 = state.withoutMask0
      const fastGet = (id: number): Result.Result<number, Query.Query.LookupError> => {
        const chunk = world.chunkOf(id)
        if (chunk === undefined) return failGetMissing(id)
        const m0 = chunk.arch.mask0
        if ((m0 & req0) !== req0 || (m0 & wo0) !== 0) return failGetMismatch(id)
        const serial = inv.serial
        if (serial === 0) return failNoRun()
        if (inv.depth === 1 && !isDebug) {
          state.resolvedSerial = serial
        } else {
          recordResolved(state, id, serial)
        }
        return { ok: true as const, value: id }
      }
      const fastSingle = (): Result.Result<number, Query.Query.SingleError> => {
        const serial = inv.serial
        if (serial === 0) return failNoRun()
        const found = findSingleChunk(state)
        if (typeof found === "number") return failSingleCount(found)
        const rawId = found.ids[0]!
        const id = rawId <= 0x3fffffff ? rawId | 0 : rawId
        if (inv.depth === 1 && !isDebug) {
          state.resolvedSerial = serial
        } else {
          recordResolved(state, id, serial)
        }
        return { ok: true as const, value: id }
      }
      return {
        each: (since: number, reverts: Reverts | undefined) => each(state, since, reverts),
        eachById: (since: number, reverts: Reverts | undefined, visit: (batch: Record<string, unknown>, index: number, stop: () => void) => void) =>
          eachById(state, since, reverts, visit),
        count: (since: number, reverts: Reverts | undefined) => count(state, since, reverts),
        get: fastGet,
        single: fastSingle,
        singleOptional: () => {
          const res = fastSingle()
          if (res.ok) return res
          return res.error._tag === "NoEntities" ? nobody : Result.failure(res.error)
        },
        read: fastRead,
        write: fastWrite,
        update: fastUpdate,
        transition,
        setRaw: setRawBound,
        updateRaw: updateRawBound
      }
    }
    return {
      each: (since: number, reverts: Reverts | undefined) => each(state, since, reverts),
      eachById: (since: number, reverts: Reverts | undefined, visit: (batch: Record<string, unknown>, index: number, stop: () => void) => void) =>
        eachById(state, since, reverts, visit),
      count: (since: number, reverts: Reverts | undefined) => count(state, since, reverts),
      get: (id: number, since: number, reverts: Reverts | undefined) => get(id, state, since, reverts),
      single: (since: number, reverts: Reverts | undefined) => single(state, since, reverts),
      singleOptional: (since: number, reverts: Reverts | undefined) => singleOptional(state, since, reverts),
      read: fastRead,
      write: fastWrite,
      update: fastUpdate,
      transition,
      setRaw: setRawBound,
      updateRaw: updateRawBound
    }
  }

  return {
    bindQuery,
    bindMatcher,
    rows,
    trackFilters,
    matchesQueryStructure
  }
}
