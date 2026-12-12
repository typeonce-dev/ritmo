/**
 * Cells behind single-entity query matches (`single()`, `singleOptional()`,
 * `get(id)`), entity-state batch columns, and runtime resources.
 */
import * as Result from "../Result.ts"
import type { Construction } from "./schema.ts"
import { deepFreeze } from "./freeze.ts"
import { emptyStates } from "./states.ts"
import type { Chunk, World } from "./world.ts"

const rawAsyncFailure = Object.freeze(Result.failure({
  _tag: "SchemaIssues",
  issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
}))

// Every successful move returns the same value: a per-entity move in a hot loop allocates no result.
export const moved: Result.Result<void, never> = Object.freeze(Result.success(undefined))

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

type EntityStateMismatch = {
  readonly _tag: "EntityStateMismatch"
  readonly component: string
  readonly expected: string
  readonly actual: string
}

/** A batch or match used in a later run than the one that handed it out. */
export const staleRun = (name: string): never => {
  throw new Error(
    `The data of ${name} was used after the run that handed it out: read queries.x.each() or queries.x.get(id) again in each run, or keep plain values from queries.x.rows()`
  )
}

/** A match cell whose entity was despawned or lost the component during a nested operation. */
export const staleEntity = (name: string, live: boolean): never => {
  throw new Error(
    `${name} was used for an entity ${live ? "that lost it" : "that was despawned"}: `
    + "to follow an entity across runs, keep its id and resolve it again with queries.x.get(id), which is fallible"
  )
}

const resolveMatchChunk = (world: World, id: number, ordinal: number, serial: number): Chunk => {
  if (world.invocation.serial !== serial && !world.isRunActive(serial)) return staleRun(world.nameAt(ordinal))
  if (world.hasDirtyStaging()) world.flushDirtyStaging()
  const chunk = world.chunkOf(id)
  if (chunk === undefined) return staleEntity(world.nameAt(ordinal), false)
  if (chunk.arch.ordToLocal[ordinal] === -1) return staleEntity(world.nameAt(ordinal), true)
  return chunk
}

const readMatchDirect = (world: World, id: number, ordinal: number, serial: number): unknown => {
  const chunk = resolveMatchChunk(world, id, ordinal, serial)
  return world.readChunkValue(chunk, world.rowOf(id), ordinal)
}

const writeMatchDirect = (world: World, id: number, ordinal: number, serial: number, value: unknown): void => {
  const chunk = resolveMatchChunk(world, id, ordinal, serial)
  world.writeChunkValueInTx(chunk, world.rowOf(id), ordinal, value)
}

/** Fast inlineable single-entity read cell for scalar components on `QueryMatch.data`. */
export class MatchScalarReadCell {
  readonly world: World
  readonly id: number
  readonly chunk: Chunk
  readonly colIdx: number
  readonly ordinal: number
  readonly serial: number

  constructor(world: World, id: number, chunk: Chunk, colIdx: number, ordinal: number, serial: number) {
    this.world = world
    this.id = id
    this.chunk = chunk
    this.colIdx = colIdx
    this.ordinal = ordinal
    this.serial = serial
  }

  get(): unknown {
    const w = this.world
    const ch = this.chunk
    if (w.invocation.serial !== this.serial || !ch.live || w.hasDirtyStaging()) {
      return readMatchDirect(w, this.id, this.ordinal, this.serial)
    }
    const r = w.rowOf(this.id)
    if (ch.ids[r] !== this.id) return readMatchDirect(w, this.id, this.ordinal, this.serial)
    return ch.cols[this.colIdx]![r]
  }
}

/** Single-entity read cell for `QueryMatch.data`. */
class MatchReadCell {
  readonly world: World
  readonly id: number
  readonly ordinal: number
  readonly serial: number

  constructor(world: World, id: number, ordinal: number, serial: number) {
    this.world = world
    this.id = id
    this.ordinal = ordinal
    this.serial = serial
  }

  get(): unknown {
    return readMatchDirect(this.world, this.id, this.ordinal, this.serial)
  }
}

/** Single-entity write cell for `QueryMatch.data` (uses sparse single-row undo). */
export class MatchWriteCell extends WriteCellBase<unknown> {
  readonly world: World
  readonly id: number
  readonly ordinal: number
  readonly serial: number

  constructor(world: World, id: number, ordinal: number, serial: number) {
    super()
    this.world = world
    this.id = id
    this.ordinal = ordinal
    this.serial = serial
  }

  get(): unknown {
    return readMatchDirect(this.world, this.id, this.ordinal, this.serial)
  }

  set(value: unknown): void {
    writeMatchDirect(this.world, this.id, this.ordinal, this.serial, value)
  }

  override update(f: (current: unknown) => unknown): void {
    writeMatchDirect(this.world, this.id, this.ordinal, this.serial, f(readMatchDirect(this.world, this.id, this.ordinal, this.serial)))
  }
}

