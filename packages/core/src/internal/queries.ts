/**
 * Core direct archetype batch query engine.
 *
 * Direct queries (no `Query.added`/`changed`/`anyOf` filters and no relation
 * filters/slots) return cached per-chunk `QueryBatch` views directly over the
 * chunk's contiguous columns with zero per-frame allocations.
 *
 * Heavy optional query features live in opt-in modules self-attached on import:
 * - `internal/queryFiltered.ts` (`Query.added`, `Query.changed`, `Query.anyOf`,
 *   `Descriptor.Relation`/`Hierarchy`)
 * - `internal/queryRows.ts` (`Query.rows`)
 * - `internal/queryEntityState.ts` (`Descriptor.EntityState`)
 */
import type { Descriptor } from "../Descriptor.ts"
import * as DescriptorModule from "../Descriptor.ts"
import * as Result from "../Result.ts"
import * as Cells from "./cells.ts"
import { entityStateAttachSymbol, queryFilteredAttachSymbol } from "./featureSymbols.ts"
import type * as Entity from "./modules/Entity.ts"
import * as Query from "./modules/Query.ts"
import type * as Relation from "./modules/Relation.ts"
import type { EntityStateMismatch, EntityStatePlan, EntityStateRuntime } from "./queryEntityState.ts"
import type { Construction } from "./schema.ts"
import { constructionOf } from "./schema.ts"
import type { Archetype, Chunk, World } from "./world.ts"
import {
  COMP_SCALAR,
  COMP_STRUCT,
  COMP_TAG,
  TAG_COLUMN,
  chunkOf as world_chunkOf,
  entityIdOf as world_entityIdOf,
  getChunkId as world_getChunkId,
  getRow as world_getRow,
  isColumnF64 as world_isColumnF64,
  isLive as world_isLive,
  isRunActive as world_isRunActive,
  nameAt as world_nameAt,
  ordinalOf as world_ordinalOf,
  readChunkValue as world_readChunkValue,
  saveChunkColumn as world_saveChunkColumn,
  saveF64Column as world_saveF64Column,
  saveGenericColumn as world_saveGenericColumn,
  writeChunkValueInTx as world_writeChunkValueInTx
} from "./world.ts"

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

export interface EntityStateBinding {
  readonly plan: EntityStatePlan
  readonly runtime: EntityStateRuntime
}

export type SlotPlan =
  | { readonly slot: string; readonly mode: "read"; readonly ordinal: number; readonly kind: number; readonly fields: ReadonlyArray<string> | undefined }
  | { readonly slot: string; readonly mode: "optional"; readonly ordinal: number; readonly kind: number; readonly fields: ReadonlyArray<string> | undefined }
  | {
      readonly slot: string
      readonly mode: "write"
      readonly ordinal: number
      readonly kind: number
      readonly fields: ReadonlyArray<string> | undefined
      readonly constructor: Construction | undefined
      readonly entityState: EntityStateBinding | undefined
    }
  | {
      readonly slot: string
      readonly mode: "readRelation" | "readRelated" | "optionalRelation" | "optionalRelated"
      readonly relation: Relation.Relation.Any
    }

export interface LifecycleFilterPlan {
  readonly kind: "added" | "changed"
  readonly ordinal: number
}

export type FilterPlan = ReadonlyArray<LifecycleFilterPlan>

export interface FilteredGroup {
  readonly arch: Archetype
  readonly chunks: Array<Chunk>
  readonly rows: Array<number>
  readonly ids: Array<number>
}

