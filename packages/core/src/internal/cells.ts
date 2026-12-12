/**
 * Slot accessors behind a query's `data`, and cells behind resources and states.
 *
 * A query makes one accessor per selection slot and hands it the entity (its
 * record) on each access, so no object exists per entity. Every read goes to
 * live storage (the component's store pages).
 */
import * as Result from "../Result.ts"
import type { Construction } from "./schema.ts"
import { deepFreeze } from "./freeze.ts"
import { emptyStates } from "./states.ts"
import type { EntityRecord, Page, World } from "./world.ts"
import { ABSENT, beforeNumbersOf, beforeValuesOf, hasOrdinal, numbersOf, PAGE_BITS, PAGE_MASK, PAGE_SIZE, PRESENT } from "./world.ts"

const rawAsyncFailure = Object.freeze(Result.failure({
  _tag: "SchemaIssues",
  issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
}))

// Every successful move returns the same value: a per-entity move in a hot loop allocates no result.
const moved: Result.Result<void, never> = Object.freeze(Result.success(undefined))

/**
 * Validation behavior shared by every writable store cell.
 */
abstract class WriteCellBase<T> {
  abstract get(): T
  abstract set(value: T): void

  /** Writes a validated candidate only on success. Backs `setRaw` / `updateRaw`. */
  writeResult<E>(result: Result.Result<T, E>): Result.Result<void, E> {
    if (!result.ok) {
      return Result.failure(result.error)
    }
    this.set(result.value)
    return moved
  }

  update(f: (current: T) => T): void {
    this.set(f(this.get()))
  }
}

/**
 * Adds raw-validation helpers for values owned by constructed descriptors.
 * Invokes the Standard Schema validator directly so successful writes do not
 * allocate a throwaway `Result.success` wrapper.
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

/** What the write slot of an entity state component needs: its name, and the shared value of each data-less state. */
export interface EntityStatePlan {
  readonly component: string
  readonly empty: ReadonlyMap<string, { readonly _tag: string }>
}

export const entityStatePlan = (component: string, states: Parameters<typeof emptyStates>[0]): EntityStatePlan => ({
  component,
  empty: emptyStates(states)
})

type EntityStateMismatch = { readonly _tag: "EntityStateMismatch"; readonly component: string; readonly expected: string; readonly actual: string }

/** Shared by slots from exactly one invocation. */
export interface Stamp {
  readonly owner: EntityRecord["block"]["nameAt"] | undefined
}

// Each populated block has a unique identity. A hit proves ownership and
// liveness together, since dead records have a distinct block and expired
// accessors forget their block. A miss also validates the invocation.
const invalidAccess = (record: EntityRecord, stamp: Stamp, ordinal: number): never => {
  if (stamp.owner === undefined) staleRun(record.block.nameAt(ordinal))
  if (!record.block.live) staleEntity(record.block.nameAt(ordinal), record)
  throw new Error("An entity was used with data of a runtime it does not belong to")
}

const addressOf = (record: EntityRecord, stamp: Stamp, ordinal: number): number =>
  record.block.live && record.block.nameAt === stamp.owner
    ? record.address
    : invalidAccess(record, stamp, ordinal)

/** A slot used in a later run than the one that handed it out. */
export const staleRun = (name: string): never => {
  throw new Error(
    `The data of ${name} was used after the run that handed it out: read queries.x.data again in each run, or keep plain values from queries.x.rows()`
  )
}

/**
 * A required slot is empty only when its entity outlived what the query proved:
 * it was despawned, or lost the component. Reading would hand out the internal
 * marker as a value, and writing would put the component back without the insert
 * path, so both fail loudly instead. `name` is the slot's component or relation;
 * a debug runtime's `data` throws it too for a despawned entity whose id is used
 * again.
 */
export const staleEntity = (name: string, record: EntityRecord): never => {
  throw new Error(
    `${name} was used for an entity ${record.block.live ? "that lost it" : "that was despawned"}: `
    + "to follow an entity across runs, keep its id and resolve it again with queries.x.get(id), which is fallible"
  )
}

/** A slot access that failed its one hot-path check: the component is gone, or the slot is from another run. */
const invalid = (record: EntityRecord, ordinal: number, value: unknown): never =>
  value === ABSENT ? staleEntity(record.block.nameAt(ordinal), record) : staleRun(record.block.nameAt(ordinal))

// `typeof` first: an object or string value skips the comparison with the imported marker.
const isPresent = (value: unknown): boolean => typeof value === "symbol" && value === PRESENT

