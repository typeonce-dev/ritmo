/**
 * Opt-in detached plain-row materializer (`Query.rows(queries.x)`).
 *
 * Kept out of `internal/queries.ts` so games that only iterate batches via
 * `each()` / `eachById()` never bundle row materialization. Keeps the
 * bench-proven `fillScalarRows2` + `makeRowValues2Ctor` fast path intact.
 */
import type * as Query from "./modules/Query.ts"
import type { QueryEngineContext, QueryState, Reverts } from "./queries.ts"
import type { Archetype, Chunk, World } from "./world.ts"
import { COMP_SCALAR, entityIdOf as world_entityIdOf, flushStagedWrites as world_flushStagedWrites, readChunkValue as world_readChunkValue } from "./world.ts"

type AnyQuery = Query.Query.Any<any>

const makeRowCtor = (): (new (id: number, values: Record<string, unknown>) => { readonly id: number; readonly values: Record<string, unknown> }) => {
  function Row(this: { id: number; values: Record<string, unknown> }, id: number, values: Record<string, unknown>) {
    this.id = id
    this.values = values
  }
  Row.prototype = Object.prototype
  return Row as unknown as new (id: number, values: Record<string, unknown>) => { readonly id: number; readonly values: Record<string, unknown> }
}

const RowCtor = /*#__PURE__*/ makeRowCtor()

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

const rowValues2Cache = /*#__PURE__*/ new Map<string, { readonly ctor: new (v0: unknown, v1: unknown) => Record<string, unknown>; readonly pin: unknown }>()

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

const relatedOrNone = (world: World, relation: { readonly key: symbol }, id: number): ReadonlyArray<number> | undefined => {
  const ids = world.relations!.sourceIds(relation as never, id)
  return ids.length === 0 ? undefined : ids.map(world_entityIdOf)
}

const readRowValues = (world: World, state: QueryState, chunk: Chunk, row: number, id: number): Record<string, unknown> => {
  const values: Record<string, unknown> = {}
  const slots = state.slots
  const arch = chunk.arch
  for (let s = 0; s < slots.length; s++) {
    const plan = slots[s]!
    switch (plan.mode) {
      case "read":
      case "write":
        values[plan.slot] = world_readChunkValue(world, chunk, row, plan.ordinal)
        break
      case "optional":
        values[plan.slot] = arch.ordToLocal[plan.ordinal] === -1
          ? undefined
          : world_readChunkValue(world, chunk, row, plan.ordinal)
        break
      case "readRelation":
      case "optionalRelation": {
        const found = world.relations!.target(plan.relation, id)
        values[plan.slot] = found === undefined ? undefined : world_entityIdOf(found)
        break
      }
      case "readRelated":
      case "optionalRelated":
        values[plan.slot] = relatedOrNone(world, plan.relation, id)
        break
    }
  }
  return values
}

const getArchRowReaders = (world: World, state: QueryState, arch: Archetype): ReadonlyArray<readonly [string, (ch: Chunk, r: number, id: number) => unknown]> => {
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
          readers[s] = [plan.slot, (ch, r) => world_readChunkValue(world, ch, r, ord)]
        }
      }
    } else if (plan.mode === "readRelation" || plan.mode === "optionalRelation") {
      const rel = plan.relation
      readers[s] = [plan.slot, (_ch, _r, id) => {
        const found = world.relations!.target(rel, id)
        return found === undefined ? undefined : world_entityIdOf(found)
      }]
    } else {
      const rel = plan.relation
      readers[s] = [plan.slot, (_ch, _r, id) => relatedOrNone(world, rel, id)]
    }
  }
  state.archRowReaders.set(arch, readers)
  return readers
}

export const materializeRows = (
  ctx: QueryEngineContext,
  query: AnyQuery,
  since: number,
  reverts: Reverts | undefined
): Array<{ readonly id: number; readonly values: Record<string, unknown> }> => {
  const { world } = ctx
  if (world.stagedWrites.length > 0) world_flushStagedWrites(world)
  const state = ctx.stateOf(query)
  if (state.filters.length === 0 && !state.hasRelationFilters) {
    ctx.refreshArchetypes(state)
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
      const readers = getArchRowReaders(world, state, arch)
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
  const groups = ctx.getFiltered()!.collectFilteredByArch(state, since, reverts)
  const out: Array<{ readonly id: number; readonly values: Record<string, unknown> }> = []
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g]!
    for (let i = 0; i < group.ids.length; i++) {
      const id = group.ids[i]!
      out.push({ id, values: readRowValues(world, state, group.chunks[i]!, group.rows[i]!, id) })
    }
  }
  if (groups.length > 1) out.sort((a, b) => a.id - b.id)
  return out
}