export interface QueryState {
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
  readonly slotOrdinals: ReadonlyArray<number>
  readonly hasWriteSlots: boolean
  readonly firstSlotName: string
  matchingArchetypes: Array<Archetype>
  seenArchetypeEpoch: number
  directBatches: Array<Record<string, unknown>>
  seenStructEpoch: number
  readonly chunkBatchCache: WeakMap<Chunk, Record<string, unknown>>
  batchFactory: ((chunk: Chunk, cols: Int32Array, serial: number) => Record<string, unknown>) | undefined
  stagedFactory: ((arch: Archetype, srcChunks: ReadonlyArray<Chunk>, srcRows: ReadonlyArray<number>, ids: ReadonlyArray<number>, serial: number, reuseRead: boolean) => Record<string, unknown>) | undefined
  resolvedSerial: number
  resolvedIds: Set<number> | undefined
  nestedResolved: Array<number> | undefined
  readonly archSlotCols: Map<Archetype, Int32Array>
  readonly archRowReaders: Map<Archetype, ReadonlyArray<readonly [string, (ch: Chunk, r: number, id: number) => unknown]>>
  activeSerial: number
  stagedScratchSerial: number
  readonly stagedScratchChunks: Array<Chunk>
  readonly stagedScratchRows: Array<number>
  readonly stagedScratchIds: Array<number>
  readonly stagedScratchReadBufs: Array<Array<unknown> | Float64Array | undefined>
  stagedRunTx: number
  stagedRunSince: number
  stagedRunReverts: Reverts | undefined
  stagedRunResult: ReadonlyArray<Record<string, unknown>>
}

export interface QueryFilteredEngine {
  readonly trackFilters: (query: AnyQuery) => void
  readonly matchesRelations: (state: QueryState, id: number) => boolean
  readonly matchesFilters: (state: QueryState, chunk: Chunk, row: number, id: number, since: number, reverts: Reverts | undefined) => boolean
  readonly relatedOrNone: (relation: Relation.Relation.Any, id: number) => ReadonlyArray<Entity.EntityId<any>> | undefined
  readonly collectFilteredByArch: (state: QueryState, since: number, reverts: Reverts | undefined, useScratch?: boolean) => Array<FilteredGroup>
  readonly eachFiltered: (state: QueryState, since: number, reverts: Reverts | undefined, serial: number) => ReadonlyArray<Record<string, unknown>>
  readonly countFiltered: (state: QueryState, since: number, reverts: Reverts | undefined) => number
  readonly singleFiltered: (state: QueryState, since: number, reverts: Reverts | undefined, serial: number) => Result.Result<number, Query.Query.SingleError>
  readonly flushStagedSlots: (state: QueryState) => void
  readonly flushStagedRow: (ordinal: number, id: number) => void
  readonly refreshStagedRow: (ordinal: number, id: number) => void
  readonly stagedRead: (state: QueryState, id: number, slot: string, k0: string, ord0: number, p0Scalar: boolean, p0Opt: boolean, k1: string, ord1: number, p1Scalar: boolean, p1Opt: boolean) => unknown
  readonly stagedWrite: (state: QueryState, id: number, slot: string, value: unknown, k0: string, ord0: number, p0WriteScalar: boolean) => void
  readonly stagedUpdate: (state: QueryState, id: number, slot: string, fnOrChange: unknown, k0: string, ord0: number, p0WriteScalar: boolean) => unknown
}

export interface QueryEngineContext {
  readonly world: World
  readonly inv: World["invocation"]
  readonly tx: World["transactionState"]
  readonly isDebug: boolean
  readonly stateOf: (query: AnyQuery) => QueryState
  readonly archMatchesMask: (state: QueryState, arch: Archetype) => boolean
  readonly refreshArchetypes: (state: QueryState) => void
  readonly getArchSlotCols: (state: QueryState, arch: Archetype) => Int32Array
  readonly getBatchFactory: (state: QueryState) => (chunk: Chunk, cols: Int32Array, serial: number) => Record<string, unknown>
  readonly recordResolved: (state: QueryState, id: number, serial: number) => void
  readonly readSlot: (state: QueryState, id: number, slotName: string) => unknown
  readonly writeSlot: (state: QueryState, id: number, slotName: string, value: unknown) => void
  readonly updateSlot: (state: QueryState, id: number, slotName: string, fnOrChange: unknown) => unknown
  readonly getFiltered: () => QueryFilteredEngine | undefined
}

export type QueryFilteredAttachFn = (ctx: QueryEngineContext) => QueryFilteredEngine