/**
 * A slot's number is about to be replaced by another kind of value. Saved as a
 * number, it moves to `before`, since a slot saved as a number still holds
 * one; `numbers` holds NaN for a slot without a number. Kept out of `write` so
 * the common writes stay small enough to inline.
 */
const replaceNumber = (page: Page, slot: number): void => {
  const before = beforeValuesOf(page)
  if (isPresent(before[slot])) {
    before[slot] = page.beforeNumbers![slot]
    page.savedObjects = true
  }
  page.numbers[slot] = NaN
}

/**
 * Writes a component value: the general path. Inside a transaction the first
 * write to a slot keeps its old value, and commit stamps what changed. A slot
 * without a value means the entity lost its component, and a stamp from another
 * run means the accessor outlived its run: the first is the more specific cause.
 * A number goes unboxed into the page's `numbers`, so writing one allocates nothing.
 */
const write = (world: World, page: Page, slot: number, value: unknown, record: EntityRecord, ordinal: number, stamp: Stamp): void => {
  const values = page.values
  const current = values[slot]
  if (current === ABSENT || stamp.owner === undefined) invalid(record, ordinal, current)
  const transaction = world.transactionState
  if (!transaction.active) return world.writeOutsideTransaction(page, slot, value)
  if (page.savedIn !== transaction.id) world.touchPage(page)
  // The slot's first write in the transaction keeps its old value for commit and rollback.
  const saved = page.saved
  const word = slot >>> 5
  const bit = 1 << (slot & 31)
  if ((saved[word]! & bit) === 0) {
    saved[word] = saved[word]! | bit
    if (isPresent(current)) {
      beforeNumbersOf(page)[slot] = page.numbers[slot]!
    } else {
      beforeValuesOf(page)[slot] = current
      page.savedObjects = true
    }
  }
  if (typeof value === "number") {
    if (isPresent(current)) {
      page.numbers[slot] = value
    } else {
      numbersOf(page)[slot] = value
      values[slot] = PRESENT
    }
  } else {
    page.numericOnly = false
    if (isPresent(current)) replaceNumber(page, slot)
    values[slot] = value
  }
}

/**
 * A slot read off the hot path: the slot holds a marker (`PRESENT` for a number
 * in `numbers`, `ABSENT`) or a symbol value, or the number is NaN.
 */
const readMarked = (page: Page, slot: number, record: EntityRecord, ordinal: number, stamp: Stamp): unknown => {
  const value = page.values[slot]
  if (value === ABSENT || stamp.owner === undefined) return invalid(record, ordinal, value)
  return value === PRESENT ? page.numbers[slot] : value
}

const unbound = Symbol("unbound")
const noNumbers = new Float64Array(PAGE_SIZE).fill(NaN)
const noSaved = new Uint32Array(PAGE_SIZE >>> 5)
const noValues: Array<unknown> = Array.from({ length: PAGE_SIZE }, () => ABSENT)

/**
 * An entity whose page is not in the store: a page leaves its store when it
 * empties, so an entity kept past its run that was despawned or lost the
 * component finds none; one that holds the component is from another runtime.
 * Kept out of `pageOfEntity` so the accessors' hot path stays small enough to
 * inline.
 */
const missingPage = (record: EntityRecord, ordinal: number): never => {
  if (!record.block.live || !hasOrdinal(record, ordinal)) staleEntity(record.block.nameAt(ordinal), record)
  throw new Error(`An entity was used with the data of ${record.block.nameAt(ordinal)} of a runtime it does not belong to: an entity is valid in the runtime whose query produced it`)
}

/**
 * The page of an entity, for an accessor entering it.
 */
const pageOfEntity = (pages: Array<Page | undefined>, index: number, record: EntityRecord, ordinal: number, stamp: Stamp): Page => {
  // Live blocks use their world's nameAt. Tombstones have their own
  // diagnostic function, and expired stamps have no owner.
  if (record.block.nameAt !== stamp.owner) invalidAccess(record, stamp, ordinal)
  const page = pages[index]
  if (page === undefined) missingPage(record, ordinal)
  return page!
}

/*
 * Accessors come in two classes per access, picked by the values a query's
 * entities hold when it makes them: one over numbers, one over any other value.
 * Both read and write every value, so a slot that changes kind stays correct;
 * the split keeps each class's hot path seeing one kind.
 *
 * An entity comes in id order, so an accessor keeps the page it is on. A page's
 * arrays only change between runs, except that the first number on a page
 * creates its `numbers`: a read then misses into `readMarked`, and a write takes
 * `slowSet`, which forgets the page.
 */