export class MatchConstructedWriteCell extends MatchWriteCell {
  readonly validateFn: Construction["codec"]["~standard"]["validate"]

  constructor(world: World, id: number, ordinal: number, serial: number, constructor: Construction) {
    super(world, id, ordinal, serial)
    this.validateFn = constructor.codec["~standard"].validate
  }

  setRaw(raw: unknown): Result.Result<void, unknown> {
    const chunk = resolveMatchChunk(this.world, this.id, this.ordinal, this.serial)
    const outcome = this.validateFn(raw)
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return rawAsyncFailure
    }
    if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
    this.world.writeChunkValueInTx(chunk, this.world.rowOf(this.id), this.ordinal, outcome.value)
    return moved
  }

  updateRaw(f: (current: unknown) => unknown): Result.Result<void, unknown> {
    return this.setRaw(f(this.get()))
  }
}

export class MatchEntityStateCell extends MatchConstructedWriteCell {
  readonly plan: EntityStatePlan

  constructor(world: World, id: number, ordinal: number, serial: number, constructor: Construction, plan: EntityStatePlan) {
    super(world, id, ordinal, serial, constructor)
    this.plan = plan
  }

  transition(move: { readonly from: string; readonly to: string; readonly data?: object }): Result.Result<void, EntityStateMismatch> {
    const actual = (this.get() as { readonly _tag: string })._tag
    if (actual !== move.from) {
      return Result.failure({ _tag: "EntityStateMismatch", component: this.plan.component, expected: move.from, actual })
    }
    const next = move.data === undefined ? this.plan.empty.get(move.to) ?? { _tag: move.to } : { _tag: move.to, ...move.data }
    this.set(next)
    return moved
  }

  override update(change: unknown): unknown {
    const req = change as { readonly state: string; readonly data: (current: object) => object }
    const current = this.get() as { readonly _tag: string }
    if (current._tag !== req.state) {
      return Result.failure({ _tag: "EntityStateMismatch", component: this.plan.component, expected: req.state, actual: current._tag })
    }
    this.set({ _tag: req.state, ...req.data(current) })
    return moved
  }
}

export const matchReadCell = (world: World, id: number, ordinal: number, serial: number): { get(): unknown } =>
  new MatchReadCell(world, id, ordinal, serial)

export const matchWriteCell = (
  world: World,
  id: number,
  ordinal: number,
  serial: number,
  constructor: Construction | undefined,
  entityState: EntityStatePlan | undefined
): unknown => {
  if (entityState !== undefined && constructor !== undefined) {
    return new MatchEntityStateCell(world, id, ordinal, serial, constructor, entityState)
  }
  if (constructor !== undefined) {
    return new MatchConstructedWriteCell(world, id, ordinal, serial, constructor)
  }
  return new MatchWriteCell(world, id, ordinal, serial)
}

export const matchRelationCell = <T>(
  world: World,
  id: number,
  serial: number,
  name: string,
  required: boolean,
  read: (id: number) => T | undefined
): { get(): T | undefined } => ({
  get() {
    if (world.invocation.serial !== serial && !world.isRunActive(serial)) staleRun(name)
    if (!world.isLive(id)) staleEntity(name, false)
    const value = read(id)
    if (value === undefined && required) staleEntity(name, true)
    return value
  }
})

/**
 * Validates raw input against a constructed component and writes it to `id` in `world`.
 * Backs `queries.x.setRaw(entity, slot, raw)`.
 */
export const validateAndWriteRaw = (
  world: World,
  id: number,
  ordinal: number,
  constructor: Construction,
  raw: unknown
): Result.Result<void, unknown> => {
  if (world.hasDirtyStaging()) world.flushDirtyStaging()
  const chunk = world.chunkOf(id)
  if (chunk === undefined) return staleEntity(world.nameAt(ordinal), false)
  if (chunk.arch.ordToLocal[ordinal] === -1) return staleEntity(world.nameAt(ordinal), true)
  const outcome = constructor.codec["~standard"].validate(raw)
  if (outcome instanceof Promise) {
    outcome.catch(() => {})
    return rawAsyncFailure
  }
  if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
  world.writeChunkValueInTx(chunk, world.rowOf(id), ordinal, outcome.value)
  return moved
}

interface EntityStateMeta {
  readonly world: World
  readonly chunk: Chunk | undefined
  readonly colIdx: number
  serial: number
  readonly markWritable: (() => void) | undefined
  readonly validateFn: Construction["codec"]["~standard"]["validate"]
  readonly plan: EntityStatePlan
}

interface EntityStateArray extends Array<unknown> {
  _es: EntityStateMeta
}

class EntityStateColumn extends Array<unknown> {
  declare _es: EntityStateMeta