export interface QueryHandleInternals {
  readonly engine: QueryEngine
  readonly query: AnyQuery
  readonly reader: { readonly since: number; readonly reverts: Reverts | undefined }
}

const unique = <T>(values: ReadonlyArray<T>): ReadonlyArray<T> => [...new Set(values)]
const emptyBatches: ReadonlyArray<Record<string, unknown>> = /*#__PURE__*/ Object.freeze([])

const compareArch = (a: Archetype, b: Archetype): number =>
  a.canonicalNameKey < b.canonicalNameKey ? -1 : a.canonicalNameKey > b.canonicalNameKey ? 1 : 0

const findFilteredAttach = (query: AnyQuery): QueryFilteredAttachFn | undefined => {
  for (let i = 0; i < query.filters.length; i++) {
    const f = query.filters[i] as unknown as Record<symbol, QueryFilteredAttachFn | undefined>
    const fn = f[queryFilteredAttachSymbol]
    if (fn !== undefined) return fn
  }
  const relLists = [query.withRelations, query.withoutRelations, query.withRelated, query.withoutRelated]
  for (let l = 0; l < relLists.length; l++) {
    const list = relLists[l]!
    if (list.length > 0) {
      const fn = (list[0] as unknown as Record<symbol, QueryFilteredAttachFn | undefined>)[queryFilteredAttachSymbol]
      if (fn !== undefined) return fn
    }
  }
  for (const access of Object.values(query.selection)) {
    if (access.mode === "readRelation" || access.mode === "optionalRelation" || access.mode === "readRelated" || access.mode === "optionalRelated") {
      const fn = (access.descriptor as unknown as Record<symbol, QueryFilteredAttachFn | undefined>)[queryFilteredAttachSymbol]
      if (fn !== undefined) return fn
    }
  }
  return undefined
}

export type QueryEngine = ReturnType<typeof makeQueryEngine>