class ReadAccessor {
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  block: EntityRecord["block"] | typeof unbound = unbound
  values: Array<unknown> = noValues

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.block = unbound
  }

  enter(address: number, record: EntityRecord): void {
    this.values = pageOfEntity(this.pages, address >>> PAGE_BITS, record, this.ordinal, this.stamp).values
    this.block = record.block
  }

  get(record: EntityRecord): unknown {
    const id = record.address
    if (record.block !== this.block) this.enter(id, record)
    const value = this.values[id & PAGE_MASK]
    if (typeof value !== "symbol") return value
    return readMarked(this.pages[id >>> PAGE_BITS]!, id & PAGE_MASK, record, this.ordinal, this.stamp)
  }
}

class NumberReadAccessor {
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  block: EntityRecord["block"] | typeof unbound = unbound
  numbers: Float64Array = noNumbers

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.block = unbound
  }

  enter(index: number, record: EntityRecord): void {
    this.numbers = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp).numbers
    this.block = record.block
  }

  get(record: EntityRecord): unknown {
    const id = record.address
    if (record.block !== this.block) this.enter(id >>> PAGE_BITS, record)
    const value = this.numbers[id & PAGE_MASK]!
    if (value === value) return value
    return readMarked(this.pages[id >>> PAGE_BITS]!, id & PAGE_MASK, record, this.ordinal, this.stamp)
  }
}

class WriteAccessorBase extends ReadAccessor {
  readonly world: World
  // The page the running transaction has registered, with the arrays a write uses: reads move their own.
  writeBlock: EntityRecord["block"] | typeof unbound = unbound
  writeValues: Array<unknown> = noValues
  saved: Uint32Array = noSaved
  before: Array<unknown> = noValues

  constructor(world: World, ordinal: number, stamp: Stamp) {
    super(world, ordinal, stamp)
    this.world = world
  }

  override reset(): void {
    this.block = unbound
    this.writeBlock = unbound
  }

  enterWrite(index: number, record: EntityRecord): boolean {
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const world = this.world
    const transaction = world.transactionState
    if (!transaction.active) return false
    if (page.savedIn !== transaction.id) world.touchPage(page)
    // Commit checks `before` per slot on this page from now on.
    page.savedObjects = true
    this.writeBlock = record.block
    this.writeValues = page.values
    this.saved = page.saved
    this.before = beforeValuesOf(page)
    return true
  }

  set(record: EntityRecord, value: unknown): void {
    const id = record.address
    if (record.block !== this.writeBlock && !this.enterWrite(id >>> PAGE_BITS, record)) return this.slowSet(record, value)
    const slot = id & PAGE_MASK
    const values = this.writeValues
    const old = values[slot]
    // A marker (absent, or a number kept unboxed) or a number written: the general path.
    if (typeof old === "symbol" || typeof value === "number") return this.slowSet(record, value)
    const saved = this.saved
    const word = slot >>> 5
    const bit = 1 << (slot & 31)
    const bits = saved[word]!
    if ((bits & bit) === 0) {
      saved[word] = bits | bit
      this.before[slot] = old
    }
    values[slot] = value
  }

  /** Every other write: the general path, then forget the page, whose arrays may have changed. */
  slowSet(record: EntityRecord, value: unknown): void {
    const id = addressOf(record, this.stamp, this.ordinal)
    write(this.world, this.pages[id >>> PAGE_BITS]!, id & PAGE_MASK, value, record, this.ordinal, this.stamp)
    this.reset()
  }
}

class WriteAccessor extends WriteAccessorBase {
  update(record: EntityRecord, f: (current: unknown) => unknown): void {
    this.set(record, f(this.get(record)))
  }
}

class NumberWriteAccessor extends NumberReadAccessor {
  readonly world: World
  // The page the running transaction has registered, with the arrays a write uses: reads move their own.
  writeBlock: EntityRecord["block"] | typeof unbound = unbound
  writeNumbers: Float64Array = noNumbers
  saved: Uint32Array = noSaved
  beforeNumbers: Float64Array = noNumbers

  constructor(world: World, ordinal: number, stamp: Stamp) {
    super(world, ordinal, stamp)
    this.world = world
  }

  override reset(): void {
    this.block = unbound
    this.writeBlock = unbound
  }

  /** Registers the page with the running transaction; false when none runs or the page holds no numbers yet. */
  enterWrite(index: number, record: EntityRecord): boolean {
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const world = this.world
    const transaction = world.transactionState
    if (!transaction.active) return false
    if (page.savedIn !== transaction.id) world.touchPage(page)
    if (page.beforeNumbers === undefined) return false
    this.writeBlock = record.block
    this.writeNumbers = page.numbers
    this.saved = page.saved
    this.beforeNumbers = page.beforeNumbers
    return true
  }

