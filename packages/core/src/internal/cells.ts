/**
 * Cells behind single-entity query matches (`single()`, `singleOptional()`,
 * `get(id)`), entity-state batch columns, and runtime resources.
 */
import * as Result from "../Result.ts"
import type { Construction } from "./schema.ts"
import { emptyStates } from "./states.ts"
import type { Chunk, World } from "./world.ts"
import { chunkOf, getRow, isRunActive, nameAt, refreshStagedRow, saveGenericColumn, writeChunkValueInTx } from "./world.ts"

const rawAsyncFailure = Object.freeze(Result.failure({
  _tag: "SchemaIssues",
  issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
}))

// Every successful move returns the same value: a per-entity move in a hot loop allocates no result.
export const moved: Result.Result<void, never> = Object.freeze(Result.success(undefined))

/**
 * A debug runtime's watcher of rejected raw writes: handed the failed
 * `Result` of a `setRaw` or `updateRaw` with the component or resource it was
 * for, it returns the value the caller gets (the same failure, noting when it
 * is read), for the `schema-failure-unread` lint. A release runtime has none.
 */
export type WatchFailure = (subject: string, failure: Result.Failure<unknown>) => Result.Failure<unknown>

/**
 * What a rejected raw write of the component at `ordinal` returns. Called
 * only after the schema rejected the value, so a write that succeeds never
 * reads `world.failedWrite`, and debug and release runtimes run the same
 * write functions. A release runtime tests the watcher and returns the
 * failure it was given: the component's name is resolved for a watcher only.
 */
const failedComponentWrite = (world: World, ordinal: number, failure: Result.Failure<unknown>): Result.Failure<unknown> => {
  const watch = world.failedWrite
  return watch === undefined ? failure : watch(nameAt(world, ordinal), failure)
}

/** Validation behavior shared by every writable cell. */
abstract class WriteCellBase<T> {
  abstract get(): T
  abstract set(value: T): void

  writeResult<E>(result: Result.Result<T, E>): Result.Result<void, E> {
    if (!result.ok) return Result.failure(result.error)
    this.set(result.value)
    return moved
  }

  update(f: (current: T) => T): void {
    this.set(f(this.get()))
  }
}

/**
 * Adds raw-validation helpers for values owned by constructed descriptors.
 */
const withConstructor = <T>(
  cell: WriteCellBase<T>,
  constructor: Construction
) => {
  const validateFn = constructor.codec["~standard"].validate
  return Object.assign(cell, {
    setRaw(raw: unknown): Result.Result<void, unknown> {
      const outcome = validateFn(raw)
      if (outcome instanceof Promise) {
        outcome.catch(() => {})
        return rawAsyncFailure
      }
      if (outcome.issues !== undefined) {
        return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
      }
      cell.set(outcome.value as T)
      return moved
    },
    updateRaw(f: (current: T) => unknown): Result.Result<void, unknown> {
      const outcome = validateFn(f(cell.get()))
      if (outcome instanceof Promise) {
        outcome.catch(() => {})
        return rawAsyncFailure
      }
      if (outcome.issues !== undefined) {
        return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
      }
      cell.set(outcome.value as T)
      return moved
    }
  })
}

/** What an entity state write slot needs: its name, and the shared value of each data-less state. */
export interface EntityStatePlan {
  readonly component: string
  readonly empty: ReadonlyMap<string, { readonly _tag: string }>
}

export const entityStatePlan = (component: string, states: Parameters<typeof emptyStates>[0]): EntityStatePlan => ({
  component,
  empty: emptyStates(states)
})

export type EntityStateMismatch = {
  readonly _tag: "EntityStateMismatch"
  readonly component: string
  readonly expected: string
  readonly actual: string
}

/** A batch used in a later run than the one that handed it out. */
export const staleRun = (name: string): never => {
  throw new Error(
    `The data of ${name} was used after the run that handed it out: read queries.x.each() or queries.x.get(id) again in each run, or keep plain values from queries.x.rows()`
  )
}

/** A match used in a later run than the one that handed it out, or with a query that did not hand it out. */
export const staleMatch = (name: string): never => {
  throw new Error(
    `The data of ${name} was used after the run that handed it out, or with a match of another query: `
    + "resolve the entity with this query's get(id) in each run, or keep plain values from queries.x.rows()"
  )
}

