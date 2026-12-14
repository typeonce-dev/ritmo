/**
 * Opt-in EntityState batch column and single-entity update/transition helpers.
 *
 * Self-attached onto every descriptor built with `Descriptor.EntityState(...)`
 * via `entityStateAttachSymbol`. Games without `Descriptor.EntityState` never
 * bundle this module or `internal/states.ts` (for entity states).
 */
import * as Result from "../Result.ts"
import { moved, staleRun, type WatchFailure } from "./cells.ts"
import type { Construction } from "./schema.ts"
import { emptyStates } from "./states.ts"
import type { Chunk, World } from "./world.ts"
import { isRunActive, readChunkValue, saveGenericColumn, writeChunkValueInTx } from "./world.ts"

const rawAsyncFailure = /*#__PURE__*/ Object.freeze(Result.failure({
  _tag: "SchemaIssues",
  issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
}))

/** What an entity state write slot needs: its name, and the shared value of each data-less state. */
export interface EntityStatePlan {
  readonly component: string
  readonly empty: ReadonlyMap<string, { readonly _tag: string }>
}

export type EntityStateMismatch = {
  readonly _tag: "EntityStateMismatch"
  readonly component: string
  readonly expected: string
  readonly actual: string
}

export interface EntityStateRuntime {
  readonly makePlan: (component: string, states: Parameters<typeof emptyStates>[0]) => EntityStatePlan
  readonly bindDirect: (
    col: Array<unknown>,
    world: World,
    chunk: Chunk,
    colIdx: number,
    serial: number,
    constructor: Construction,
    plan: EntityStatePlan,
    rows: number
  ) => unknown
  readonly bindStaged: (
    buf: Array<unknown>,
    world: World,
    serial: number,
    constructor: Construction,
    plan: EntityStatePlan,
    rows: number
  ) => unknown
  readonly updateSlot: (
    world: World,
    chunk: Chunk,
    row: number,
    id: number,
    ordinal: number,
    plan: EntityStatePlan,
    req: { readonly state: string; readonly data: (current: object) => object }
  ) => Result.Result<void, EntityStateMismatch>
  readonly transitionSlot: (
    world: World,
    chunk: Chunk,
    row: number,
    id: number,
    ordinal: number,
    plan: EntityStatePlan,
    move: { readonly from: string; readonly to: string; readonly data?: object }
  ) => Result.Result<void, EntityStateMismatch>
}

export const entityStatePlan = (component: string, states: Parameters<typeof emptyStates>[0]): EntityStatePlan => ({
  component,
  empty: emptyStates(states)
})

/** An index passed to an entity state batch column that is none of the batch's rows. */
export const outsideRows = (name: string, index: number, rows: number): never => {
  throw new Error(
    `Index ${String(index)} is not a row of the ${name} column of this batch, which has ${rows} ${rows === 1 ? "row" : "rows"} (0 to ${rows - 1}): `
    + "loop `for (let i = 0; i < count; i++)` with the `count` of the batch that holds the column, and pass that i"
  )
}

interface EntityStateMeta {
  readonly world: World
  readonly chunk: Chunk | undefined
  readonly colIdx: number
  serial: number
  rows: number
  readonly validateFn: Construction["codec"]["~standard"]["validate"]
  readonly plan: EntityStatePlan
}

const failedStateWrite = (world: World, meta: EntityStateMeta, failure: Result.Failure<unknown>): Result.Failure<unknown> => {
  const watch = world.failedWrite
  return watch === undefined ? failure : watch(meta.plan.component, failure)
}

const watchedStateIssues = (watch: WatchFailure, meta: EntityStateMeta, issues: unknown): Result.Failure<unknown> =>
  watch(meta.plan.component, Result.failure({ _tag: "SchemaIssues", issues }))

interface EntityStateArray extends Array<unknown> {
  _es: EntityStateMeta
}

class EntityStateColumn extends Array<unknown> {
  declare _es: EntityStateMeta

  get(index: number): unknown {
    const m = this._es
    if (m.world.invocation.serial !== m.serial && !isRunActive(m.world, m.serial)) staleRun(m.plan.component)
    return this[index]
  }

