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
 *   columns scatter back to live chunk storage via sparse undo on flush/commit
 *   and are discarded on rollback.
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
import type { Construction } from "./schema.ts"
import { constructionOf } from "./schema.ts"
import type { Archetype, Chunk, World } from "./world.ts"
import { COMP_SCALAR, COMP_STRUCT, COMP_TAG, REPR_F64, TAG_COLUMN, differs } from "./world.ts"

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
  readonly withRelations: ReadonlyArray<Relation.Relation.Any>
  readonly withoutRelations: ReadonlyArray<Relation.Relation.Any>
  readonly withRelated: ReadonlyArray<Relation.Relation.Any>
  readonly withoutRelated: ReadonlyArray<Relation.Relation.Any>
  readonly filters: ReadonlyArray<FilterPlan>
  readonly singleFilter: LifecycleFilterPlan | undefined
  readonly slots: ReadonlyArray<SlotPlan>
  readonly slotByName: ReadonlyMap<string, SlotPlan>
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
  /** Precomputed slot -> physical start column index per archetype. */
  readonly archSlotCols: Map<Archetype, Int32Array>
  /** Active run serial stamped onto `directBatches` for `depth === 1`. */
  activeSerial: number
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
      withRelations: uniqueWithRelations,
      withoutRelations: query.withoutRelations,
      withRelated: uniqueWithRelated,
      withoutRelated: query.withoutRelated,
      filters,
      singleFilter,
      slots,
      slotByName,
      firstSlotName,
      matchingArchetypes: [],
      seenArchetypeEpoch: -1,
      directBatches: [],
      seenStructEpoch: -1,
      chunkBatchCache: new WeakMap(),
      batchFactory: undefined,
      archSlotCols: new Map(),
      activeSerial: 0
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

    const proto: Record<string, unknown> = {}
    const subBuilders: Array<(chunk: Chunk, cols: Int32Array, serial: number) => unknown> = []
    const firstName = state.firstSlotName

    Object.defineProperty(proto, "count", {
      enumerable: true,
      get(this: BatchSelf) {
        const s = this._serial === 0 ? state.activeSerial : this._serial
        if (!this._chunk.live || (inv.serial !== s && !world.isRunActive(s))) Cells.staleRun(firstName)
        return this._chunk.len
      }
    })
    Object.defineProperty(proto, "entities", {
      enumerable: true,
      get(this: BatchSelf) {
        const s = this._serial === 0 ? state.activeSerial : this._serial
        if (!this._chunk.live || (inv.serial !== s && !world.isRunActive(s))) Cells.staleRun(firstName)
        return this._chunk.ids
      }
    })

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
                const ser = this._serial === 0 ? state.activeSerial : this._serial
                if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                return TAG_COLUMN
              }
            })
          } else {
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get(this: BatchSelf) {
                const ser = this._serial === 0 ? state.activeSerial : this._serial
                if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                return this._cols[slotIdx] === -1 ? undefined : TAG_COLUMN
              }
            })
          }
        } else if (plan.kind === COMP_SCALAR) {
          if (plan.mode === "read") {
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get(this: BatchSelf) {
                const ser = this._serial === 0 ? state.activeSerial : this._serial
                if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                return this._chunk.cols[this._cols[slotIdx]!]
              }
            })
          } else {
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get(this: BatchSelf) {
                const ser = this._serial === 0 ? state.activeSerial : this._serial
                if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
                const colIdx = this._cols[slotIdx]!
                return colIdx < 0 ? undefined : this._chunk.cols[colIdx]
              }
            })
          }
        } else {
          // ONE shared struct prototype across ALL chunks & archetypes!
          const fields = plan.fields!
          const sProto: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const fieldOffset = f
            Object.defineProperty(sProto, fields[f]!, {
              enumerable: true,
              get(this: StructSelf) {
                const ser = this._serial === 0 ? state.activeSerial : this._serial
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
            get(this: BatchSelf) {
              const ser = this._serial === 0 ? state.activeSerial : this._serial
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
          const subIdx = subBuilders.length
          subBuilders.push((chunk, cols, serial) => {
            const startCol = cols[slotIdx]!
            return Cells.makeEntityStateBatchSlot(
              world,
              () => chunk.cols[startCol] as Array<unknown>,
              () => chunk.len,
              () => {
                if (tx.active && chunk.colSavedIn[startCol] !== tx.id) world.saveChunkColumn(chunk, startCol)
              },
              serial === 0 ? () => state.activeSerial : () => serial,
              ctor,
              esPlan
            )
          })
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: BatchSelf) {
              const ser = this._serial === 0 ? state.activeSerial : this._serial
              if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
              return this._sub![subIdx]
            }
          })
        } else if (plan.kind === COMP_SCALAR) {
          const saveCol = world.isColumnF64(ord) ? world.saveF64Column : world.saveChunkColumn
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: BatchSelf) {
              const ser = this._serial === 0 ? state.activeSerial : this._serial
              const ch = this._chunk
              if (!ch.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
              const colIdx = this._cols[slotIdx]!
              if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(ch, colIdx)
              return ch.cols[colIdx]
            }
          })
        } else if (plan.kind === COMP_STRUCT) {
          const fields = plan.fields!
          const sProto: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const fieldOffset = f
            const saveCol = world.isColumnF64(ord, f) ? world.saveF64Column : world.saveChunkColumn
            Object.defineProperty(sProto, fields[f]!, {
              enumerable: true,
              get(this: StructSelf) {
                const ser = this._serial === 0 ? state.activeSerial : this._serial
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
            get(this: BatchSelf) {
              const ser = this._serial === 0 ? state.activeSerial : this._serial
              if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
              return this._sub![subIdx]
            }
          })
        } else {
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: BatchSelf) {
              const ser = this._serial === 0 ? state.activeSerial : this._serial
              if (!this._chunk.live || (inv.serial !== ser && !world.isRunActive(ser))) Cells.staleRun(compName)
              return TAG_COLUMN
            }
          })
        }
      }
    }

    const subCount = subBuilders.length
    const factory = (chunk: Chunk, cols: Int32Array, serial: number): Record<string, unknown> => {
      const batch = Object.create(proto) as BatchSelf
      batch._chunk = chunk
      batch._cols = cols
      batch._serial = serial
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

  const makeStagedBatch = (
    state: QueryState,
    arch: Archetype,
    srcChunks: ReadonlyArray<Chunk>,
    srcRows: ReadonlyArray<number>,
    ids: ReadonlyArray<number>,
    serial: number
  ): Record<string, unknown> => {
    const count = ids.length
    const batch: Record<string, unknown> = {}
    const checkSerial = (name: string): void => {
      if (inv.serial !== serial && !world.isRunActive(serial)) Cells.staleRun(name)
    }
    const firstName = state.firstSlotName
    Object.defineProperty(batch, "count", {
      enumerable: true,
      get() {
        checkSerial(firstName)
        return count
      }
    })
    Object.defineProperty(batch, "entities", {
      enumerable: true,
      get() {
        checkSerial(firstName)
        return ids
      }
    })

    const slots = state.slots
    for (let s = 0; s < slots.length; s++) {
      const plan = slots[s]!
      const slotName = plan.slot
      if (plan.mode === "read" || plan.mode === "optional") {
        const ord = plan.ordinal
        const startCol = arch.compStartCol[ord]!
        const compName = world.nameAt(ord)
        if (startCol === -1) {
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              return undefined
            }
          })
        } else if (startCol === -2) {
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              return TAG_COLUMN
            }
          })
        } else if (plan.kind === COMP_SCALAR) {
          let buf: Array<unknown> | Float64Array | undefined
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              if (buf === undefined) {
                if (arch.colRepr[startCol] === REPR_F64) {
                  const f = new Float64Array(count)
                  for (let i = 0; i < count; i++) f[i] = srcChunks[i]!.cols[startCol]![srcRows[i]!] as number
                  buf = f
                } else {
                  const a = new Array<unknown>(count)
                  for (let i = 0; i < count; i++) a[i] = srcChunks[i]!.cols[startCol]![srcRows[i]!]
                  buf = a
                }
              }
              return buf
            }
          })
        } else {
          const fields = plan.fields!
          const structObj: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const colIdx = startCol + f
            let buf: Array<unknown> | Float64Array | undefined
            Object.defineProperty(structObj, fields[f]!, {
              enumerable: true,
              get() {
                checkSerial(compName)
                if (buf === undefined) {
                  if (arch.colRepr[colIdx] === REPR_F64) {
                    const fa = new Float64Array(count)
                    for (let i = 0; i < count; i++) fa[i] = srcChunks[i]!.cols[colIdx]![srcRows[i]!] as number
                    buf = fa
                  } else {
                    const a = new Array<unknown>(count)
                    for (let i = 0; i < count; i++) a[i] = srcChunks[i]!.cols[colIdx]![srcRows[i]!]
                    buf = a
                  }
                }
                return buf
              }
            })
          }
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              return structObj
            }
          })
        }
      } else if (plan.mode === "write") {
        const ord = plan.ordinal
        const startCol = arch.compStartCol[ord]!
        const compName = world.nameAt(ord)

        const bindWritablePhysicalCol = (colIdx: number) => {
          let buf: Array<unknown> | Float64Array | undefined
          let orig: Array<unknown> | Float64Array | undefined
          let registered = false
          const ensure = (): Array<unknown> | Float64Array => {
            if (buf === undefined) {
              if (arch.colRepr[colIdx] === REPR_F64) {
                const fa = new Float64Array(count)
                const oa = new Float64Array(count)
                for (let i = 0; i < count; i++) {
                  const v = srcChunks[i]!.cols[colIdx]![srcRows[i]!] as number
                  fa[i] = v
                  oa[i] = v
                }
                buf = fa
                orig = oa
              } else {
                const a = new Array<unknown>(count)
                const oa = new Array<unknown>(count)
                for (let i = 0; i < count; i++) {
                  const v = srcChunks[i]!.cols[colIdx]![srcRows[i]!]
                  a[i] = v
                  oa[i] = v
                }
                buf = a
                orig = oa
              }
            }
            if (!registered) {
              registered = true
              world.registerDirtyStaging(
                () => {
                  if (buf === undefined || orig === undefined) return
                  for (let i = 0; i < count; i++) {
                    const after = buf[i]
                    if (differs(orig[i], after)) {
                      const ch = srcChunks[i]!
                      const row = srcRows[i]!
                      if (plan.kind === COMP_SCALAR) {
                        world.writeChunkValueInTx(ch, row, ord, after)
                      } else {
                        // Write single field via world.saveChunkColumn / writeChunkValueInTx on full struct or direct physical cell.
                        if (tx.active && ch.colSavedIn[colIdx] !== tx.id) world.saveChunkColumn(ch, colIdx)
                        ;(ch.cols[colIdx] as Array<unknown>)[row] = after
                      }
                      orig[i] = after
                    }
                  }
                  registered = false
                },
                () => {
                  buf = undefined
                  orig = undefined
                  registered = false
                }
              )
            }
            return buf
          }
          return ensure
        }

        if (plan.entityState !== undefined && plan.constructor !== undefined) {
          const ensure = bindWritablePhysicalCol(startCol)
          const stateSlot = Cells.makeEntityStateBatchSlot(
            world,
            () => ensure() as Array<unknown>,
            () => count,
            () => { ensure() },
            () => serial,
            plan.constructor,
            plan.entityState
          )
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              return stateSlot
            }
          })
        } else if (plan.kind === COMP_SCALAR) {
          const ensure = bindWritablePhysicalCol(startCol)
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              return ensure()
            }
          })
        } else if (plan.kind === COMP_STRUCT) {
          const fields = plan.fields!
          const structObj: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const ensure = bindWritablePhysicalCol(startCol + f)
            Object.defineProperty(structObj, fields[f]!, {
              enumerable: true,
              get() {
                checkSerial(compName)
                return ensure()
              }
            })
          }
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              return structObj
            }
          })
        } else {
          Object.defineProperty(batch, slotName, {
            enumerable: true,
            get() {
              checkSerial(compName)
              return TAG_COLUMN
            }
          })
        }
      } else {
        // Relation selection slots (`readRelation`, `optionalRelation`, `readRelated`, `optionalRelated`).
        const rel = plan.relation
        const relName = plan.mode === "readRelated" || plan.mode === "optionalRelated" ? rel.relatedName : rel.name
        let relBuf: Array<unknown> | undefined
        Object.defineProperty(batch, slotName, {
          enumerable: true,
          get() {
            checkSerial(relName)
            if (relBuf === undefined) {
              relBuf = new Array<unknown>(count)
              if (plan.mode === "readRelation" || plan.mode === "optionalRelation") {
                for (let i = 0; i < count; i++) {
                  const t = world.relationTarget(rel, ids[i]!)
                  relBuf[i] = t === undefined ? undefined : world.entityIdOf(t)
                }
              } else {
                for (let i = 0; i < count; i++) {
                  relBuf[i] = relatedOrNone(rel, ids[i]!)
                }
              }
            }
            return relBuf
          }
        })
      }
    }
    return batch
  }

  /** Collects matching rows grouped by archetype (preserving canonical archetype order and ascending id order). */
  const collectFilteredByArch = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> => {
    refreshArchetypes(state)
    const archs = state.matchingArchetypes
    if (archs.length === 0) return []

    // Fast candidate-log path for single lifecycle filter without reverts or relation filters.
    if (state.singleFilter !== undefined && reverts === undefined && !state.hasRelationFilters) {
      const view = world.changedCandidatesView(state.singleFilter.ordinal, since)
      if (view !== undefined) {
        const candCount = view.end - view.start
        if (candCount === 0) return []
        let total = 0
        for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
        if (candCount * 4 < total) {
          const byArch = new Map<Archetype, { chunks: Array<Chunk>; rows: Array<number>; ids: Array<number> }>()
          const seen = new Set<number>()
          const isAdded = state.singleFilter.kind === "added"
          const ord = state.singleFilter.ordinal
          for (let i = view.start; i < view.end; i++) {
            const id = view.ids[i]!
            if (seen.has(id)) continue
            seen.add(id)
            const ch = world.chunkOf(id)
            if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
            const row = world.rowOf(id)
            const pass = isAdded ? world.addedSinceChunk(ch, row, ord, since) : world.changedSinceChunk(ch, row, ord, since)
            if (!pass) continue
            let group = byArch.get(ch.arch)
            if (group === undefined) {
              group = { chunks: [], rows: [], ids: [] }
              byArch.set(ch.arch, group)
            }
            group.chunks.push(ch)
            group.rows.push(row)
            group.ids.push(id)
          }
          if (byArch.size === 0) return []
          const out: Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> = []
          for (let a = 0; a < archs.length; a++) {
            const arch = archs[a]!
            const group = byArch.get(arch)
            if (group === undefined) continue
            // Ensure ascending id order within the archetype group.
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
      }
    }

    const out: Array<{ readonly arch: Archetype; readonly chunks: Array<Chunk>; readonly rows: Array<number>; readonly ids: Array<number> }> = []
    const hasFilters = state.filters.length > 0
    const hasRelFilters = state.hasRelationFilters
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      if (arch.entityCount === 0) continue
      const chunks = arch.chunks
      let gChunks: Array<Chunk> | undefined
      let gRows: Array<number> | undefined
      let gIds: Array<number> | undefined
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
      if (gChunks !== undefined) {
        out.push({ arch, chunks: gChunks, rows: gRows!, ids: gIds! })
      }
    }
    return out
  }

  // --- Public QueryEngine methods ---

  const each = (state: QueryState, since: number, reverts: Reverts | undefined): ReadonlyArray<Record<string, unknown>> => {
    const serial = inv.serial
    if (serial === 0) throw new Error("Query data requires a running system or inspector")

    // Ultra-fast steady-state path: unfiltered direct query, no structural change, depth 1.
    if (state.isDirect && inv.depth === 1) {
      world.flushDirtyStaging()
      if (state.seenStructEpoch !== world.structEpoch()) {
        refreshDirectBatches(state)
      }
      if (state.directBatches.length === 0) return emptyBatches
      state.activeSerial = serial
      return state.directBatches
    }

    world.flushDirtyStaging()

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

    const groups = collectFilteredByArch(state, since, reverts)
    if (groups.length === 0) return emptyBatches
    const batches = new Array<Record<string, unknown>>(groups.length)
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]!
      batches[i] = makeStagedBatch(state, g.arch, g.chunks, g.rows, g.ids, serial)
    }
    return batches
  }

  const count = (state: QueryState, since: number, reverts: Reverts | undefined): number => {
    world.flushDirtyStaging()
    refreshArchetypes(state)
    const archs = state.matchingArchetypes
    if (archs.length === 0) return 0
    if (state.filters.length === 0 && !state.hasRelationFilters) {
      let total = 0
      for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
      return total
    }
    const groups = collectFilteredByArch(state, since, reverts)
    let total = 0
    for (let i = 0; i < groups.length; i++) total += groups[i]!.ids.length
    return total
  }

  const makeMatch = (state: QueryState, id: number, chunk: Chunk, serial: number): { readonly id: number; readonly data: Record<string, unknown> } => {
    const data: Record<string, unknown> = {}
    const slots = state.slots
    const arch = chunk.arch
    for (let s = 0; s < slots.length; s++) {
      const plan = slots[s]!
      switch (plan.mode) {
        case "read":
          data[plan.slot] = Cells.matchReadCell(world, id, plan.ordinal, serial)
          break
        case "optional":
          data[plan.slot] = arch.ordToLocal[plan.ordinal] === -1
            ? undefined
            : Cells.matchReadCell(world, id, plan.ordinal, serial)
          break
        case "write":
          data[plan.slot] = Cells.matchWriteCell(world, id, plan.ordinal, serial, plan.constructor, plan.entityState)
          break
        case "readRelation":
        case "optionalRelation": {
          const target = world.relationTarget(plan.relation, id)
          if (plan.mode === "optionalRelation" && target === undefined) {
            data[plan.slot] = undefined
          } else {
            data[plan.slot] = Cells.matchRelationCell(world, id, serial, plan.relation.name, plan.mode === "readRelation", (eid) => {
              const found = world.relationTarget(plan.relation, eid)
              return found === undefined ? undefined : world.entityIdOf(found)
            })
          }
          break
        }
        case "readRelated":
        case "optionalRelated": {
          const sources = world.relatedSourceIds(plan.relation, id)
          if (plan.mode === "optionalRelated" && sources.length === 0) {
            data[plan.slot] = undefined
          } else {
            data[plan.slot] = Cells.matchRelationCell(world, id, serial, plan.relation.relatedName, plan.mode === "readRelated", (eid) => relatedOrNone(plan.relation, eid))
          }
          break
        }
      }
    }
    return { id: world.entityIdOf(id), data }
  }

  const get = (
    id: number,
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<{ readonly id: number; readonly data: Record<string, unknown> }, Query.Query.LookupError> => {
    world.flushDirtyStaging()
    const chunk = world.chunkOf(id)
    if (chunk === undefined) return Result.failure(Query.missingEntityError(id))
    const row = world.rowOf(id)
    if (!archMatchesMask(state, chunk.arch)) return Result.failure(Query.queryMismatchError(id))
    if (state.hasRelationFilters && !matchesRelations(state, id)) return Result.failure(Query.queryMismatchError(id))
    if (state.filters.length > 0 && !matchesFilters(state, chunk, row, id, since, reverts)) {
      return Result.failure(Query.queryMismatchError(id))
    }
    const serial = inv.serial
    if (serial === 0) throw new Error("Query data requires a running system or inspector")
    return Result.success(makeMatch(state, id, chunk, serial))
  }

  const single = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<{ readonly id: number; readonly data: Record<string, unknown> }, Query.Query.SingleError> => {
    world.flushDirtyStaging()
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
      return Result.success(makeMatch(state, foundChunk!.ids[0]!, foundChunk!, serial))
    }
    const groups = collectFilteredByArch(state, since, reverts)
    let total = 0
    for (let i = 0; i < groups.length; i++) total += groups[i]!.ids.length
    if (total === 0) return Result.failure(Query.noEntitiesError())
    if (total > 1) return Result.failure(Query.multipleEntitiesError(total))
    const g = groups[0]!
    return Result.success(makeMatch(state, g.ids[0]!, g.chunks[0]!, serial))
  }

  const nobody = Object.freeze(Result.success(undefined))

  const singleOptional = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<{ readonly id: number; readonly data: Record<string, unknown> } | undefined, Query.Query.MultipleEntitiesError> => {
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

  const rows = (
    query: AnyQuery,
    since: number,
    reverts: Reverts | undefined
  ): Array<{ readonly id: number; readonly values: Record<string, unknown> }> => {
    world.flushDirtyStaging()
    const state = stateOf(query)
    const out: Array<{ readonly id: number; readonly values: Record<string, unknown> }> = []
    if (state.filters.length === 0 && !state.hasRelationFilters) {
      refreshArchetypes(state)
      const archs = state.matchingArchetypes
      for (let a = 0; a < archs.length; a++) {
        const chunks = archs[a]!.chunks
        for (let ci = 0; ci < chunks.length; ci++) {
          const ch = chunks[ci]!
          const len = ch.len
          const ids = ch.ids
          for (let r = 0; r < len; r++) {
            const id = ids[r]!
            out.push({ id, values: readRowValues(state, ch, r, id) })
          }
        }
      }
      if (archs.length > 1) out.sort((a, b) => a.id - b.id)
      return out
    }
    const groups = collectFilteredByArch(state, since, reverts)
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
      let lastArch: Archetype | undefined
      return (id: number): boolean => {
        const chunk = world.chunkOf(id)
        if (chunk === undefined) return false
        const arch = chunk.arch
        if (arch === lastArch) return true
        if (!archMatchesMask(state, arch)) return false
        lastArch = arch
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

  const bindQuery = (query: AnyQuery) => {
    const state = stateOf(query)
    return {
      each: (since: number, reverts: Reverts | undefined) => each(state, since, reverts),
      count: (since: number, reverts: Reverts | undefined) => count(state, since, reverts),
      get: (id: number, since: number, reverts: Reverts | undefined) => get(id, state, since, reverts),
      single: (since: number, reverts: Reverts | undefined) => single(state, since, reverts),
      singleOptional: (since: number, reverts: Reverts | undefined) => singleOptional(state, since, reverts),
      setRaw: (id: number, slot: string, raw: unknown) => setRaw(id, state, slot, raw)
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