export const makeQueryEngine = (world: World) => {
  const states = new WeakMap<AnyQuery, QueryState>()
  let nextOrdinal = 0
  let filtered: QueryFilteredEngine | undefined
  const inv = world.invocation
  const tx = world.transactionState
  const isDebug = world.freezesValues
  const nobody = Object.freeze(Result.success(undefined))

  let mergeDepth = 0
  const mergeStopped: Array<boolean> = []
  const mergeStops: Array<() => void> = []
  let mergeBatch = new Int32Array(16)
  let mergeRow = new Int32Array(16)
  let mergeId = new Float64Array(16)
  let mergeEntities: Array<ArrayLike<number> | undefined> = new Array(16)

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

  const ensureFiltered = (query: AnyQuery): QueryFilteredEngine | undefined => {
    if (filtered !== undefined) return filtered
    const attach = findFilteredAttach(query)
    if (attach !== undefined) filtered = attach(ctx)
    return filtered
  }

  const registeredOrdinal = (descriptor: Descriptor.Any): number => {
    const ordinal = world_ordinalOf(world, descriptor as never)
    const registered = world.descriptors[ordinal]! as Descriptor.Any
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
    if (query.filters.length === 0) return
    ensureFiltered(query)?.trackFilters(query)
  }

  const compile = (query: AnyQuery): QueryState => {
    const required: Array<number> = query.with.map((descriptor) => world_ordinalOf(world, descriptor))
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
          plan = { slot, mode: "read", ordinal, kind: world.compKinds[ordinal]!, fields: world.compStructFields[ordinal] }
          break
        }
        case "write": {
          const ordinal = registeredOrdinal(access.descriptor)
          required.push(ordinal)
          const esRuntime = (access.descriptor as unknown as Record<symbol, EntityStateRuntime | undefined>)[entityStateAttachSymbol]
          plan = {
            slot,
            mode: "write",
            ordinal,
            kind: world.compKinds[ordinal]!,
            fields: world.compStructFields[ordinal],
            constructor: constructionOf(access.descriptor),
            entityState: esRuntime !== undefined && DescriptorModule.isEntityState(access.descriptor)
              ? { plan: esRuntime.makePlan(access.descriptor.name, access.descriptor.states), runtime: esRuntime }
              : undefined
          }
          break
        }
        case "optional": {
          const ordinal = registeredOrdinal(access.descriptor)
          plan = { slot, mode: "optional", ordinal, kind: world.compKinds[ordinal]!, fields: world.compStructFields[ordinal] }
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
        const ordinal = world_ordinalOf(world, member.descriptor)
        return { kind: member.kind, ordinal }
      })
    )
    if (query.filters.length > 0) ensureFiltered(query)?.trackFilters(query)
    for (let i = 0; i < filters.length; i++) {
      const f = filters[i]!
      if (f.length === 1) required.push(f[0]!.ordinal)
    }

    const uniqueRequired = unique(required)
    const uniqueWithout = unique(query.without.map((descriptor) => world_ordinalOf(world, descriptor)))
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
    if (hasRelationFilters || hasRelationSlots) ensureFiltered(query)
    const simpleMask = reqExtra === undefined && withoutExtra === undefined
    const singleFilter = filters.length === 1 && filters[0]!.length === 1 ? filters[0]![0]! : undefined
    const firstSlot = slots[0]
    const firstSlotName = firstSlot !== undefined
      ? ("relation" in firstSlot ? firstSlot.relation.name : world_nameAt(world, firstSlot.ordinal))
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
    const epoch = world.archetypeEpoch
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
            if (!this._chunk.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(firstName)
            return this._chunk.len
          }
        })
        Object.defineProperty(proto, "entities", {
          enumerable: true,
          get(this: BatchSelf) {
            if (!this._chunk.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(firstName)
            return this._chunk.ids
          }
        })
      } else {
        Object.defineProperty(proto, "count", {
          enumerable: true,
          get(this: BatchSelf) {
            const s = this._serial
            if (!this._chunk.live || (inv.serial !== s && !world_isRunActive(world, s))) Cells.staleRun(firstName)
            return this._chunk.len
          }
        })
        Object.defineProperty(proto, "entities", {
          enumerable: true,
          get(this: BatchSelf) {
            const s = this._serial
            if (!this._chunk.live || (inv.serial !== s && !world_isRunActive(world, s))) Cells.staleRun(firstName)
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
          const compName = world_nameAt(world, ord)
          if (plan.kind === COMP_TAG) {
            if (plan.mode === "read") {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
                  return TAG_COLUMN
                }
              })
            } else {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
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
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                    return this._chunk.cols[this._c0]
                  }
                })
              } else if (direct && slotIdx === 1) {
                Object.defineProperty(proto, slotName, {
                  enumerable: true,
                  get(this: BatchSelf) {
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                    return this._chunk.cols[this._c1]
                  }
                })
              } else {
                Object.defineProperty(proto, slotName, {
                  enumerable: true,
                  get(this: BatchSelf) {
                    const ser = direct ? state.activeSerial : this._serial
                    if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
                    return this._chunk.cols[this._cols[slotIdx]!]
                  }
                })
              }
            } else {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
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
                      if (!this._chunk.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                      return this._chunk.cols[this._startCol + fieldOffset]
                    }
                  : function (this: StructSelf) {
                      const ser = this._serial
                      if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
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
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
                : function (this: BatchSelf) {
                    const ser = this._serial
                    if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
            })
          }
        } else if (plan.mode === "write") {
          const ord = plan.ordinal
          const slotName = plan.slot
          const compName = world_nameAt(world, ord)
          if (plan.entityState !== undefined && plan.constructor !== undefined) {
            const ctor = plan.constructor
            const es = plan.entityState
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get(this: BatchSelf) {
                const ser = direct ? state.activeSerial : this._serial
                const ch = this._chunk
                if (!ch.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
                const colIdx = this._cols[slotIdx]!
                return es.runtime.bindDirect(ch.cols[colIdx] as Array<unknown>, world, ch, colIdx, ser, ctor, es.plan, ch.len)
              }
            })
          } else if (plan.kind === COMP_SCALAR) {
            const saveGeneric = world.debugCtrl === undefined ? world_saveChunkColumn : world_saveGenericColumn
            const saveCol = world_isColumnF64(world, ord) ? world_saveF64Column : saveGeneric
            if (direct && slotIdx === 0) {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ch = this._chunk
                  if (!ch.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                  const colIdx = this._c0
                  if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(world, ch, colIdx)
                  return ch.cols[colIdx]
                }
              })
            } else if (direct && slotIdx === 1) {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ch = this._chunk
                  if (!ch.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                  const colIdx = this._c1
                  if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(world, ch, colIdx)
                  return ch.cols[colIdx]
                }
              })
            } else {
              Object.defineProperty(proto, slotName, {
                enumerable: true,
                get(this: BatchSelf) {
                  const ser = direct ? state.activeSerial : this._serial
                  const ch = this._chunk
                  if (!ch.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
                  const colIdx = this._cols[slotIdx]!
                  if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(world, ch, colIdx)
                  return ch.cols[colIdx]
                }
              })
            }
          } else if (plan.kind === COMP_STRUCT) {
            const fields = plan.fields!
            const sProto: Record<string, unknown> = {}
            const saveGeneric = world.debugCtrl === undefined ? world_saveChunkColumn : world_saveGenericColumn
            for (let f = 0; f < fields.length; f++) {
              const fieldOffset = f
              const saveCol = world_isColumnF64(world, ord, f) ? world_saveF64Column : saveGeneric
              Object.defineProperty(sProto, fields[f]!, {
                enumerable: true,
                get: direct
                  ? function (this: StructSelf) {
                      const ch = this._chunk
                      if (!ch.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                      const colIdx = this._startCol + fieldOffset
                      if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(world, ch, colIdx)
                      return ch.cols[colIdx]
                    }
                  : function (this: StructSelf) {
                      const ser = this._serial
                      const ch = this._chunk
                      if (!ch.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
                      const colIdx = this._startCol + fieldOffset
                      if (tx.active && ch.colSavedIn[colIdx] !== tx.id) saveCol(world, ch, colIdx)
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
                    if (!this._chunk.live || (inv.serial !== state.activeSerial && !world_isRunActive(world, state.activeSerial))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
                : function (this: BatchSelf) {
                    const ser = this._serial
                    if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
                    return this._sub![subIdx]
                  }
            })
          } else {
            Object.defineProperty(proto, slotName, {
              enumerable: true,
              get(this: BatchSelf) {
                const ser = direct ? state.activeSerial : this._serial
                if (!this._chunk.live || (inv.serial !== ser && !world_isRunActive(world, ser))) Cells.staleRun(compName)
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
    const se = world.structEpoch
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

  const each = (state: QueryState, since: number, reverts: Reverts | undefined): ReadonlyArray<Record<string, unknown>> => {
    const serial = inv.serial
    if (serial === 0) throw new Error("Query data requires a running system or inspector")

    if (state.isDirect && inv.depth === 1) {
      if (world.stagedWrites.length > 0) filtered!.flushStagedSlots(state)
      if (state.seenStructEpoch !== world.structEpoch) refreshDirectBatches(state)
      if (state.directBatches.length === 0) return emptyBatches
      state.activeSerial = serial
      return state.directBatches
    }

    if (world.stagedWrites.length > 0) filtered!.flushStagedSlots(state)

    if (state.isDirect) {
      refreshDirectBatches(state)
      if (state.directBatches.length === 0) return emptyBatches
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

    return filtered!.eachFiltered(state, since, reverts, serial)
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
    const depth = mergeDepth
    let stop = mergeStops[depth]
    if (stop === undefined) mergeStops[depth] = stop = () => {
      mergeStopped[depth] = true
    }
    mergeStopped[depth] = false
    const shared = depth === 0
    if (shared && mergeBatch.length < k) {
      let size = mergeBatch.length
      while (size < k) size <<= 1
      mergeBatch = new Int32Array(size)
      mergeRow = new Int32Array(size)
      mergeId = new Float64Array(size)
      mergeEntities = new Array(size)
    }
    const heapBatch = shared ? mergeBatch : new Int32Array(k)
    const heapRow = shared ? mergeRow : new Int32Array(k)
    const heapId = shared ? mergeId : new Float64Array(k)
    const entities = shared ? mergeEntities : new Array<ArrayLike<number> | undefined>(k)
    mergeDepth = depth + 1
    try {
      let size = 0
      let inOrder = true
      let last = -1
      for (let b = 0; b < k; b++) {
        const batch = batches[b]!
        const count = batch.count as number
        if (count === 0) continue
        const ids = batch.entities as ArrayLike<number>
        if (ids[0]! <= last) inOrder = false
        last = ids[count - 1]!
        entities[b] = ids
        heapBatch[size] = b
        heapRow[size] = 0
        heapId[size] = ids[0]!
        size += 1
      }
      if (inOrder) {
        for (let h = 0; h < size; h++) {
          const batch = batches[heapBatch[h]!]!
          const count = batch.count as number
          for (let i = 0; i < count; i++) {
            visit(batch, i, stop)
            if (mergeStopped[depth]) return
          }
        }
        return
      }
      for (let h = (size - 2) >> 1; h >= 0; h--) siftDown(h, size, heapBatch[h]!, heapRow[h]!, heapId[h]!, heapBatch, heapRow, heapId)
      while (size > 0) {
        const b = heapBatch[0]!
        const row = heapRow[0]!
        const batch = batches[b]!
        visit(batch, row, stop)
        if (mergeStopped[depth]) return
        const next = row + 1
        if (next < (batch.count as number)) siftDown(0, size, b, next, entities[b]![next]!, heapBatch, heapRow, heapId)
        else if (--size > 0) siftDown(0, size, heapBatch[size]!, heapRow[size]!, heapId[size]!, heapBatch, heapRow, heapId)
      }
    } finally {
      mergeDepth = depth
      if (shared) for (let b = 0; b < k; b++) mergeEntities[b] = undefined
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
    return filtered!.countFiltered(state, since, reverts)
  }

  const slotDisplayName = (state: QueryState, slotName: string): string => {
    const plan = state.slotByName.get(slotName)
    if (plan === undefined) return slotName
    if ("relation" in plan) return plan.mode === "readRelated" || plan.mode === "optionalRelated" ? plan.relation.relatedName : plan.relation.name
    return world_nameAt(world, plan.ordinal)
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

  const slotChunkOf = (id: number, ordinal: number): Chunk => {
    const chunk = world_chunkOf(world, id)
    if (chunk === undefined) return Cells.staleEntity(world_nameAt(world, ordinal), false)
    if (chunk.arch.ordToLocal[ordinal] === -1) return Cells.staleEntity(world_nameAt(world, ordinal), true)
    return chunk
  }

  const resolveSlotChunk = (id: number, ordinal: number): Chunk => {
    if (world.stagedWrites.length > 0) filtered!.flushStagedRow(ordinal, id)
    return slotChunkOf(id, ordinal)
  }

  const readSlot = (state: QueryState, id: number, slotName: string): unknown => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined) throw new Error(`Unknown query slot: ${slotName}`)
    if (plan.mode === "read" || plan.mode === "write") {
      const chunk = resolveSlotChunk(id, plan.ordinal)
      return world_readChunkValue(world, chunk, world_getRow(world, id), plan.ordinal)
    }
    if (plan.mode === "optional") {
      if (world.stagedWrites.length > 0) filtered!.flushStagedRow(plan.ordinal, id)
      const chunk = world_chunkOf(world, id)
      if (chunk === undefined) return Cells.staleEntity(world_nameAt(world, plan.ordinal), false)
      if (chunk.arch.ordToLocal[plan.ordinal] === -1) return undefined
      return world_readChunkValue(world, chunk, world_getRow(world, id), plan.ordinal)
    }
    if (plan.mode === "readRelation" || plan.mode === "optionalRelation") {
      if (!world_isLive(world, id)) Cells.staleEntity(plan.relation.name, false)
      const target = world.relations!.target(plan.relation, id)
      if (target === undefined) {
        if (plan.mode === "readRelation") Cells.staleEntity(plan.relation.name, true)
        return undefined
      }
      return world_entityIdOf(target)
    }
    if (!world_isLive(world, id)) Cells.staleEntity(plan.relation.relatedName, false)
    const related = filtered!.relatedOrNone(plan.relation, id)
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
    world_writeChunkValueInTx(world, chunk, world_getRow(world, id), plan.ordinal, value)
    if (world.stagedWrites.length > 0) filtered!.refreshStagedRow(plan.ordinal, id)
  }

  const updateSlot = (state: QueryState, id: number, slotName: string, fnOrChange: unknown): unknown => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined || plan.mode !== "write") {
      throw new Error(`update requires a writable slot on this query (got ${slotName})`)
    }
    const chunk = resolveSlotChunk(id, plan.ordinal)
    const row = world_getRow(world, id)
    if (plan.entityState !== undefined) {
      return plan.entityState.runtime.updateSlot(
        world,
        chunk,
        row,
        id,
        plan.ordinal,
        plan.entityState.plan,
        fnOrChange as { readonly state: string; readonly data: (current: object) => object }
      )
    }
    const current = world_readChunkValue(world, chunk, row, plan.ordinal)
    const next = (fnOrChange as (cur: unknown) => unknown)(current)
    world_writeChunkValueInTx(world, chunk, row, plan.ordinal, next)
    if (world.stagedWrites.length > 0) filtered!.refreshStagedRow(plan.ordinal, id)
    return undefined
  }

  const transitionSlot = (
    state: QueryState,
    id: number,
    slotName: string,
    move: { readonly from: string; readonly to: string; readonly data?: object }
  ): Result.Result<void, EntityStateMismatch> => {
    checkResolved(state, id, slotName)
    const plan = state.slotByName.get(slotName)
    if (plan === undefined || plan.mode !== "write" || plan.entityState === undefined) {
      throw new Error(`transition requires a writable EntityState slot on this query (got ${slotName})`)
    }
    const chunk = resolveSlotChunk(id, plan.ordinal)
    const row = world_getRow(world, id)
    return plan.entityState.runtime.transitionSlot(world, chunk, row, id, plan.ordinal, plan.entityState.plan, move)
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
    const current = world_readChunkValue(world, chunk, world_getRow(world, id), plan.ordinal)
    return Cells.validateAndWriteRaw(world, id, plan.ordinal, plan.constructor, fn(current))
  }

  const get = (
    id: number,
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<number, Query.Query.LookupError> => {
    const chunk = world_chunkOf(world, id)
    if (chunk === undefined) return Result.failure(Query.missingEntityError(id))
    if (!archMatchesMask(state, chunk.arch)) return Result.failure(Query.queryMismatchError(id))
    if (state.hasRelationFilters && !filtered!.matchesRelations(state, id)) return Result.failure(Query.queryMismatchError(id))
    if (state.filters.length > 0 && !filtered!.matchesFilters(state, chunk, world_getRow(world, id), id, since, reverts)) {
      return Result.failure(Query.queryMismatchError(id))
    }
    const serial = inv.serial
    if (serial === 0) throw new Error("Query data requires a running system or inspector")
    const eid = world_entityIdOf(id)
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
      const found = findSingleChunk(state)
      if (typeof found === "number") return failSingleCount(found)
      const eid = world_entityIdOf(found.ids[0]!)
      recordResolved(state, eid, serial)
      return Result.success(eid)
    }
    return filtered!.singleFiltered(state, since, reverts, serial)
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

  const matchesQueryStructure = (query: AnyQuery, id: number): boolean => {
    const chunk = world_chunkOf(world, id)
    if (chunk === undefined) return false
    const state = stateOf(query)
    if (!archMatchesMask(state, chunk.arch)) return false
    if (state.hasRelationFilters && !filtered!.matchesRelations(state, id)) return false
    return true
  }

  const bindMatcher = (query: AnyQuery): ((id: number) => boolean) => {
    const state = stateOf(query)
    if (!state.hasRelationFilters) {
      let lastChunkId = -1
      let lastStructEpoch = -1
      let lastArch: Archetype | undefined
      return (id: number): boolean => {
        const cid = world_getChunkId(world, id)
        if (cid < 0) return false
        const se = world.structEpoch
        if (cid === lastChunkId && se === lastStructEpoch) return true
        const chunk = world_chunkOf(world, id)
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
      const chunk = world_chunkOf(world, id)
      if (chunk === undefined) return false
      if (!archMatchesMask(state, chunk.arch)) return false
      return filtered!.matchesRelations(state, id)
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

    const slowRead = (id: number, slot: string): unknown =>
      world.stagedWrites.length > 0
        ? filtered!.stagedRead(state, id, slot, k0, ord0, p0Scalar, p0Opt, k1, ord1, p1Scalar, p1Opt)
        : readSlot(state, id, slot)

    const fastRead = (id: number, slot: string): unknown => {
      if (inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial && world.stagedWrites.length === 0) {
        if (slot === k0 && p0Scalar) {
          const ch = world_chunkOf(world, id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord0]!
            if (colIdx >= 0) return ch.cols[colIdx]![world_getRow(world, id)]
            if (p0Opt) return undefined
          }
        } else if (slot === k1 && p1Scalar) {
          const ch = world_chunkOf(world, id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord1]!
            if (colIdx >= 0) return ch.cols[colIdx]![world_getRow(world, id)]
            if (p1Opt) return undefined
          }
        }
      }
      return slowRead(id, slot)
    }

    const slowWrite = (id: number, slot: string, value: unknown): void => {
      if (world.stagedWrites.length > 0) {
        filtered!.stagedWrite(state, id, slot, value, k0, ord0, p0WriteScalar)
        return
      }
      writeSlot(state, id, slot, value)
    }

    const fastWrite = (id: number, slot: string, value: unknown): void => {
      if (inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial && world.stagedWrites.length === 0) {
        if (slot === k0 && p0WriteScalar) {
          const ch = world_chunkOf(world, id)
          if (ch !== undefined && ch.arch.ordToLocal[ord0] !== -1) {
            world_writeChunkValueInTx(world, ch, world_getRow(world, id), ord0, value)
            return
          }
        }
      }
      slowWrite(id, slot, value)
    }

    const slowUpdate = (id: number, slot: string, fnOrChange: unknown): unknown =>
      world.stagedWrites.length > 0
        ? filtered!.stagedUpdate(state, id, slot, fnOrChange, k0, ord0, p0WriteScalar)
        : updateSlot(state, id, slot, fnOrChange)

    const fastUpdate = (id: number, slot: string, fnOrChange: unknown): unknown => {
      if (inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial && world.stagedWrites.length === 0) {
        if (slot === k0 && p0WriteScalar) {
          const ch = world_chunkOf(world, id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord0]!
            if (colIdx >= 0) {
              const row = world_getRow(world, id)
              const cur = ch.cols[colIdx]![row]
              const next = (fnOrChange as (v: unknown) => unknown)(cur)
              world_writeChunkValueInTx(world, ch, row, ord0, next)
              return undefined
            }
          }
        }
      }
      return slowUpdate(id, slot, fnOrChange)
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
        const chunk = world_chunkOf(world, id)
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

  const ctx: QueryEngineContext = {
    world,
    inv,
    tx,
    isDebug,
    stateOf,
    archMatchesMask,
    refreshArchetypes,
    getArchSlotCols,
    getBatchFactory,
    recordResolved,
    readSlot,
    writeSlot,
    updateSlot,
    getFiltered: () => filtered
  }

  return {
    ctx,
    bindQuery,
    bindMatcher,
    trackFilters,
    matchesQueryStructure
  }
}