/** A match cell whose entity was despawned or lost the component during a nested operation. */
export const staleEntity = (name: string, live: boolean): never => {
  throw new Error(
    `${name} was used for an entity ${live ? "that lost it" : "that was despawned"}: `
    + "to follow an entity across runs, keep its id and resolve it again with queries.x.get(id), which is fallible"
  )
}

/**
 * Validates raw input against a constructed component and writes it to `id` in `world`.
 * Backs `queries.x.setRaw(entity, slot, raw)` and `queries.x.updateRaw(match, slot, f)`.
 */
export const validateAndWriteRaw = (
  world: World,
  id: number,
  ordinal: number,
  constructor: Construction,
  raw: unknown
): Result.Result<void, unknown> => {
  const chunk = chunkOf(world, id)
  if (chunk === undefined) return staleEntity(nameAt(world, ordinal), false)
  if (chunk.arch.ordToLocal[ordinal] === -1) return staleEntity(nameAt(world, ordinal), true)
  const outcome = constructor.codec["~standard"].validate(raw)
  if (outcome instanceof Promise) {
    outcome.catch(() => {})
    return failedComponentWrite(world, ordinal, rawAsyncFailure)
  }
  if (outcome.issues !== undefined) return failedComponentWrite(world, ordinal, Result.failure({ _tag: "SchemaIssues", issues: outcome.issues }))
  writeChunkValueInTx(world, chunk, getRow(world, id), ordinal, outcome.value)
  if (world.stagedWrites.length > 0) refreshStagedRow(world, ordinal, id)
  return moved
}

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
  /** The rows of the batch the column was last handed out with: its `count`. The array can be longer (a direct column whose row past `count` was assigned by index). */
  rows: number
  readonly validateFn: Construction["codec"]["~standard"]["validate"]
  readonly plan: EntityStatePlan
}

/** {@link failedComponentWrite} for an entity state column: its component's name is read for a watcher only. */
const failedStateWrite = (world: World, meta: EntityStateMeta, failure: Result.Failure<unknown>): Result.Failure<unknown> => {
  const watch = world.failedWrite
  return watch === undefined ? failure : watch(meta.plan.component, failure)
}

/** The watched failure of an entity state `setRaw` the schema rejected, in a debug runtime. */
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
    // No test of the index here, unlike the methods that write: a second cold call in this method made a loop of
    // `get` up to three times slower on Node 24, and a read outside the rows changes nothing (it gives `undefined`,
    // as `column[index]` does).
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
      // A release runtime makes the failure here and nowhere else, as it did before there was a watcher: made
      // first and then handed on, it was allocated even when the caller only tested `ok` (about 5 ns a call).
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

/**
 * Binds `EntityStateColumn` prototype and non-enumerable metadata onto a live chunk column array
 * (zero Proxy traps, native V8 FAST_ELEMENTS indexing + monomorphic methods).
 */
