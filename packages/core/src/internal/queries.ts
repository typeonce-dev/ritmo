/**
 * Query execution: entity caching, slot accessors, and entity lookup.
 *
 * Each query spec gets one compiled state per world. The state caches the
 * ordered list of its entities' records and is recomputed only when a component
 * or relation it depends on changed membership. A query hands out one accessor
 * per slot per invocation. Iteration allocates no objects per entity.
 *
 * Lifecycle filters (`added`, `changed`) are evaluated per call against the
 * reading system's previous-run tick (`since`), starting from the smaller of
 * the world's change log and the cached base entity set.
 *
 * Entities are always returned in ascending entity id order, which is spawn
 * order, so iteration is deterministic.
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
import type { EntityRecord, Page, World } from "./world.ts"
import { ABSENT, beforeValuesOf, emptyNumbers, emptyTicks, PAGE_BITS, PAGE_MASK, PAGE_SIZE } from "./world.ts"

type AnyQuery = Query.Query.Any<any>

/**
 * What a rewind changed for one reader that did not rewind, per component
 * ordinal: the entities whose component it should see as added, and as
 * changed, on top of what their change ticks say, and those whose component
 * it had seen before the rewind took it away, which it never sees as added
 * again. Only entities that hold the component when the reader runs count.
 */
export interface Reverts {
  readonly added: Map<number, Set<number>>
  readonly changed: Map<number, Set<number>>
  readonly seen: Map<number, Set<number>>
}