  set(record: EntityRecord, value: unknown): void {
    const id = record.address
    if (record.block !== this.writeBlock && !this.enterWrite(id >>> PAGE_BITS, record)) return this.slowSet(record, value)
    const slot = id & PAGE_MASK
    const numbers = this.writeNumbers
    const old = numbers[slot]!
    if (old !== old || typeof value !== "number") return this.slowSet(record, value)
    const saved = this.saved
    const word = slot >>> 5
    const bit = 1 << (slot & 31)
    const bits = saved[word]!
    if ((bits & bit) === 0) {
      saved[word] = bits | bit
      this.beforeNumbers[slot] = old
    }
    numbers[slot] = value
  }

  /** Every write that is not a number over a number: the general path, then forget the page, whose arrays may have changed. */
  slowSet(record: EntityRecord, value: unknown): void {
    const id = addressOf(record, this.stamp, this.ordinal)
    write(this.world, this.pages[id >>> PAGE_BITS]!, id & PAGE_MASK, value, record, this.ordinal, this.stamp)
    this.reset()
  }

  update(record: EntityRecord, f: (current: unknown) => unknown): void {
    this.set(record, f(this.get(record)))
  }
}

/** The accessors of a runtime made with `debug`: each freezes what it writes (`deepFreeze`). */
class FreezingWriteAccessor extends WriteAccessor {
  override set(record: EntityRecord, value: unknown): void {
    deepFreeze(value)
    super.set(record, value)
  }
}

class FreezingNumberWriteAccessor extends NumberWriteAccessor {
  override set(record: EntityRecord, value: unknown): void {
    deepFreeze(value)
    super.set(record, value)
  }
}

type AnyWriteAccessor = WriteAccessor | NumberWriteAccessor

/** The read accessor of a required slot. */
export const readAccessor = (world: World, ordinal: number, stamp: Stamp, numeric: boolean): { reset(): void } =>
  new (numeric ? NumberReadAccessor : ReadAccessor)(world, ordinal, stamp)

const plainWrite = (world: World, ordinal: number, stamp: Stamp, numeric: boolean): AnyWriteAccessor =>
  new (world.freezesValues
    ? (numeric ? FreezingNumberWriteAccessor : FreezingWriteAccessor)
    : (numeric ? NumberWriteAccessor : WriteAccessor))(world, ordinal, stamp)

/**
 * Adds `setRaw` and `updateRaw` for a component owned by a constructed descriptor.
 * Calls the Standard Schema validator directly to skip allocating a throwaway
 * `Result.success` wrapper per entity.
 */
type RawWriter = AnyWriteAccessor & { validateFn: Construction["codec"]["~standard"]["validate"] }

function setRaw(this: RawWriter, record: EntityRecord, raw: unknown): Result.Result<void, unknown> {
  addressOf(record, this.stamp, this.ordinal)
  const validate = this.validateFn
  const outcome = validate(raw)
  if (outcome instanceof Promise) {
    outcome.catch(() => {})
    return rawAsyncFailure
  }
  if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
  this.set(record, outcome.value)
  return moved
}

function updateRaw(this: RawWriter, record: EntityRecord, f: (current: unknown) => unknown): Result.Result<void, unknown> {
  return setRaw.call(this, record, f(this.get(record)))
}

const withRawWrites = <A extends AnyWriteAccessor>(accessor: A, constructor: Construction) =>
  Object.assign(accessor, { validateFn: constructor.codec["~standard"].validate, setRaw, updateRaw })

/**
 * The write accessor of an entity state component: extends `WriteAccessor`
 * directly to avoid wrapper indirection on `get`/`set`/`transition`/`update`.
 */
class EntityStateAccessor extends WriteAccessorBase {
  readonly validateFn: Construction["codec"]["~standard"]["validate"]
  readonly plan: EntityStatePlan

  constructor(world: World, ordinal: number, stamp: Stamp, decoder: Construction, plan: EntityStatePlan) {
    super(world, ordinal, stamp)
    this.validateFn = decoder.codec["~standard"].validate
    this.plan = plan
  }