export const bindDirectEntityStateColumn = (
  col: Array<unknown>,
  world: World,
  chunk: Chunk,
  colIdx: number,
  serial: number,
  constructor: Construction,
  plan: EntityStatePlan,
  rows: number
): unknown => {
  const es = col as EntityStateArray
  if (es._es === undefined) {
    Object.setPrototypeOf(col, EntityStateColumn.prototype)
    Object.defineProperty(col, "_es", {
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
  return col
}

/**
 * Binds `EntityStateColumn` onto a staged batch buffer (zero Proxy traps). Its methods assign into the buffer like
 * an index assignment does: the buffer is already registered as a staged write for the rest of the transaction.
 */
export const bindStagedEntityStateColumn = (
  buf: Array<unknown>,
  world: World,
  serial: number,
  constructor: Construction,
  plan: EntityStatePlan,
  rows: number
): unknown => {
  const es = buf as EntityStateArray
  if (es._es === undefined) {
    Object.setPrototypeOf(buf, EntityStateColumn.prototype)
    Object.defineProperty(buf, "_es", {
      value: {
        world,
        chunk: undefined,
        colIdx: -1,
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
  return buf
}

/**
 * Indexed flat-array storage for runtime resources with integer-epoch
 * transaction journaling and unboxed `Float64Array` storage for numbers
 * (`present[slot] === 2`), eliminating `Map` lookups and HeapNumber boxes on
 * hot resource reads and writes.
 */
export interface SlotStore {
  readonly values: Array<unknown>
  readonly numbers: Float64Array
  /** `0` absent, `1` boxed value in `values`, `2` unboxed number in `numbers`. */
  readonly present: Uint8Array
  readonly savedIn: Int32Array
  /** Transaction id for which `numbers[slot]` is both journaled and current; `0` otherwise. */
  readonly numericTx: Int32Array
  readonly originals: Array<unknown>
  readonly originalNumbers: Float64Array
  readonly originalPresent: Uint8Array
  readonly dirty: Int32Array
  dirtyCount: number
  txId: number
}

export const makeSlotStore = (count: number): SlotStore => ({
  values: new Array<unknown>(count),
  numbers: new Float64Array(count),
  present: new Uint8Array(count),
  savedIn: new Int32Array(count),
  numericTx: new Int32Array(count),
  originals: new Array<unknown>(count),
  originalNumbers: new Float64Array(count),
  originalPresent: new Uint8Array(count),
  dirty: new Int32Array(count),
  dirtyCount: 0,
  txId: 0
})

export const readSlotValue = (store: SlotStore, slot: number): unknown => {
  const kind = store.present[slot]
  if (kind === 0) return undefined
  return kind === 2 ? store.numbers[slot] : store.values[slot]
}

export const readOriginalSlotValue = (store: SlotStore, slot: number): unknown =>
  store.originalPresent[slot] === 2 ? store.originalNumbers[slot] : store.originals[slot]

export const writeSlotDirect = (store: SlotStore, slot: number, value: unknown): void => {
  store.present[slot] = 1
  store.numericTx[slot] = 0
  store.values[slot] = value
}

class SlotReadCell {
  readonly values: Array<unknown>
  readonly numbers: Float64Array
  readonly present: Uint8Array
  readonly slot: number

  constructor(store: SlotStore, slot: number) {
    this.values = store.values
    this.numbers = store.numbers
    this.present = store.present
    this.slot = slot
  }

  get(): unknown {
    const slot = this.slot
    return this.present[slot] === 2 ? this.numbers[slot] : this.values[slot]
  }
}

export const journalSlot = (store: SlotStore, slot: number, tx: number): void => {
  store.savedIn[slot] = tx
  const kind = store.present[slot]!
  store.originalPresent[slot] = kind
  if (kind === 2) {
    store.originalNumbers[slot] = store.numbers[slot]!
  } else {
    store.originals[slot] = store.values[slot]
  }
  store.dirty[store.dirtyCount++] = slot
}

class SlotWriteCell extends WriteCellBase<unknown> {
  readonly store: SlotStore
  readonly values: Array<unknown>
  readonly numbers: Float64Array
  readonly present: Uint8Array
  readonly savedIn: Int32Array
  readonly numericTx: Int32Array
  readonly slot: number
  cachedRandom: unknown

  constructor(store: SlotStore, slot: number) {
    super()
    this.store = store
    this.values = store.values
    this.numbers = store.numbers
    this.present = store.present
    this.savedIn = store.savedIn
    this.numericTx = store.numericTx
    this.slot = slot
    this.cachedRandom = undefined
  }

  get(): unknown {
    const slot = this.slot
    return this.present[slot] === 2 ? this.numbers[slot] : this.values[slot]
  }

  set(value: unknown): void {
    const slot = this.slot
    const store = this.store
    const tx = store.txId
    if (this.savedIn[slot] !== tx) journalSlot(store, slot, tx)
    this.present[slot] = 1
    this.numericTx[slot] = 0
    this.values[slot] = value
  }
}

export interface SlotBacking {
  readonly store: SlotStore
  readonly slot: number
  cachedRandom: unknown
}

/** Exposes the backing slot of a runtime resource `WriteCell` for unboxed numeric writers such as `Random.draw`. */
export const slotOf = (cell: unknown): SlotBacking | undefined =>
  cell instanceof SlotWriteCell ? cell : undefined

class ConstructedSlotWriteCell extends SlotWriteCell {
  readonly validateFn: Construction["codec"]["~standard"]["validate"]

  constructor(store: SlotStore, slot: number, constructor: Construction) {
    super(store, slot)
    this.validateFn = constructor.codec["~standard"].validate
  }

  setRaw(raw: unknown): Result.Result<void, unknown> {
    const outcome = this.validateFn(raw)
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return this.failed(rawAsyncFailure)
    }
    if (outcome.issues !== undefined) {
      return this.failed(Result.failure({ _tag: "SchemaIssues", issues: outcome.issues }))
    }
    this.set(outcome.value)
    return moved
  }

  updateRaw(f: (current: unknown) => unknown): Result.Result<void, unknown> {
    const outcome = this.validateFn(f(this.get()))
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return this.failed(rawAsyncFailure)
    }
    if (outcome.issues !== undefined) {
      return this.failed(Result.failure({ _tag: "SchemaIssues", issues: outcome.issues }))
    }
    this.set(outcome.value)
    return moved
  }

  /** What a raw write that failed returns: the failure. Called only after the schema rejected the value. */
  failed(failure: Result.Failure<unknown>): Result.Failure<unknown> {
    return failure
  }
}

class FreezingSlotWriteCell extends SlotWriteCell {
  readonly freeze: (value: unknown) => void

  constructor(store: SlotStore, slot: number, freeze: (value: unknown) => void) {
    super(store, slot)
    this.freeze = freeze
  }

  override set(value: unknown): void {
    this.freeze(value)
    super.set(value)
  }
}

/**
 * The constructed resource cell of a debug runtime: it freezes what it
 * stores, and a rejected raw write goes through the runtime's watcher.
 */
class DebugConstructedSlotWriteCell extends ConstructedSlotWriteCell {
  readonly subject: string
  readonly watch: WatchFailure
  readonly freeze: (value: unknown) => void

  constructor(store: SlotStore, slot: number, constructor: Construction, subject: string, watch: WatchFailure, freeze: (value: unknown) => void) {
    super(store, slot, constructor)
    this.subject = subject
    this.watch = watch
    this.freeze = freeze
  }

  override set(value: unknown): void {
    this.freeze(value)
    super.set(value)
  }

  override failed(failure: Result.Failure<unknown>): Result.Failure<unknown> {
    return this.watch(this.subject, failure)
  }
}

export const slotRead = (store: SlotStore, slot: number): { get(): unknown } =>
  new SlotReadCell(store, slot)

/** `debug` is a debug runtime's name of the resource, watcher of rejected raw writes, and value freezer. A release runtime passes none. */
export const slotWrite = (
  store: SlotStore,
  slot: number,
  debug: { readonly subject: string; readonly watch: WatchFailure; readonly freeze: (value: unknown) => void } | undefined,
  constructor: Construction | undefined
): WriteCellBase<unknown> => {
  if (constructor !== undefined) {
    return debug !== undefined
      ? new DebugConstructedSlotWriteCell(store, slot, constructor, debug.subject, debug.watch, debug.freeze)
      : new ConstructedSlotWriteCell(store, slot, constructor)
  }
  return debug !== undefined ? new FreezingSlotWriteCell(store, slot, debug.freeze) : new SlotWriteCell(store, slot)
}

class StoreReadCell {
  readonly store: Map<symbol, unknown>
  readonly key: symbol

  constructor(store: Map<symbol, unknown>, key: symbol) {
    this.store = store
    this.key = key
  }

  get(): unknown {
    return this.store.get(this.key)
  }
}

class StoreWriteCell extends WriteCellBase<unknown> {
  readonly store: Map<symbol, unknown>
  readonly key: symbol
  readonly write: (key: symbol, value: unknown) => void

  constructor(store: Map<symbol, unknown>, key: symbol, write: (key: symbol, value: unknown) => void) {
    super()
    this.store = store
    this.key = key
    this.write = write
  }

  get(): unknown {
    return this.store.get(this.key)
  }

  set(value: unknown): void {
    this.write(this.key, value)
  }
}

export const storeRead = (store: Map<symbol, unknown>, key: symbol): { get(): unknown } =>
  new StoreReadCell(store, key)

export const storeWrite = (
  store: Map<symbol, unknown>,
  key: symbol,
  write: (key: symbol, value: unknown) => void,
  constructor: Construction | undefined
): WriteCellBase<unknown> => {
  const cell = new StoreWriteCell(store, key, write)
  return constructor === undefined ? cell : withConstructor(cell, constructor)
}