type SlotPlan =
  | { readonly slot: string; readonly mode: "read"; readonly ordinal: number }
  | { readonly slot: string; readonly mode: "optional"; readonly ordinal: number }
  | {
      readonly slot: string
      readonly mode: "write"
      readonly ordinal: number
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

/** A query filter: one lifecycle filter, or `anyOf` several (passes when one does). */
type FilterPlan = ReadonlyArray<LifecycleFilterPlan>

type RowBuilder = (entities: ReadonlyArray<EntityRecord>) => Array<{ readonly id: number; readonly values: Record<string, unknown> }>

/**
 * Shared structural match cache for queries with identical component
 * `(required, without)` masks and no relation filters: multiple systems
 * querying the same shape refresh and store one id-ordered array instead of
 * duplicating work per system.
 */
interface StructuralCache {
  readonly required: ReadonlyArray<number>
  readonly without: ReadonlyArray<number>
  readonly reqMask0: number
  readonly withoutMask0: number
  readonly reqExtra: ReadonlyArray<number> | undefined
  readonly withoutExtra: ReadonlyArray<number> | undefined
  readonly simpleMask: boolean
  readonly pureSingleOrdinal: number
  readonly hasRelations: boolean
  readonly withRelations: ReadonlyArray<Relation.Relation.Any>
  readonly withoutRelations: ReadonlyArray<Relation.Relation.Any>
  readonly withRelated: ReadonlyArray<Relation.Relation.Any>
  readonly withoutRelated: ReadonlyArray<Relation.Relation.Any>
  readonly componentDeps: ReadonlyArray<number>
  readonly relationDeps: ReadonlyArray<symbol>
  readonly componentSeen: Array<number>
  readonly relationSeen: Array<number>
  entitiesSeen: number
  records: ReadonlyArray<EntityRecord>
  built: boolean
  /** At most one covered change interval per shared structural shape. */
  recent?: {
    readonly key: string
    readonly ranges: Float64Array
    timeline: number
    members: ReadonlyArray<EntityRecord>
    result: ReadonlyArray<EntityRecord>
  }
}

interface QueryState {
  readonly ordinal: number
  readonly cache: StructuralCache
  readonly filters: ReadonlyArray<FilterPlan>
  readonly filterKey: string
  readonly filterDeps: ReadonlyArray<number>
  readonly singleFilter: LifecycleFilterPlan | undefined
  readonly singleFilterRequired: boolean
  readonly slots: ReadonlyArray<SlotPlan>
  /** Nested inspections have independent leases. */
  handout: Cells.Stamp | undefined
  serial: number
  makeData: (() => Record<string, unknown>) | undefined
  data: Record<string, unknown> | undefined
  nested: Record<string, unknown> | undefined
  rowBuilder: RowBuilder | undefined
}

const unique = <T>(values: ReadonlyArray<T>): ReadonlyArray<T> => [...new Set(values)]

const emptyRecords: ReadonlyArray<EntityRecord> = []

// One ordered write pass logs each ID once. Only multiple passes, backward
// edits and overlapping filters can require a set to deduplicate candidates.
const candidateSet = (ids: ReadonlyArray<number>, start: number, end: number): Set<number> | undefined => {
  for (let i = start + 1; i < end; i++) {
    if (ids[i]! <= ids[i - 1]!) return new Set()
  }
  return undefined
}

type Transform = (current: unknown, input: unknown) => unknown

// A full page can compute directly into its undo buffer, keeping the old
// column as history. Once any slot has borrowed storage in this invocation
// its cached array must stay live, so copy the original and write in place.
const accumulate = (out: Page, input: Page, scale: number, borrowed: boolean): void => {
  const x = out.numbers
  const y = input.numbers
  const next = borrowed ? x : out.beforeNumbers!
  if (borrowed) out.beforeNumbers!.set(x)
  out.saved.fill(0xffffffff)
  for (let i = 0; i < PAGE_SIZE; i++) next[i] = x[i]! + y[i]! * scale
  if (!borrowed) {
    out.beforeNumbers = x
    out.numbers = next
  }
}

// Both pages are completely covered, in slot order. Take the undo copy before
// entering user code. Even a nested write to a later slot sees its original
// already saved. A callback changing the representation resumes via normal
// accessors at the first unfinished slot. A complemented index means the
// callback already ran there, so write its pending result exactly once.
//
// A single call site sees unrelated closures even for two axes of one
// system. Partition feedback by destination ordinal so engines can inline
// common callbacks. Collisions only affect speed. Always call the supplied
// closure, including when it captures a different value on every tick.
// Keep the switch: Vite folds a chain of identical ternaries to one call.
const transformNumbers = (out: Page, input: Page, change: Transform, pending: { value: unknown }): number => {
  const lane = out.ordinal & 3
  const x = out.numbers
  out.beforeNumbers!.set(x)
  out.saved.fill(0xffffffff)
  for (let i = 0; i < PAGE_SIZE; i++) {
    const a = x[i]
    // The target is already journaled. A nested scaled transform can
    // swap the input's storage, though, so resolve it on every row.
    const b = input.numbers[i]
    let next: unknown
    switch (lane) {
      case 0: next = change(a, b); break
      case 1: next = change(a, b); break
      case 2: next = change(a, b); break
      default: next = change(a, b)
    }
    if (typeof next !== "number" || !out.numericOnly) {
      pending.value = next
      return ~i
    }
    x[i] = next
    if (!input.numericOnly) return i + 1
  }
  return PAGE_SIZE
}

const transformObjects = (out: Page, input: Page, change: Transform, pending: { value: unknown }): number => {
  const x = out.values
  const y = input.values
  const before = beforeValuesOf(out)
  for (let i = 0; i < PAGE_SIZE; i++) before[i] = x[i]
  out.savedObjects = true
  out.saved.fill(0xffffffff)
  for (let i = 0; i < PAGE_SIZE; i++) {
    const next = change(x[i], y[i])
    if (typeof next === "number" || out.numbers !== emptyNumbers) {
      pending.value = next
      return ~i
    }
    x[i] = next
    if (input.numbers !== emptyNumbers) return i + 1
  }
  return PAGE_SIZE
}

interface TransformWriter extends GetterSlot {
  set(entity: EntityRecord, value: unknown): void
}

interface GetterSlot {
  get(record: EntityRecord): unknown
}

const makeRowBuilder = (slots: ReadonlyArray<SlotPlan>, made: Record<string, unknown>): RowBuilder => {
  const count = slots.length
  if (count === 0) {
    return (entities) => {
      const len = entities.length
      const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(len)
      for (let i = 0; i < len; i++) out[i] = { id: entities[i]!.id, values: {} }
      return out
    }
  }
  if (count === 1) {
    const k0 = slots[0]!.slot
    const s0 = made[k0] as GetterSlot
    return (entities) => {
      const len = entities.length
      const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(len)
      for (let i = 0; i < len; i++) {
        const e = entities[i]!
        const v: Record<string, unknown> = {}
        v[k0] = s0.get(e)
        out[i] = { id: e.id, values: v }
      }
      return out
    }
  }
  if (count === 2) {
    const k0 = slots[0]!.slot
    const k1 = slots[1]!.slot
    const s0 = made[k0] as GetterSlot
    const s1 = made[k1] as GetterSlot
    return (entities) => {
      const len = entities.length
      const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(len)
      for (let i = 0; i < len; i++) {
        const e = entities[i]!
        const v: Record<string, unknown> = {}
        v[k0] = s0.get(e)
        v[k1] = s1.get(e)
        out[i] = { id: e.id, values: v }
      }
      return out
    }
  }
  if (count === 3) {
    const k0 = slots[0]!.slot
    const k1 = slots[1]!.slot
    const k2 = slots[2]!.slot
    const s0 = made[k0] as GetterSlot
    const s1 = made[k1] as GetterSlot
    const s2 = made[k2] as GetterSlot
    return (entities) => {
      const len = entities.length
      const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(len)
      for (let i = 0; i < len; i++) {
        const e = entities[i]!
        const v: Record<string, unknown> = {}
        v[k0] = s0.get(e)
        v[k1] = s1.get(e)
        v[k2] = s2.get(e)
        out[i] = { id: e.id, values: v }
      }
      return out
    }
  }
  if (count === 4) {
    const k0 = slots[0]!.slot
    const k1 = slots[1]!.slot
    const k2 = slots[2]!.slot
    const k3 = slots[3]!.slot
    const s0 = made[k0] as GetterSlot
    const s1 = made[k1] as GetterSlot
    const s2 = made[k2] as GetterSlot
    const s3 = made[k3] as GetterSlot
    return (entities) => {
      const len = entities.length
      const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(len)
      for (let i = 0; i < len; i++) {
        const e = entities[i]!
        const v: Record<string, unknown> = {}
        v[k0] = s0.get(e)
        v[k1] = s1.get(e)
        v[k2] = s2.get(e)
        v[k3] = s3.get(e)
        out[i] = { id: e.id, values: v }
      }
      return out
    }
  }
  const names = slots.map((plan) => plan.slot)
  const getters = names.map((name) => made[name] as GetterSlot)
  return (entities) => {
    const len = entities.length
    const out = new Array<{ readonly id: number; readonly values: Record<string, unknown> }>(len)
    for (let i = 0; i < len; i++) {
      const e = entities[i]!
      const v: Record<string, unknown> = {}
      for (let s = 0; s < count; s++) v[names[s]!] = getters[s]!.get(e)
      out[i] = { id: e.id, values: v }
    }
    return out
  }
}

export type QueryEngine = ReturnType<typeof makeQueryEngine>

export const makeQueryEngine = (world: World) => {
  const states = new WeakMap<AnyQuery, QueryState>()
  const structuralCaches = new Map<string, StructuralCache>()
  let nextOrdinal = 0

  /**
   * The ordinal of a selected component, checking that the descriptor the
   * query names behaves like the one the schema registers under that name:
   * identity is (kind, name), so a look-alike built elsewhere must not add
   * or drop behaviour (entity-state transitions, a constructor, immutability,
   * transience) the schema does not declare.
   */
  const registeredOrdinal = (descriptor: Descriptor.Any): number => {
    const ordinal = world.ordinalOf(descriptor as never)
    const registered = world.descriptorAt(ordinal) as Descriptor.Any
    if (registered === descriptor) return ordinal
    const traits = (candidate: Descriptor.Any) => [
      DescriptorModule.isEntityState(candidate as never) ? "an entity state" : undefined,
      DescriptorModule.hasConstructor(candidate) ? "constructed" : undefined,
      DescriptorModule.isImmutable(candidate) ? "immutable" : undefined,
      DescriptorModule.isTransient(candidate) ? "transient" : undefined
    ].filter((trait) => trait !== undefined).join(", ")
    const expected = traits(registered)
    const actual = traits(descriptor)
    if (expected !== actual) {
      throw new Error(`${descriptor.name} is ${expected} in this schema, but this query names a descriptor that is ${actual}: use the descriptor the schema registers`)
    }
    return ordinal
  }

  /** Eagerly enables change tracking for any lifecycle filters declared on `query`. */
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

    for (const [slot, access] of Object.entries(query.selection)) {
      switch (access.mode) {
        case "read":
        case "write": {
          const ordinal = registeredOrdinal(access.descriptor)
          required.push(ordinal)
          if (access.mode === "write") {
            slots.push({
              slot,
              mode: "write",
              ordinal,
              constructor: constructionOf(access.descriptor),
              entityState: DescriptorModule.isEntityState(access.descriptor) ? Cells.entityStatePlan(access.descriptor.name, access.descriptor.states) : undefined
            })
          } else {
            slots.push({ slot, mode: "read", ordinal })
          }
          break
        }
        case "optional":
          slots.push({ slot, mode: "optional", ordinal: registeredOrdinal(access.descriptor) })
          break
        case "readRelation":
          withRelations.push(access.descriptor)
          slots.push({ slot, mode: access.mode, relation: access.descriptor })
          break
        case "readRelated":
          withRelated.push(access.descriptor)
          slots.push({ slot, mode: access.mode, relation: access.descriptor })
          break
        case "optionalRelation":
        case "optionalRelated":
          slots.push({ slot, mode: access.mode, relation: access.descriptor })
          break
      }
    }

    const uniqueRequired = unique(required)
    const uniqueWithout = unique(query.without.map((descriptor) => world.ordinalOf(descriptor)))
    const uniqueWithRelations = unique(withRelations)
    const uniqueWithRelated = unique(withRelated)
    const componentDeps = unique([...uniqueRequired, ...uniqueWithout])
    for (let i = 0; i < componentDeps.length; i++) {
      world.subscribeMembership(componentDeps[i]!)
    }

    const relationDeps = unique([
      ...uniqueWithRelations,
      ...query.withoutRelations,
      ...uniqueWithRelated,
      ...query.withoutRelated
    ].map((relation) => relation.key))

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

    const hasRelations =
      uniqueWithRelations.length + query.withoutRelations.length + uniqueWithRelated.length + query.withoutRelated.length > 0
    const simpleMask = !hasRelations && reqExtra === undefined && withoutExtra === undefined
    const pureSingleOrdinal =
      simpleMask && uniqueRequired.length === 1 && uniqueWithout.length === 0 ? uniqueRequired[0]! : -1

    const filters = query.filters.map((filter) =>
      (filter.kind === "anyOf" ? filter.filters : [filter]).map((member) => {
        const ordinal = world.ordinalOf(member.descriptor)
        world.trackChanges(ordinal)
        return { kind: member.kind, ordinal }
      })
    )
    const singleFilter = filters.length === 1 && filters[0]!.length === 1 ? filters[0]![0]! : undefined
    const singleFilterRequired = singleFilter !== undefined && uniqueRequired.includes(singleFilter.ordinal)

    let cache: StructuralCache
    if (!hasRelations) {
      const key = simpleMask
        ? `${reqMask0}|${withoutMask0}`
        : `${reqMask0}|${withoutMask0}|${reqExtra?.join(",") ?? ""}|${withoutExtra?.join(",") ?? ""}`
      const existing = structuralCaches.get(key)
      if (existing !== undefined) {
        cache = existing
      } else {
        cache = {
          required: uniqueRequired,
          without: uniqueWithout,
          reqMask0,
          withoutMask0,
          reqExtra,
          withoutExtra,
          simpleMask,
          pureSingleOrdinal,
          hasRelations: false,
          withRelations: uniqueWithRelations,
          withoutRelations: query.withoutRelations,
          withRelated: uniqueWithRelated,
          withoutRelated: query.withoutRelated,
          componentDeps,
          relationDeps,
          componentSeen: componentDeps.map(() => -1),
          relationSeen: relationDeps.map(() => -1),
          entitiesSeen: -1,
          records: emptyRecords,
          built: false
        }
        structuralCaches.set(key, cache)
      }
    } else {
      cache = {
        required: uniqueRequired,
        without: uniqueWithout,
        reqMask0,
        withoutMask0,
        reqExtra,
        withoutExtra,
        simpleMask,
        pureSingleOrdinal,
        hasRelations: true,
        withRelations: uniqueWithRelations,
        withoutRelations: query.withoutRelations,
        withRelated: uniqueWithRelated,
        withoutRelated: query.withoutRelated,
        componentDeps,
        relationDeps,
        componentSeen: componentDeps.map(() => -1),
        relationSeen: relationDeps.map(() => -1),
        entitiesSeen: -1,
        records: emptyRecords,
        built: false
      }
    }

    return {
      ordinal: nextOrdinal++,
      cache,
      filters,
      filterKey: filters.length === 0 ? "" : JSON.stringify(filters),
      filterDeps: unique(filters.flat().map((f) => f.ordinal)),
      singleFilter,
      singleFilterRequired,
      slots,
      handout: undefined,
      serial: 0,
      makeData: undefined,
      data: undefined,
      nested: undefined,
      rowBuilder: undefined
    }
  }

  const stateOf = (query: AnyQuery): QueryState => {
    let state = states.get(query)
    if (!state) {
      state = compile(query)
      states.set(query, state)
    }
    return state
  }

  /**
   * Structural match: components and relations, without lifecycle filters.
   * Fast path checks ordinals 0..31 with a single bitwise AND/zero check.
   */
  const matchesStructure = (cache: StructuralCache, record: EntityRecord): boolean => {
    const mask = record.heldMask
    if ((mask & cache.reqMask0) !== cache.reqMask0 || (mask & cache.withoutMask0) !== 0) return false
    if (cache.simpleMask) return true
    const reqExtra = cache.reqExtra
    if (reqExtra !== undefined) {
      const extra = record.heldExtra
      if (extra === undefined || extra.length < reqExtra.length) return false
      for (let w = 0; w < reqExtra.length; w++) {
        const need = reqExtra[w]!
        if ((extra[w]! & need) !== need) return false
      }
    }
    const withoutExtra = cache.withoutExtra
    if (withoutExtra !== undefined) {
      const extra = record.heldExtra
      if (extra !== undefined) {
        const len = Math.min(withoutExtra.length, extra.length)
        for (let w = 0; w < len; w++) {
          if ((extra[w]! & withoutExtra[w]!) !== 0) return false
        }
      }
    }
    if (!cache.hasRelations) return true
    for (const relation of cache.withRelations) {
      if (world.relationTarget(relation, record.id) === undefined) return false
    }
    for (const relation of cache.withoutRelations) {
      if (world.relationTarget(relation, record.id) !== undefined) return false
    }
    for (const relation of cache.withRelated) {
      if (world.relatedSourceIds(relation, record.id).length === 0) return false
    }
    for (const relation of cache.withoutRelated) {
      if (world.relatedSourceIds(relation, record.id).length > 0) return false
    }
    return true
  }

  /**
   * Whether a filter member matches for a reader with changes from a rewind,
   * given whether the change ticks say it does (`ticked`). A component the
   * reader had seen before a rewind took it away is not added when it is
   * brought back.
   */
  const reverted = (reverts: Reverts, member: LifecycleFilterPlan, record: EntityRecord, ticked: boolean): boolean => {
    if (member.kind === "added" && reverts.seen.get(member.ordinal)?.has(record.id) === true) return false
    return ticked || ((member.kind === "added" ? reverts.added : reverts.changed).get(member.ordinal)?.has(record.id) === true
      && world.has(record, member.ordinal))
  }

  const matchesFilters = (state: QueryState, record: EntityRecord, since: number, reverts: Reverts | undefined): boolean => {
    for (const filter of state.filters) {
      let matched = false
      for (const member of filter) {
        matched = member.kind === "added"
          ? world.addedSince(record, member.ordinal, since)
          : world.changedSince(record, member.ordinal, since)
        if (reverts !== undefined) matched = reverted(reverts, member, record, matched)
        if (matched) break
      }
      if (!matched) return false
    }
    return true
  }

  const relatedIds = (relation: Relation.Relation.Any, id: number): ReadonlyArray<Entity.EntityId<any, any>> =>
    world.relatedSourceIds(relation, id).map(world.entityIdOf)

  /** The ids related to `id` through a relation, or `undefined` when there are none. */
  const relatedOrNone = (relation: Relation.Relation.Any, id: number): ReadonlyArray<Entity.EntityId<any, any>> | undefined => {
    const ids = relatedIds(relation, id)
    return ids.length === 0 ? undefined : ids
  }

  /** The accessor of a slot. `numeric` picks the class that sees numbers. */
  const makeAccessor = (plan: SlotPlan, stamp: Cells.Stamp, numeric: boolean): unknown => {
    switch (plan.mode) {
      case "read":
        return Cells.readAccessor(world, plan.ordinal, stamp, numeric)
      case "write":
        return Cells.writeAccessor(world, plan.ordinal, stamp, numeric, plan.constructor, plan.entityState)
      case "optional":
        return Cells.optionalAccessor(world, plan.ordinal, stamp)
      case "readRelation":
      case "optionalRelation": {
        const target = (id: number) => {
          const found = world.relationTarget(plan.relation, id)
          return found === undefined ? undefined : world.entityIdOf(found)
        }
        return Cells.relationAccessor(stamp, plan.relation.name, plan.mode === "readRelation", target)
      }
      case "readRelated":
      case "optionalRelated":
        return Cells.relationAccessor(stamp, plan.relation.relatedName, plan.mode === "readRelated", (id) => relatedOrNone(plan.relation, id))
    }
  }

  const isStale = (cache: StructuralCache): boolean => {
    if (!cache.built) return true
    if (cache.required.length === 0 && cache.entitiesSeen !== world.entitiesVersion()) return true
    const componentDeps = cache.componentDeps
    for (let index = 0; index < componentDeps.length; index++) {
      if (cache.componentSeen[index] !== world.componentVersion(componentDeps[index]!)) return true
    }
    const relationDeps = cache.relationDeps
    for (let index = 0; index < relationDeps.length; index++) {
      if (cache.relationSeen[index] !== world.relationVersion(relationDeps[index]!)) return true
    }
    return false
  }

  const byId = (left: EntityRecord, right: EntityRecord): number => left.id - right.id

  const markSeen = (cache: StructuralCache): void => {
    cache.entitiesSeen = world.entitiesVersion()
    const cDeps = cache.componentDeps
    const cSeen = cache.componentSeen
    for (let index = 0; index < cDeps.length; index++) {
      cSeen[index] = world.componentVersion(cDeps[index]!)
    }
    const rDeps = cache.relationDeps
    const rSeen = cache.relationSeen
    for (let index = 0; index < rDeps.length; index++) {
      rSeen[index] = world.relationVersion(rDeps[index]!)
    }
  }

  const indexOf = (records: ReadonlyArray<EntityRecord>, id: number): number => {
    let low = 0
    let high = records.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (records[middle]!.id < id) low = middle + 1
      else high = middle
    }
    return low
  }

  /**
   * Records whose membership in one of the query's components changed since
   * the cache was built, or `undefined` when an incremental update is not
   * possible or not worth it.
   */
  const affectedRecords = (cache: StructuralCache): Array<EntityRecord> | undefined => {
    if (!cache.built || cache.required.length === 0) return undefined
    const rDeps = cache.relationDeps
    for (let index = 0; index < rDeps.length; index++) {
      if (cache.relationSeen[index] !== world.relationVersion(rDeps[index]!)) return undefined
    }
    const affected: Array<EntityRecord> = []
    const limit = cache.records.length >>> 2
    const cDeps = cache.componentDeps
    for (let index = 0; index < cDeps.length; index++) {
      if (!world.collectMembershipChanges(cDeps[index]!, cache.componentSeen[index]!, affected, limit)) return undefined
    }
    return affected
  }

  /**
   * Applies membership changes to the cached, id-ordered entity set. A new
   * array is built so arrays handed out earlier never change.
   */
  const refreshIncrementally = (cache: StructuralCache, affected: Array<EntityRecord>): void => {
    if (affected.length === 0) return
    const old = cache.records
    if (affected.length === 1) {
      const record = affected[0]!
      const index = indexOf(old, record.id)
      const present = old[index] === record
      const belongs = record.block.live && matchesStructure(cache, record)
      if (present === belongs) return
      const next = old.slice()
      if (belongs) next.splice(index, 0, record)
      else next.splice(index, 1)
      cache.records = next
      return
    }

    // Merge in logical order. Multiple components can report the same
    // record. Resolve an ID once against its final occupant, including a
    // replacement on a different checkpoint branch.
    // Ordered despawns followed by fresh spawns already form a sorted run.
    for (let i = 1; i < affected.length; i++) {
      if (affected[i - 1]!.id > affected[i]!.id) {
        affected.sort(byId)
        break
      }
    }
    let from = indexOf(old, affected[0]!.id)
    const next = new Array<EntityRecord>(cache.pureSingleOrdinal === -1 ? old.length + affected.length : world.memberCount(cache.pureSingleOrdinal))
    let to = 0
    while (to < from) {
      next[to] = old[to]!
      to++
    }
    for (let i = 0; i < affected.length;) {
      const id = affected[i++]!.id
      while (i < affected.length && affected[i]!.id === id) i++
      while (from < old.length && old[from]!.id < id) next[to++] = old[from++]!
      if (from < old.length && old[from]!.id === id) from++
      const record = world.recordAt(id)
      if (record !== undefined && matchesStructure(cache, record)) next[to++] = record
    }
    while (from < old.length) next[to++] = old[from++]!
    next.length = to
    cache.records = next
  }

  const refresh = (cache: StructuralCache): void => {
    if (!isStale(cache)) return

    const affected = affectedRecords(cache)
    if (affected !== undefined) {
      refreshIncrementally(cache, affected)
      markSeen(cache)
      return
    }

    const records: Array<EntityRecord> = []
    const required = cache.required
    if (required.length === 0) {
      world.forEachRecord((record) => {
        if (matchesStructure(cache, record)) records.push(record)
      })
    } else if (cache.pureSingleOrdinal !== -1) {
      // Every member of this single ordinal matches unconditionally, already in id order.
      world.forEachMember(cache.pureSingleOrdinal, (record) => {
        records.push(record)
      })
    } else {
      let bestOrdinal = required[0]!
      let bestCount = world.memberCount(bestOrdinal)
      for (let i = 1; i < required.length; i++) {
        const ordinal = required[i]!
        const count = world.memberCount(ordinal)
        if (count < bestCount) {
          bestCount = count
          bestOrdinal = ordinal
        }
      }
      if (bestCount > 0) {
        if (cache.simpleMask) {
          const reqMask0 = cache.reqMask0
          const withoutMask0 = cache.withoutMask0
          world.forEachMember(bestOrdinal, (record) => {
            const mask = record.heldMask
            if ((mask & reqMask0) === reqMask0 && (mask & withoutMask0) === 0) records.push(record)
          })
        } else {
          world.forEachMember(bestOrdinal, (record) => {
            if (matchesStructure(cache, record)) records.push(record)
          })
        }
      }
    }

    cache.records = records
    cache.built = true
    markSeen(cache)
  }

  /** Page-cached scan over `state.cache.records` for a single lifecycle filter without reverts. */
  const scanSingleFilter = (state: QueryState, filter: LifecycleFilterPlan, since: number): Array<EntityRecord> => {
    const pages = world.pagesOf(filter.ordinal)
    const isAdded = filter.kind === "added"
    const baseRecords = state.cache.records
    const len = baseRecords.length
    const result: Array<EntityRecord> = []
    let pageIdx = -1
    let ticks: Float64Array | undefined
    if (state.singleFilterRequired) {
      for (let i = 0; i < len; i++) {
        const record = baseRecords[i]!
        const id = record.address
        const idx = id >>> PAGE_BITS
        if (idx !== pageIdx) {
          pageIdx = idx
          const page = pages[idx]
          ticks = page === undefined ? undefined : (isAdded || page.changed === emptyTicks ? page.added : page.changed)
        }
        if (ticks !== undefined && ticks[id & PAGE_MASK]! > since) result.push(record)
      }
    } else {
      let values: Array<unknown> | undefined
      for (let i = 0; i < len; i++) {
        const record = baseRecords[i]!
        const id = record.address
        const idx = id >>> PAGE_BITS
        if (idx !== pageIdx) {
          pageIdx = idx
          const page = pages[idx]
          if (page === undefined) {
            values = undefined
            ticks = undefined
          } else {
            values = page.values
            ticks = isAdded || page.changed === emptyTicks ? page.added : page.changed
          }
        }
        const slot = id & PAGE_MASK
        if (values !== undefined && values[slot] !== ABSENT && ticks![slot]! > since) result.push(record)
      }
    }
    return result
  }

  /**
   * The records a query's filters pass. `since` is the tick of the reading
   * system's previous run; `added`/`changed` filters match changes made after it.
   */
  const filteredRecords = (state: QueryState, since: number, reverts: Reverts | undefined): ReadonlyArray<EntityRecord> => {
    const cache = state.cache
    // A reader with changes from a rewind scans: change logs do not hold them.
    if (reverts !== undefined) {
      const result: Array<EntityRecord> = []
      const baseRecords = cache.records
      for (let i = 0; i < baseRecords.length; i++) {
        const record = baseRecords[i]!
        if (matchesFilters(state, record, since, reverts)) result.push(record)
      }
      return result
    }

    // Membership is published by replacement. Sharing this array never
    // shares reader cursors or write permissions. Compare every dependency,
    // including optional and excluded components mentioned by a filter.
    const deps = state.filterDeps
    let recent = cache.recent
    if (recent === undefined || recent.key !== state.filterKey) {
      recent = cache.recent = {
        key: state.filterKey,
        ranges: new Float64Array(deps.length * 3),
        timeline: -1,
        members: emptyRecords,
        result: emptyRecords
      }
    }
    const timeline = world.timeline()
    let hit = recent.timeline === timeline && recent.members === cache.records
    for (let i = 0; i < deps.length; i++) {
      const same = world.matchInterval(deps[i]!, since, recent.ranges, i * 3)
      if (same === undefined) {
        recent.timeline = -1
        return selectChanges(state, since)
      }
      if (!same) hit = false
    }
    if (hit) return recent.result
    recent.timeline = -1
    const result = selectChanges(state, since)
    recent.members = cache.records
    recent.timeline = timeline
    recent.result = result
    return result
  }

  const selectChanges = (state: QueryState, since: number): ReadonlyArray<EntityRecord> => {
    const cache = state.cache
    const single = state.singleFilter
    if (single !== undefined) {
      const ordinal = single.ordinal
      const view = world.changedCandidatesView(ordinal, since)
      if (view !== undefined) {
        const count = view.end - view.start
        if (count === 0) return emptyRecords
        if (count * 4 < cache.records.length) {
          return collectSingleCandidates(cache, single, view.ids, view.start, view.end, since)
        }
      }
      return scanSingleFilter(state, single, since)
    }

    // General multi-filter / anyOf path.
    let bestIds: ReadonlyArray<number> | undefined
    let bestStart = 0
    let bestEnd = 0
    let bestLen = Infinity
    for (let f = 0; f < state.filters.length; f++) {
      const filter = state.filters[f]!
      if (filter.length === 1) {
        const view = world.changedCandidatesView(filter[0]!.ordinal, since)
        if (view === undefined) continue
        const len = view.end - view.start
        if (len === 0) return emptyRecords
        if (len < bestLen) {
          bestIds = view.ids
          bestStart = view.start
          bestEnd = view.end
          bestLen = len
        }
      } else {
        // Inspect ranges before copying ids. A dense union would be
        // discarded immediately in favour of a scan or a narrower filter.
        const ranges = []
        let count = 0
        for (const member of filter) {
          const view = world.changedCandidatesView(member.ordinal, since)
          if (view === undefined) break
          count += view.end - view.start
          if (count >= bestLen || count * 4 >= cache.records.length) break
          ranges.push(view)
        }
        if (ranges.length !== filter.length) continue
        if (count === 0) return emptyRecords
        const union = new Array<number>(count)
        let at = 0
        for (const view of ranges) {
          for (let i = view.start; i < view.end; i++) union[at++] = view.ids[i]!
        }
        bestIds = union
        bestStart = 0
        bestEnd = count
        bestLen = count
      }
    }

    if (bestIds === undefined || bestLen * 4 >= cache.records.length) {
      const result: Array<EntityRecord> = []
      const baseRecords = cache.records
      for (let i = 0; i < baseRecords.length; i++) {
        const record = baseRecords[i]!
        if (matchesFilters(state, record, since, undefined)) result.push(record)
      }
      return result
    }

    const records: Array<EntityRecord> = []
    const seen = candidateSet(bestIds, bestStart, bestEnd)
    let sorted = true
    let prev = -1
    for (let i = bestStart; i < bestEnd; i++) {
      const id = bestIds[i]!
      if (seen !== undefined) {
        if (seen.has(id)) continue
        seen.add(id)
      }
      const record = world.recordAt(id)
      if (record !== undefined && matchesStructure(cache, record) && matchesFilters(state, record, since, undefined)) {
        if (id < prev) sorted = false
        prev = id
        records.push(record)
      }
    }
    if (!sorted) records.sort(byId)
    return records
  }

  /** Collects matching records from a small candidate slice for a single lifecycle filter. */
  const collectSingleCandidates = (
    cache: StructuralCache,
    filter: LifecycleFilterPlan,
    ids: ReadonlyArray<number>,
    start: number,
    end: number,
    since: number
  ): Array<EntityRecord> => {
    const pages = world.pagesOf(filter.ordinal)
    const isAdded = filter.kind === "added"
    const seen = candidateSet(ids, start, end)
    const records: Array<EntityRecord> = []
    let sorted = true
    let prev = -1
    const pureSingle = cache.pureSingleOrdinal === filter.ordinal
    for (let i = start; i < end; i++) {
      const id = ids[i]!
      if (seen !== undefined) {
        if (seen.has(id)) continue
        seen.add(id)
      }
      const record = world.recordAt(id)
      if (record === undefined) continue
      if (!pureSingle && !matchesStructure(cache, record)) continue
      const page = pages[record.address >>> PAGE_BITS]
      if (page === undefined) continue
      const slot = record.address & PAGE_MASK
      if (page.values[slot] === ABSENT) continue
      const ticks = isAdded || page.changed === emptyTicks ? page.added : page.changed
      if (ticks[slot]! <= since) continue
      if (id < prev) sorted = false
      prev = id
      records.push(record)
    }
    if (!sorted) records.sort(byId)
    return records
  }

  const entityOf = (
    id: number,
    state: QueryState,
    since: number,
    reverts: Reverts | undefined
  ): Result.Result<EntityRecord, Query.Query.LookupError> => {
    const record = world.recordAt(id)
    if (record === undefined) {
      return Result.failure(Query.missingEntityError(id))
    }
    if (!matchesStructure(state.cache, record) || (state.filters.length > 0 && !matchesFilters(state, record, since, reverts))) {
      return Result.failure(Query.queryMismatchError(id))
    }
    return Result.success(record)
  }

  /** The entities of a query: their records, in id order. */
  const each = (state: QueryState, since: number, reverts: Reverts | undefined): ReadonlyArray<EntityRecord> => {
    refresh(state.cache)
    return state.filters.length === 0 ? state.cache.records : filteredRecords(state, since, reverts)
  }

  const get = (id: number, query: AnyQuery, since: number, reverts: Reverts | undefined): Result.Result<EntityRecord, Query.Query.LookupError> =>
    entityOf(id, stateOf(query), since, reverts)

  // Bind the page caches once. Only the identity handed to the caller
  // changes on each invocation. A nested inspection uses separate caches
  // and a stamp of its own, leaving the outer invocation live.
  const invocation = world.invocation
  const bindSlot = (plan: SlotPlan, first: EntityRecord | undefined, single: boolean) => {
    const numeric = (plan.mode === "read" || plan.mode === "write") && first !== undefined && typeof world.valueAt(first, plan.ordinal) === "number"
    const cell = makeAccessor(plan, { owner: world.nameAt }, numeric) as SlotAccessor & { reset?: () => void }
    const name = "relation" in plan ? plan.relation.name : world.nameAt(plan.ordinal)
    let current: object
    let serial = 0
    class Slot {
      [key: string]: unknown
      constructor() {
        if (single) this[plan.slot] = this
      }
      update(record: unknown, f: (value: unknown) => unknown) {
        this.set(record, f(this.get(record)))
      }
      get(record: unknown) {
        if (current !== this || invocation.depth === 0 || invocation.serial !== serial) Cells.staleRun(name)
        return cell.get(record)
      }
      set(record: unknown, value: unknown) {
        if (current !== this || invocation.depth === 0 || invocation.serial !== serial) Cells.staleRun(name)
        return cell.set(record, value)
      }
    }
    for (const method of entityMethods) {
      if (typeof cell[method] !== "function") {
        Reflect.deleteProperty(Slot.prototype, method)
      } else if (method !== "get" && method !== "set" && (method !== "update" || (plan.mode === "write" && plan.entityState !== undefined))) {
        Object.defineProperty(Slot.prototype, method, {
          value(this: object, record: unknown, value: unknown) {
            if (current !== this || invocation.depth === 0 || invocation.serial !== serial) Cells.staleRun(name)
            return cell[method](record, value)
          }
        })
      }
    }
    return () => {
      cell.reset?.()
      // Small systems cannot rewind while running. Inspectors can, so
      // include their bound page caches with the other live readers.
      if (invocation.system === undefined && cell.reset !== undefined) {
        world.currentRun().slots.push(cell as { reset(): void })
      }
      serial = invocation.serial
      return current = new Slot()
    }
  }

  const bindSlots = (state: QueryState) => {
    const first = state.cache.records[0]
    const slots = state.slots
    // For one key, the invocation object can serve both as selection and
    // slot. Its sole enumerable property is the declared selection key.
    // Method names and inherited keys always get a separate container.
    const single = slots.length === 1 && !(slots[0]!.slot in Object.prototype) && !entityMethods.some((method) => method === slots[0]!.slot)
    if (single) return bindSlot(slots[0]!, first, true)
    const create = slots.map((plan) => bindSlot(plan, first, false))
    class Selection {
      [key: string]: unknown
      constructor() {
        for (let i = 0; i < slots.length; i++) this[slots[i]!.slot] = create[i]!()
      }
    }
    return () => new Selection()
  }

  const data = (state: QueryState): Record<string, unknown> => {
    if (invocation.depth === 1 && state.serial === invocation.serial) return state.data!
    invocation.dataSerial = invocation.serial
    refresh(state.cache)
    // Small queries spend most of their time setting up accessors. For
    // long scans the inline page checks amortize the larger handout.
    if (invocation.depth === 1 && state.cache.records.length < 32) {
      state.makeData ??= bindSlots(state)
      state.serial = invocation.serial
      state.handout = undefined
      return state.data = state.makeData()
    }
    const stamp = world.currentRun()
    if (state.handout === stamp) return state.nested!
    state.handout = stamp
    const first = state.cache.records[0]
    const made: Record<string, unknown> = {}
    for (const plan of state.slots) {
      const numeric = (plan.mode === "read" || plan.mode === "write") && first !== undefined && typeof world.valueAt(first, plan.ordinal) === "number"
      const accessor = makeAccessor(plan, stamp, numeric)
      if ("ordinal" in plan) stamp.slots.push(accessor as { reset(): void })
      made[plan.slot] = accessor
    }
    if (invocation.depth === 1) {
      state.serial = invocation.serial
      state.data = made
    } else {
      state.nested = made
    }
    return made
  }

  /** Plain `{ id, values }` snapshot rows using the query's specialized monomorphic row builder. */
  const rows = (query: AnyQuery, since: number, reverts: Reverts | undefined): Array<{ readonly id: number; readonly values: Record<string, unknown> }> => {
    const state = stateOf(query)
    refresh(state.cache)
    const entities = state.filters.length === 0 ? state.cache.records : filteredRecords(state, since, reverts)
    if (entities.length === 0) return []
    // Row readers never leave this call. Bind privately, independently of
    // the public slots including any nested inspection's invocation.
    if (state.rowBuilder === undefined) {
      const cells: Record<string, unknown> = {}
      const readers: Array<{ reset(): void }> = []
      for (const plan of state.slots) {
        const numeric = (plan.mode === "read" || plan.mode === "write") && typeof world.valueAt(entities[0]!, plan.ordinal) === "number"
        const cell = makeAccessor(plan, { owner: world.nameAt }, numeric)
        cells[plan.slot] = cell
        if ("ordinal" in plan) readers.push(cell as { reset(): void })
      }
      const build = makeRowBuilder(state.slots, cells)
      state.rowBuilder = (records) => {
        for (let i = 0; i < readers.length; i++) readers[i]!.reset()
        return build(records)
      }
    }
    return state.rowBuilder(entities)
  }

  /**
   * `matchesStructure` for one query, made once: the components it requires
   * and excludes as bit masks over an entity's held bits, so a check is one
   * test per word. A query with relation filters checks them too.
   */
  const structureMatcher = (cache: StructuralCache): ((record: EntityRecord) => boolean) => {
    if (cache.simpleMask) {
      const reqMask0 = cache.reqMask0
      const withoutMask0 = cache.withoutMask0
      return (record) => {
        const mask = record.heldMask
        return (mask & reqMask0) === reqMask0 && (mask & withoutMask0) === 0
      }
    }
    return (record) => matchesStructure(cache, record)
  }

  const guardedData = (query: AnyQuery, made: Record<string, unknown>, systemQueries: ReadonlyArray<AnyQuery>, system: string): Record<string, unknown> => {
    const own = stateOf(query)
    const matchesOwn = structureMatcher(own.cache)
    const others = systemQueries.filter((other) => other !== query).map((other) => structureMatcher(stateOf(other).cache))
    const guarded: Record<string, unknown> = {}
    for (const plan of own.slots) {
      const accessor = made[plan.slot] as Record<string, unknown>
      const holds = plan.mode === "read" || plan.mode === "write"
      // Off the hot path: the entity left the slot's own query, or is not one of this runtime's.
      const recheck = (record: EntityRecord): void => {
        const used = "relation" in plan ? plan.relation.name : record.block.nameAt(plan.ordinal)
        if (!record.block.live) Cells.staleEntity(used, record)
        if (holds && !world.has(record, plan.ordinal)) return
        for (const other of others) {
          if (other(record)) return
        }
        if (world.recordAt(record.id) !== record) return
        throw new Error(
          `${system} used ${used} of entity ${record.id}, which matches none of its queries: an entity kept from an earlier run is not checked against its query again. `
          + "Keep entity.id and resolve it with queries.x.get(id) in each run, which is fallible"
        )
      }
      const slot = new GuardedSlot(accessor, matchesOwn, recheck)
      // Only the methods the slot has: a read slot stays without `set`.
      for (const method of entityMethods) {
        if (typeof accessor[method] !== "function") Object.defineProperty(slot, method, { value: undefined })
      }
      guarded[plan.slot] = slot
    }
    return guarded
  }

  const transform = (query: AnyQuery, since: number, reverts: Reverts | undefined, target: string, source: string, change: Transform | { readonly addScaledBy: number }): void => {
    const state = stateOf(query)
    const out = state.slots.find((slot) => slot.slot === target)
    const input = state.slots.find((slot) => slot.slot === source)
    if (out?.mode !== "write" || out.entityState !== undefined || (input?.mode !== "read" && input?.mode !== "write")) {
      throw new Error("transform requires a writable component and a required input from this query")
    }
    const tx = world.transactionState
    if (!tx.active || invocation.depth !== 1) throw new Error("transform requires a running system")
    const records = each(state, since, reverts)
    if (records.length === 0) return
    const outputs = world.pagesOf(out.ordinal)
    const inputs = world.pagesOf(input.ordinal)
    const scale = typeof change === "function" ? undefined : change.addScaledBy
    if (typeof change !== "function" && typeof scale !== "number") throw new Error("addScaledBy requires a numeric scale")
    const pending = { value: undefined as unknown }
    let writer: TransformWriter | undefined
    let reader: GetterSlot | undefined
    for (let i = 0; i < records.length;) {
      const record = records[i]!
      const address = record.address
      // Addresses within a logical block increase strictly. If the last
      // record is in this same block, all 256 slots must be represented.
      if (!world.freezesValues && (address & PAGE_MASK) === 0 && records[i + PAGE_MASK]?.block === record.block) {
        const page = outputs[address >>> PAGE_BITS]!
        const from = inputs[address >>> PAGE_BITS]!
        const numeric = page.numericOnly && from.numericOnly
        if (page.savedIn !== tx.id && (numeric || (page.numbers === emptyNumbers && from.numbers === emptyNumbers))) {
          world.touchPage(page)
          if (typeof change !== "function") {
            if (!numeric) throw new Error("addScaledBy requires two numeric columns")
            accumulate(page, from, scale!, invocation.dataSerial === invocation.serial)
            i += PAGE_SIZE
            continue
          }
          const done = numeric ? transformNumbers(page, from, change, pending) : transformObjects(page, from, change, pending)
          if (done >= 0) {
            i += done
          } else {
            i += ~done
            const slots = data(state)
            writer = slots[target] as TransformWriter
            writer.set(records[i++]!, pending.value)
            reader = slots[source] as GetterSlot
          }
          continue
        }
      }
      if (scale !== undefined) {
        // Holes, partial tails and previously touched pages keep sparse undo.
        // Never replace the original of an earlier write to the same slot.
        const page = outputs[address >>> PAGE_BITS]!
        const from = inputs[address >>> PAGE_BITS]!
        if (page.numericOnly && from.numericOnly) {
          if (page.savedIn !== tx.id) world.touchPage(page)
          const slot = address & PAGE_MASK
          const word = slot >>> 5
          const bit = 1 << (slot & 31)
          const bits = page.saved[word]!
          const old = page.numbers[slot]!
          if ((bits & bit) === 0) {
            page.saved[word] = bits | bit
            page.beforeNumbers![slot] = old
          }
          page.numbers[slot] = old + from.numbers[slot]! * scale
          i++
          continue
        }
      }
      if (writer === undefined) {
        const slots = data(state)
        writer = slots[target] as TransformWriter
        reader = slots[source] as GetterSlot
      }
      const a = writer.get(record)
      const b = reader!.get(record)
      if (typeof change === "function") writer.set(record, change(a, b))
      else if (typeof a === "number" && typeof b === "number") writer.set(record, a + b * scale!)
      else throw new Error("addScaledBy requires two numeric columns")
      i++
    }
  }

  const bindData = (query: AnyQuery) => {
    const state = stateOf(query)
    return {
      data: () => data(state),
      get: (id: number, since: number, reverts: Reverts | undefined) => entityOf(id, state, since, reverts),
      each: (since: number, reverts: Reverts | undefined) => each(state, since, reverts)
    }
  }

  return { get, bindData, rows, transform, guardedData, trackFilters }
}