  get(index: number): unknown {
    const m = this._es
    if (m.world.invocation.serial !== m.serial && !m.world.isRunActive(m.serial)) staleRun(m.plan.component)
    return this[index]
  }

  set(index: number, value: unknown): void {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !w.isRunActive(m.serial)) staleRun(m.plan.component)
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) w.saveChunkColumn(m.chunk, m.colIdx)
    } else if (m.markWritable !== undefined) {
      m.markWritable()
    }
    if (w.freezesValues) deepFreeze(value)
    this[index] = value
  }

  setRaw(index: number, raw: unknown): Result.Result<void, unknown> {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !w.isRunActive(m.serial)) staleRun(m.plan.component)
    const outcome = m.validateFn(raw)
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return rawAsyncFailure
    }
    if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) w.saveChunkColumn(m.chunk, m.colIdx)
    } else if (m.markWritable !== undefined) {
      m.markWritable()
    }
    if (w.freezesValues) deepFreeze(outcome.value)
    this[index] = outcome.value
    return moved
  }

  transition(index: number, move: { readonly from: string; readonly to: string; readonly data?: object }): Result.Result<void, EntityStateMismatch> {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !w.isRunActive(m.serial)) staleRun(m.plan.component)
    const current = this[index] as { readonly _tag: string }
    if (current._tag !== move.from) {
      return Result.failure({ _tag: "EntityStateMismatch", component: m.plan.component, expected: move.from, actual: current._tag })
    }
    const next = move.data === undefined ? m.plan.empty.get(move.to) ?? { _tag: move.to } : { _tag: move.to, ...move.data }
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) w.saveChunkColumn(m.chunk, m.colIdx)
    } else if (m.markWritable !== undefined) {
      m.markWritable()
    }
    if (w.freezesValues) deepFreeze(next)
    this[index] = next
    return moved
  }

  update(index: number, change: { readonly state: string; readonly data: (current: object) => object }): Result.Result<void, EntityStateMismatch> {
    const m = this._es
    const w = m.world
    if (w.invocation.serial !== m.serial && !w.isRunActive(m.serial)) staleRun(m.plan.component)
    const current = this[index] as { readonly _tag: string }
    if (current._tag !== change.state) {
      return Result.failure({ _tag: "EntityStateMismatch", component: m.plan.component, expected: change.state, actual: current._tag })
    }
    const next = { _tag: change.state, ...change.data(current) }
    if (m.chunk !== undefined) {
      const tx = w.transactionState
      if (tx.active && m.chunk.colSavedIn[m.colIdx] !== tx.id) w.saveChunkColumn(m.chunk, m.colIdx)
    } else if (m.markWritable !== undefined) {
      m.markWritable()
    }
    if (w.freezesValues) deepFreeze(next)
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
  plan: EntityStatePlan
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
        markWritable: undefined,
        validateFn: constructor.codec["~standard"].validate,
        plan
      },
      writable: true,
      configurable: true,
      enumerable: false
    })
  } else {
    es._es.serial = serial
  }
  return col
}

/**
 * Binds `EntityStateColumn` onto a staged batch buffer (zero Proxy traps).
 */
export const bindStagedEntityStateColumn = (
  buf: Array<unknown>,
  world: World,
  markWritable: () => void,
  serial: number,
  constructor: Construction,
  plan: EntityStatePlan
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
        markWritable,
        validateFn: constructor.codec["~standard"].validate,
        plan
      },
      writable: true,
      configurable: true,
      enumerable: false
    })
  } else {
    es._es.serial = serial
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
      return rawAsyncFailure
    }
    if (outcome.issues !== undefined) {
      return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
    }
    this.set(outcome.value)
    return moved
  }

  updateRaw(f: (current: unknown) => unknown): Result.Result<void, unknown> {
    const outcome = this.validateFn(f(this.get()))
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return rawAsyncFailure
    }
    if (outcome.issues !== undefined) {
      return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
    }
    this.set(outcome.value)
    return moved
  }
}

class FreezingSlotWriteCell extends SlotWriteCell {
  override set(value: unknown): void {
    deepFreeze(value)
    super.set(value)
  }
}

class FreezingConstructedSlotWriteCell extends ConstructedSlotWriteCell {
  override set(value: unknown): void {
    deepFreeze(value)
    super.set(value)
  }
}

export const slotRead = (store: SlotStore, slot: number): { get(): unknown } =>
  new SlotReadCell(store, slot)

export const slotWrite = (
  store: SlotStore,
  slot: number,
  freezes: boolean,
  constructor: Construction | undefined
): WriteCellBase<unknown> => {
  if (constructor !== undefined) {
    return freezes
      ? new FreezingConstructedSlotWriteCell(store, slot, constructor)
      : new ConstructedSlotWriteCell(store, slot, constructor)
  }
  return freezes ? new FreezingSlotWriteCell(store, slot) : new SlotWriteCell(store, slot)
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