  setRaw(record: EntityRecord, raw: unknown): Result.Result<void, unknown> {
    addressOf(record, this.stamp, this.ordinal)
    const outcome = this.validateFn(raw)
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return rawAsyncFailure
    }
    if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
    this.set(record, outcome.value)
    return moved
  }

  transition(record: EntityRecord, move: { readonly from: string; readonly to: string; readonly data?: object }): Result.Result<void, EntityStateMismatch> {
    const actual = (this.get(record) as { readonly _tag: string })._tag
    if (actual !== move.from) return this.mismatch(move.from, actual)
    const next = move.data === undefined ? this.plan.empty.get(move.to) ?? { _tag: move.to } : { _tag: move.to, ...move.data }
    this.set(record, next)
    return moved
  }

  update(record: EntityRecord, change: { readonly state: string; readonly data: (current: object) => object }): Result.Result<void, EntityStateMismatch> {
    const current = this.get(record) as { readonly _tag: string }
    if (current._tag !== change.state) return this.mismatch(change.state, current._tag)
    this.set(record, { _tag: change.state, ...change.data(current) })
    return moved
  }

  private mismatch(expected: string, actual: string): Result.Result<void, EntityStateMismatch> {
    return Result.failure({ _tag: "EntityStateMismatch", component: this.plan.component, expected, actual })
  }
}

class FreezingEntityStateAccessor extends EntityStateAccessor {
  override set(record: EntityRecord, value: unknown): void {
    deepFreeze(value)
    super.set(record, value)
  }
}

/** The write accessor of a required slot: plain, constructed, or entity state. */
export const writeAccessor = (
  world: World,
  ordinal: number,
  stamp: Stamp,
  numeric: boolean,
  constructor: Construction | undefined,
  entityState: EntityStatePlan | undefined
): { reset(): void } => {
  if (entityState !== undefined && constructor !== undefined) {
    return world.freezesValues
      ? new FreezingEntityStateAccessor(world, ordinal, stamp, constructor, entityState)
      : new EntityStateAccessor(world, ordinal, stamp, constructor, entityState)
  }
  const accessor = plainWrite(world, ordinal, stamp, numeric)
  return constructor === undefined ? accessor : withRawWrites(accessor, constructor)
}

/**
 * Monomorphic page-cached optional slot accessor: matches `ReadAccessor`'s
 * hot-path speed while returning `undefined` / `false` when the entity or page
 * lacks the component.
 */
class OptionalReadAccessor {
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  block: EntityRecord["block"] | typeof unbound = unbound
  values: Array<unknown> = noValues

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.block = unbound
  }

  enter(index: number, record: EntityRecord): void {
    addressOf(record, this.stamp, this.ordinal)
    const page = this.pages[index]
    this.values = page === undefined ? noValues : page.values
    this.block = record.block
  }

  get(record: EntityRecord): unknown {
    const id = record.address
    if (record.block !== this.block) this.enter(id >>> PAGE_BITS, record)
    const slot = id & PAGE_MASK
    const value = this.values[slot]
    if (typeof value !== "symbol") return value
    if (value === ABSENT) return undefined
    if (value === PRESENT) return this.pages[id >>> PAGE_BITS]!.numbers[slot]
    return value
  }

  has(record: EntityRecord): boolean {
    const id = record.address
    if (record.block !== this.block) this.enter(id >>> PAGE_BITS, record)
    return this.values[id & PAGE_MASK] !== ABSENT
  }
}

/** The accessor of an optional slot: `undefined` when the entity lacks the component. */
export const optionalAccessor = (world: World, ordinal: number, stamp: Stamp): { reset(): void; get(record: EntityRecord): unknown; has(record: EntityRecord): boolean } =>
  new OptionalReadAccessor(world, ordinal, stamp)

/**
 * The accessor of a relation slot: reads through `read`, which gives `undefined`
 * when the entity lacks the relation. A required slot throws then: its entity
 * outlived what the query proved.
 */
export const relationAccessor = <T>(stamp: Stamp, name: string, required: boolean, read: (id: number) => T | undefined): { get(record: EntityRecord): T | undefined; has(record: EntityRecord): boolean } => {
  const held = (record: EntityRecord): T | undefined => {
    if (stamp.owner === undefined) staleRun(name)
    if (!record.block.live) staleEntity(name, record)
    if (record.block.nameAt !== stamp.owner) throw new Error("An entity was used with data of a runtime it does not belong to")
    return read(record.id)
  }
  return {
    get: (record) => {
      const value = held(record)
      if (value === undefined && required) staleEntity(name, record)
      return value
    },
    has: (record) => held(record) !== undefined
  }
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

/**
 * A writable cell over resource or state storage. Writes go through `write`
 * so the runtime can journal them for rollback.
 */
export const storeWrite = (
  store: Map<symbol, unknown>,
  key: symbol,
  write: (key: symbol, value: unknown) => void,
  constructor: Construction | undefined
): WriteCellBase<unknown> => {
  const cell = new StoreWriteCell(store, key, write)
  return constructor === undefined ? cell : withConstructor(cell, constructor)
}