/** The slot methods that take an entity first: what a debug runtime's `data` checks. */
const entityMethods = ["get", "has", "set", "update", "setRaw", "updateRaw", "transition"] as const

type SlotAccessor = Record<(typeof entityMethods)[number], (entity: unknown, argument?: unknown) => unknown>

/**
 * A slot of a debug runtime's `data`: checks that the entity is alive and
 * matches the slot's own query (bit masks), and only when that fails against
 * the system's other queries, then calls the slot. One class for every slot
 * keeps the calls cheap.
 */
class GuardedSlot {
  readonly accessor: SlotAccessor
  readonly matches: (record: EntityRecord) => boolean
  readonly recheck: (record: EntityRecord) => void

  constructor(accessor: Record<string, unknown>, matches: (record: EntityRecord) => boolean, recheck: (record: EntityRecord) => void) {
    this.accessor = accessor as SlotAccessor
    this.matches = matches
    this.recheck = recheck
  }

  check(entity: unknown): void {
    if (typeof entity === "object" && entity !== null && (!(entity as EntityRecord).block.live || !this.matches(entity as EntityRecord))) this.recheck(entity as EntityRecord)
  }

  get(entity: unknown): unknown {
    this.check(entity)
    return this.accessor.get(entity)
  }

  has(entity: unknown): unknown {
    this.check(entity)
    return this.accessor.has(entity)
  }

  set(entity: unknown, value: unknown): unknown {
    this.check(entity)
    return this.accessor.set(entity, value)
  }

  update(entity: unknown, f: unknown): unknown {
    this.check(entity)
    return this.accessor.update(entity, f)
  }

  setRaw(entity: unknown, raw: unknown): unknown {
    this.check(entity)
    return this.accessor.setRaw(entity, raw)
  }

  updateRaw(entity: unknown, f: unknown): unknown {
    this.check(entity)
    return this.accessor.updateRaw(entity, f)
  }

  transition(entity: unknown, move: unknown): unknown {
    this.check(entity)
    return this.accessor.transition(entity, move)
  }
}