  set(index: number, value: unknown): void {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !isRunActive(w, m.serial)) staleRun(m.plan.component)
    if ((index >>> 0) !== index || index >= m.rows) outsideRows(m.plan.component, index, m.rows)
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) saveGenericColumn(w, m.chunk, m.colIdx)
    }
    if (w.freezeValue !== undefined) w.freezeValue(value)
    this[index] = value
  }

  setRaw(index: number, raw: unknown): Result.Result<void, unknown> {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !isRunActive(w, m.serial)) staleRun(m.plan.component)
    if ((index >>> 0) !== index || index >= m.rows) outsideRows(m.plan.component, index, m.rows)
    const outcome = m.validateFn(raw)
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return failedStateWrite(w, m, rawAsyncFailure)
    }
    if (outcome.issues !== undefined) {
      const watch = w.failedWrite
      return watch === undefined
        ? Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
        : watchedStateIssues(watch, m, outcome.issues)
    }
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) saveGenericColumn(w, m.chunk, m.colIdx)
    }
    if (w.freezeValue !== undefined) w.freezeValue(outcome.value)
    this[index] = outcome.value
    return moved
  }

  transition(index: number, move: { readonly from: string; readonly to: string; readonly data?: object }): Result.Result<void, EntityStateMismatch> {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !isRunActive(w, m.serial)) staleRun(m.plan.component)
    if ((index >>> 0) !== index || index >= m.rows) outsideRows(m.plan.component, index, m.rows)
    const current = this[index] as { readonly _tag: string }
    if (current._tag !== move.from) {
      return Result.failure({ _tag: "EntityStateMismatch", component: m.plan.component, expected: move.from, actual: current._tag })
    }
    const next = move.data === undefined ? m.plan.empty.get(move.to) ?? { _tag: move.to } : { _tag: move.to, ...move.data }
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) saveGenericColumn(w, m.chunk, m.colIdx)
    }
    if (w.freezeValue !== undefined) w.freezeValue(next)
    this[index] = next
    return moved
  }

  update(index: number, change: { readonly state: string; readonly data: (current: object) => object }): Result.Result<void, EntityStateMismatch> {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !isRunActive(w, m.serial)) staleRun(m.plan.component)
    if ((index >>> 0) !== index || index >= m.rows) outsideRows(m.plan.component, index, m.rows)
    const current = this[index] as { readonly _tag: string }
    if (current._tag !== change.state) {
      return Result.failure({ _tag: "EntityStateMismatch", component: m.plan.component, expected: change.state, actual: current._tag })
    }
    const next = { _tag: change.state, ...change.data(current) }
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) saveGenericColumn(w, m.chunk, m.colIdx)
    }
    if (w.freezeValue !== undefined) w.freezeValue(next)
    this[index] = next
    return moved
  }
}

const bindColumn = (
  arr: Array<unknown>,
  world: World,
  chunk: Chunk | undefined,
  colIdx: number,
  serial: number,
  constructor: Construction,
  plan: EntityStatePlan,
  rows: number
): unknown => {
  const es = arr as EntityStateArray
  if (es._es === undefined) {
    Object.setPrototypeOf(arr, EntityStateColumn.prototype)
    Object.defineProperty(arr, "_es", {
      value: {
        world,
        chunk,
        colIdx,
        serial,
        rows,
        validateFn: constructor.codec["~standard"].validate,
        plan
      },
      writable: true,
      configurable: true,
      enumerable: false
    })
  } else {
    es._es.serial = serial
    es._es.rows = rows
  }
  return arr
}

export const bindDirectEntityStateColumn = (
  col: Array<unknown>,
  world: World,
  chunk: Chunk,
  colIdx: number,
  serial: number,
  constructor: Construction,
  plan: EntityStatePlan,
  rows: number
): unknown => bindColumn(col, world, chunk, colIdx, serial, constructor, plan, rows)

export const bindStagedEntityStateColumn = (
  buf: Array<unknown>,
  world: World,
  serial: number,
  constructor: Construction,
  plan: EntityStatePlan,
  rows: number
): unknown => bindColumn(buf, world, undefined, -1, serial, constructor, plan, rows)

export const entityStateRuntime: EntityStateRuntime = {
  makePlan: entityStatePlan,
  bindDirect: bindDirectEntityStateColumn,
  bindStaged: bindStagedEntityStateColumn,
  updateSlot(world, chunk, row, id, ordinal, plan, req) {
    const current = readChunkValue(world, chunk, row, ordinal) as { readonly _tag: string }
    if (current._tag !== req.state) {
      return Result.failure({
        _tag: "EntityStateMismatch",
        component: plan.component,
        expected: req.state,
        actual: current._tag
      })
    }
    writeChunkValueInTx(world, chunk, row, ordinal, { _tag: req.state, ...req.data(current) })
    if (world.stagedWrites.length > 0) world.refreshStaged?.(world, ordinal, id)
    return moved
  },
  transitionSlot(world, chunk, row, id, ordinal, plan, move) {
    const actual = (readChunkValue(world, chunk, row, ordinal) as { readonly _tag: string })._tag
    if (actual !== move.from) {
      return Result.failure({
        _tag: "EntityStateMismatch",
        component: plan.component,
        expected: move.from,
        actual
      })
    }
    const next = move.data === undefined
      ? plan.empty.get(move.to) ?? { _tag: move.to }
      : { _tag: move.to, ...move.data }
    writeChunkValueInTx(world, chunk, row, ordinal, next)
    if (world.stagedWrites.length > 0) world.refreshStaged?.(world, ordinal, id)
    return moved
  }
}
