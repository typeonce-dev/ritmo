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
import type { EntityRecord, Page, StructLayout, World } from "./world.ts"
import { ABSENT, beforeNumbersOf, hasOrdinal, matchesStructLayout, numbersOf, PAGE_BITS, PAGE_MASK, PAGE_SIZE, PRESENT, readStructSlot, slotPresent, writeStructSlot } from "./world.ts"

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

/**
 * Whether a query handed its `data` out in the running run, and the accessors
 * it made: the end of the run clears `live` and makes them forget their page
 * (`World.handOut`, `World.endRun`), so a kept one fails when it enters a page.
 */
export interface Stamp {
  live: boolean
  accessors?: ReadonlyArray<{ reset(): void }>
}

/** A slot used in a later run than the one that handed it out. */
const staleRun = (name: string): never => {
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
    `${name} was used for an entity ${record.alive ? "that lost it" : "that was despawned"}: `
    + "to follow an entity across runs, keep its id and resolve it again with queries.x.get(id), which is fallible"
  )
}

/** A slot access that failed its one hot-path check: the component is gone, or the slot is from another run. */
const invalid = (record: EntityRecord, ordinal: number, value: unknown): never =>
  value === ABSENT ? staleEntity(record.nameAt(ordinal), record) : staleRun(record.nameAt(ordinal))

// `typeof` first: an object or string value skips the comparison with the imported marker.
const isPresent = (value: unknown): boolean => typeof value === "symbol" && value === PRESENT

/**
 * A slot's number is about to be replaced by another kind of value. Saved as a
 * number, it moves to `before`, since a slot saved as a number still holds
 * one; `numbers` holds NaN for a slot without a number. Kept out of `write` so
 * the common writes stay small enough to inline.
 */
const replaceNumber = (page: Page, slot: number): void => {
  if (isPresent(page.before![slot])) {
    page.before![slot] = page.beforeNumbers![slot]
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
  if (page.structData !== undefined) {
    if (!slotPresent(page, slot)) staleEntity(record.nameAt(ordinal), record)
    if (!stamp.live) staleRun(record.nameAt(ordinal))
    const layout = world.structLayoutOf(ordinal)!
    if (matchesStructLayout(value, layout)) {
      const transaction = world.transactionState
      if (!transaction.active) return world.writeOutsideTransaction(page, slot, value)
      if (page.savedIn !== transaction.id) world.touchStructPage(page)
      writeStructSlot(page.structData, slot, value, layout)
      return
    }
    world.demoteStruct(ordinal)
  }
  const values = page.values
  const current = values[slot]
  if (current === ABSENT || !stamp.live) invalid(record, ordinal, current)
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
      page.before![slot] = current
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
    if (isPresent(current)) replaceNumber(page, slot)
    values[slot] = value
  }
}

/**
 * A slot read off the hot path: the slot holds a marker (`PRESENT` for a number
 * in `numbers`, `ABSENT`) or a symbol value, or the number is NaN, or the page
 * promoted to struct storage after this accessor was created.
 */
const readMarked = (world: World, page: Page, slot: number, record: EntityRecord, ordinal: number, stamp: Stamp): unknown => {
  if (page.structData !== undefined) {
    if (!slotPresent(page, slot)) staleEntity(record.nameAt(ordinal), record)
    if (!stamp.live) staleRun(record.nameAt(ordinal))
    return readStructSlot(page.structData, slot, world.structLayoutOf(ordinal)!)
  }
  const value = page.values[slot]
  if (value === ABSENT || !stamp.live) return invalid(record, ordinal, value)
  return value === PRESENT ? page.numbers[slot] : value
}

const noNumbers = new Float64Array(PAGE_SIZE).fill(NaN)
const noStruct2 = new Float64Array(PAGE_SIZE * 2).fill(NaN)
const noStruct3 = new Float64Array(PAGE_SIZE * 3).fill(NaN)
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
  if (!record.alive || !hasOrdinal(record, ordinal)) staleEntity(record.nameAt(ordinal), record)
  throw new Error(`An entity was used with the data of ${record.nameAt(ordinal)} of a runtime it does not belong to: an entity is valid in the runtime whose query produced it`)
}

/**
 * The page of an entity, for an accessor entering it: the one place a slot kept
 * past its run fails, since the end of a run makes every accessor forget its
 * page.
 */
const pageOfEntity = (pages: Array<Page | undefined>, index: number, record: EntityRecord, ordinal: number, stamp: Stamp): Page => {
  if (!stamp.live) staleRun(record.nameAt(ordinal))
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
  readonly world: World
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  pageIndex = -1
  values: Array<unknown> = noValues

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.world = world
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.pageIndex = -1
  }

  enter(index: number, record: EntityRecord): void {
    this.values = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp).values
    this.pageIndex = index
  }

  get(record: EntityRecord): unknown {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.pageIndex) this.enter(index, record)
    const value = this.values[id & PAGE_MASK]
    if (typeof value !== "symbol") return value
    return readMarked(this.world, this.pages[index]!, id & PAGE_MASK, record, this.ordinal, this.stamp)
  }
}

class NumberReadAccessor {
  readonly world: World
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  pageIndex = -1
  numbers: Float64Array = noNumbers

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.world = world
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.pageIndex = -1
  }

  enter(index: number, record: EntityRecord): void {
    this.numbers = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp).numbers
    this.pageIndex = index
  }

  get(record: EntityRecord): unknown {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.pageIndex) this.enter(index, record)
    const value = this.numbers[id & PAGE_MASK]!
    if (value === value) return value
    return readMarked(this.world, this.pages[index]!, id & PAGE_MASK, record, this.ordinal, this.stamp)
  }
}

class WriteAccessorBase extends ReadAccessor {
  // The page the running transaction has registered, with the arrays a write uses: reads move their own.
  writeIndex = -1
  writeValues: Array<unknown> = noValues
  saved: Uint32Array = noSaved
  before: Array<unknown> = noValues

  constructor(world: World, ordinal: number, stamp: Stamp) {
    super(world, ordinal, stamp)
  }

  override reset(): void {
    this.pageIndex = -1
    this.writeIndex = -1
  }

  enterWrite(index: number, record: EntityRecord): boolean {
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const world = this.world
    const transaction = world.transactionState
    if (!transaction.active) return false
    if (page.savedIn !== transaction.id) world.touchPage(page)
    // Commit checks `before` per slot on this page from now on.
    page.savedObjects = true
    this.writeIndex = index
    this.writeValues = page.values
    this.saved = page.saved
    this.before = page.before!
    return true
  }

  set(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.writeIndex && !this.enterWrite(index, record)) return this.slowSet(record, value)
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
    const id = record.id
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
  // The page the running transaction has registered, with the arrays a write uses: reads move their own.
  writeIndex = -1
  writeNumbers: Float64Array = noNumbers
  saved: Uint32Array = noSaved
  beforeNumbers: Float64Array = noNumbers

  constructor(world: World, ordinal: number, stamp: Stamp) {
    super(world, ordinal, stamp)
  }

  override reset(): void {
    this.pageIndex = -1
    this.writeIndex = -1
  }

  /** Registers the page with the running transaction; false when none runs or the page holds no numbers yet. */
  enterWrite(index: number, record: EntityRecord): boolean {
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const world = this.world
    const transaction = world.transactionState
    if (!transaction.active) return false
    if (page.savedIn !== transaction.id) world.touchPage(page)
    if (page.beforeNumbers === undefined) return false
    this.writeIndex = index
    this.writeNumbers = page.numbers
    this.saved = page.saved
    this.beforeNumbers = page.beforeNumbers
    return true
  }

  set(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.writeIndex && !this.enterWrite(index, record)) return this.slowSet(record, value)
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
    const id = record.id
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

// Local compile-time constants matching world.ts page geometry so TurboFan sees immediates instead of ESM namespace loads.
const P_BITS = 8
const P_SIZE = 256
const P_MASK = 255

/**
 * Accessors for components stored in hidden planar `Float64Array` struct pages.
 *
 * `StructXY*` and `StructXYZ*` materialize plain object literals with minimal
 * bytecode so V8 TurboFan inlines `get`/`set`/`update` + `enterWrite` and
 * Escape Analysis scalar-replaces both read values and the object returned by
 * `update((p) => ({ x: ..., y: ... }))` when they do not escape. First write
 * to a page saves the whole page as one `Float64Array.set` copy. Any
 * non-matching write demotes the store transparently to boxed storage.
 */
class StructXYReadAccessor {
  readonly world: World
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  pageIndex = -1
  data: Float64Array = noStruct2

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.world = world
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.pageIndex = -1
  }

  checkNaN(record: EntityRecord, index: number, slot: number): void {
    const page = this.pages[index]
    if (page === undefined || !this.stamp.live) staleRun(record.nameAt(this.ordinal))
    if ((page!.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
  }

  slowGet(record: EntityRecord, index: number): unknown {
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const slot = record.id & P_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
      return readStructSlot(page.structData, slot, this.world.structLayoutOf(this.ordinal)!)
    }
    return readMarked(this.world, page, slot, record, this.ordinal, this.stamp)
  }

  get(record: EntityRecord): unknown {
    const id = record.id
    const index = id >>> P_BITS
    if (index !== this.pageIndex) {
      const page = this.pages[index]
      if (page === undefined || !this.stamp.live || page.structData === undefined) return this.slowGet(record, index)
      this.data = page.structData
      this.pageIndex = index
    }
    const slot = id & P_MASK
    const data = this.data
    const x = data[slot]!
    if (x !== x) this.checkNaN(record, index, slot)
    return { x, y: data[P_SIZE + slot]! }
  }
}

class StructXYWriteAccessor extends StructXYReadAccessor {
  writeIndex = -1
  wdata: Float64Array = noStruct2

  override reset(): void {
    this.pageIndex = -1
    this.writeIndex = -1
  }

  enterWrite(index: number): void {
    const page = this.pages[index]
    const transaction = this.world.transactionState
    if (page === undefined || !this.stamp.live || page.structData === undefined || !transaction.active) {
      this.wdata = noStruct2
      this.writeIndex = -1
      return
    }
    if (page.savedIn !== transaction.id) this.world.touchStructPage(page)
    this.writeIndex = index
    this.wdata = page.structData
  }

  slowSet(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> P_BITS
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const slot = id & P_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
      const layout = this.world.structLayoutOf(this.ordinal)!
      if (matchesStructLayout(value, layout)) {
        const transaction = this.world.transactionState
        if (!transaction.active) {
          this.world.writeOutsideTransaction(page, slot, value)
        } else {
          if (page.savedIn !== transaction.id) this.world.touchStructPage(page)
          writeStructSlot(page.structData, slot, value, layout)
        }
        return
      }
      this.world.demoteStruct(this.ordinal)
    }
    write(this.world, page, slot, value, record, this.ordinal, this.stamp)
    this.reset()
  }

  set(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> P_BITS
    if (index !== this.writeIndex) this.enterWrite(index)
    const slot = id & P_MASK
    const data = this.wdata
    if (value !== null && typeof value === "object" && (value as { constructor?: unknown }).constructor === Object) {
      const x = (value as { readonly x?: unknown }).x
      const y = (value as { readonly y?: unknown }).y
      if (data[slot]! === data[slot]! && typeof x === "number" && typeof y === "number") {
        data[slot] = x
        data[P_SIZE + slot] = y
        return
      }
    }
    this.slowSet(record, value)
  }

  update(record: EntityRecord, f: (current: unknown) => unknown): void {
    this.set(record, f(this.get(record)))
  }
}

class ConstructedStructXYWriteAccessor extends StructXYWriteAccessor {
  readonly validateFn: Construction["codec"]["~standard"]["validate"]

  constructor(world: World, ordinal: number, stamp: Stamp, constructor: Construction) {
    super(world, ordinal, stamp)
    this.validateFn = constructor.codec["~standard"].validate
  }

  setRaw(record: EntityRecord, raw: unknown): Result.Result<void, unknown> {
    const outcome = this.validateFn(raw)
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return rawAsyncFailure
    }
    if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
    this.set(record, outcome.value)
    return moved
  }

  updateRaw(record: EntityRecord, f: (current: unknown) => unknown): Result.Result<void, unknown> {
    const outcome = this.validateFn(f(this.get(record)))
    if (outcome instanceof Promise) {
      outcome.catch(() => {})
      return rawAsyncFailure
    }
    if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
    this.set(record, outcome.value)
    return moved
  }
}

class StructXYZReadAccessor {
  readonly world: World
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  pageIndex = -1
  data: Float64Array = noStruct3

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.world = world
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.pageIndex = -1
  }

  checkNaN(record: EntityRecord, index: number, slot: number): void {
    const page = this.pages[index]
    if (page === undefined || !this.stamp.live) staleRun(record.nameAt(this.ordinal))
    if ((page!.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
  }

  slowGet(record: EntityRecord, index: number): unknown {
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const slot = record.id & PAGE_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
      return readStructSlot(page.structData, slot, this.world.structLayoutOf(this.ordinal)!)
    }
    return readMarked(this.world, page, slot, record, this.ordinal, this.stamp)
  }

  get(record: EntityRecord): unknown {
    const id = record.id
    const index = id >>> P_BITS
    if (index !== this.pageIndex) {
      const page = this.pages[index]
      if (page === undefined || !this.stamp.live || page.structData === undefined) return this.slowGet(record, index)
      this.data = page.structData
      this.pageIndex = index
    }
    const slot = id & P_MASK
    const data = this.data
    const x = data[slot]!
    if (x !== x) this.checkNaN(record, index, slot)
    return { x, y: data[P_SIZE + slot]!, z: data[(P_SIZE << 1) + slot]! }
  }
}

class StructXYZWriteAccessor extends StructXYZReadAccessor {
  writeIndex = -1
  wdata: Float64Array = noStruct3

  override reset(): void {
    this.pageIndex = -1
    this.writeIndex = -1
  }

  enterWrite(index: number): void {
    const page = this.pages[index]
    const transaction = this.world.transactionState
    if (page === undefined || !this.stamp.live || page.structData === undefined || !transaction.active) {
      this.wdata = noStruct3
      this.writeIndex = -1
      return
    }
    if (page.savedIn !== transaction.id) this.world.touchStructPage(page)
    this.writeIndex = index
    this.wdata = page.structData
  }

  slowSet(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> P_BITS
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const slot = id & P_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
      const layout = this.world.structLayoutOf(this.ordinal)!
      if (matchesStructLayout(value, layout)) {
        const transaction = this.world.transactionState
        if (!transaction.active) {
          this.world.writeOutsideTransaction(page, slot, value)
        } else {
          if (page.savedIn !== transaction.id) this.world.touchStructPage(page)
          writeStructSlot(page.structData, slot, value, layout)
        }
        return
      }
      this.world.demoteStruct(this.ordinal)
    }
    write(this.world, page, slot, value, record, this.ordinal, this.stamp)
    this.reset()
  }

  set(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> P_BITS
    if (index !== this.writeIndex) this.enterWrite(index)
    const slot = id & P_MASK
    const data = this.wdata
    if (value !== null && typeof value === "object" && (value as { constructor?: unknown }).constructor === Object) {
      const x = (value as { readonly x?: unknown }).x
      const y = (value as { readonly y?: unknown }).y
      const z = (value as { readonly z?: unknown }).z
      if (data[slot]! === data[slot]! && typeof x === "number" && typeof y === "number" && typeof z === "number") {
        data[slot] = x
        data[P_SIZE + slot] = y
        data[(P_SIZE << 1) + slot] = z
        return
      }
    }
    this.slowSet(record, value)
  }

  update(record: EntityRecord, f: (current: unknown) => unknown): void {
    this.set(record, f(this.get(record)))
  }
}

class StructGenericReadAccessor {
  readonly world: World
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  readonly layout: StructLayout
  pageIndex = -1
  data: Float64Array | undefined = undefined

  constructor(world: World, ordinal: number, stamp: Stamp, layout: StructLayout) {
    this.world = world
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
    this.layout = layout
  }

  reset(): void {
    this.pageIndex = -1
  }

  slowGet(record: EntityRecord, index: number): unknown {
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const slot = record.id & PAGE_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
      return readStructSlot(page.structData, slot, this.layout)
    }
    return readMarked(this.world, page, slot, record, this.ordinal, this.stamp)
  }

  get(record: EntityRecord): unknown {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.pageIndex) {
      const page = this.pages[index]
      if (page === undefined || !this.stamp.live || page.structData === undefined) return this.slowGet(record, index)
      this.data = page.structData
      this.pageIndex = index
    }
    const slot = id & PAGE_MASK
    const data = this.data!
    const v0 = data[slot]!
    if (v0 !== v0) return this.slowGet(record, index)
    return readStructSlot(data, slot, this.layout)
  }
}

class StructGenericWriteAccessor extends StructGenericReadAccessor {
  writeIndex = -1
  wdata: Float64Array | undefined = undefined

  override reset(): void {
    this.pageIndex = -1
    this.writeIndex = -1
  }

  enterWrite(index: number, _record: EntityRecord): boolean {
    const page = this.pages[index]
    if (page === undefined || !this.stamp.live || page.structData === undefined) return false
    const transaction = this.world.transactionState
    if (!transaction.active) return false
    if (page.savedIn !== transaction.id) this.world.touchStructPage(page)
    this.writeIndex = index
    this.wdata = page.structData
    return true
  }

  slowSet(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> PAGE_BITS
    const page = pageOfEntity(this.pages, index, record, this.ordinal, this.stamp)
    const slot = id & PAGE_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) staleEntity(record.nameAt(this.ordinal), record)
      if (matchesStructLayout(value, this.layout)) {
        const transaction = this.world.transactionState
        if (!transaction.active) {
          this.world.writeOutsideTransaction(page, slot, value)
        } else {
          if (page.savedIn !== transaction.id) this.world.touchStructPage(page)
          writeStructSlot(page.structData, slot, value, this.layout)
        }
        return
      }
      this.world.demoteStruct(this.ordinal)
    }
    write(this.world, page, slot, value, record, this.ordinal, this.stamp)
    this.reset()
  }

  set(record: EntityRecord, value: unknown): void {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.writeIndex && !this.enterWrite(index, record)) return this.slowSet(record, value)
    const slot = id & PAGE_MASK
    const data = this.wdata!
    if (data[slot]! === data[slot]! && matchesStructLayout(value, this.layout)) {
      writeStructSlot(data, slot, value, this.layout)
      return
    }
    this.slowSet(record, value)
  }

  update(record: EntityRecord, f: (current: unknown) => unknown): void {
    this.set(record, f(this.get(record)))
  }
}

type AnyWriteAccessor = WriteAccessor | NumberWriteAccessor | StructXYWriteAccessor | StructXYZWriteAccessor | StructGenericWriteAccessor

/** The read accessor of a required slot. */
export const readAccessor = (world: World, ordinal: number, stamp: Stamp, numeric: boolean, structLayout: StructLayout | undefined): { reset(): void } => {
  if (structLayout !== undefined) {
    if (structLayout.kind === "xy") return new StructXYReadAccessor(world, ordinal, stamp)
    if (structLayout.kind === "xyz") return new StructXYZReadAccessor(world, ordinal, stamp)
    return new StructGenericReadAccessor(world, ordinal, stamp, structLayout)
  }
  return new (numeric ? NumberReadAccessor : ReadAccessor)(world, ordinal, stamp)
}

const plainWrite = (world: World, ordinal: number, stamp: Stamp, numeric: boolean): WriteAccessor | NumberWriteAccessor =>
  new (world.freezesValues
    ? (numeric ? FreezingNumberWriteAccessor : FreezingWriteAccessor)
    : (numeric ? NumberWriteAccessor : WriteAccessor))(world, ordinal, stamp)

/**
 * Adds `setRaw` and `updateRaw` for a component owned by a constructed descriptor.
 * Calls the Standard Schema validator directly to skip allocating a throwaway
 * `Result.success` wrapper per entity.
 */
const withRawWrites = <A extends AnyWriteAccessor>(accessor: A, constructor: Construction) => {
  const validateFn = constructor.codec["~standard"].validate
  return Object.assign(accessor, {
    setRaw(record: EntityRecord, raw: unknown): Result.Result<void, unknown> {
      const outcome = validateFn(raw)
      if (outcome instanceof Promise) {
        outcome.catch(() => {})
        return rawAsyncFailure
      }
      if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
      accessor.set(record, outcome.value)
      return moved
    },
    updateRaw(record: EntityRecord, f: (current: unknown) => unknown): Result.Result<void, unknown> {
      const outcome = validateFn(f(accessor.get(record)))
      if (outcome instanceof Promise) {
        outcome.catch(() => {})
        return rawAsyncFailure
      }
      if (outcome.issues !== undefined) return Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
      accessor.set(record, outcome.value)
      return moved
    }
  })
}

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

/** The write accessor of a required slot: plain, constructed, struct, or entity state. */
export const writeAccessor = (
  world: World,
  ordinal: number,
  stamp: Stamp,
  numeric: boolean,
  structLayout: StructLayout | undefined,
  constructor: Construction | undefined,
  entityState: EntityStatePlan | undefined
): { reset(): void } => {
  if (entityState !== undefined && constructor !== undefined) {
    return world.freezesValues
      ? new FreezingEntityStateAccessor(world, ordinal, stamp, constructor, entityState)
      : new EntityStateAccessor(world, ordinal, stamp, constructor, entityState)
  }
  if (structLayout !== undefined && !world.freezesValues) {
    if (structLayout.kind === "xy") {
      return constructor === undefined
        ? new StructXYWriteAccessor(world, ordinal, stamp)
        : new ConstructedStructXYWriteAccessor(world, ordinal, stamp, constructor)
    }
    const accessor = structLayout.kind === "xyz"
      ? new StructXYZWriteAccessor(world, ordinal, stamp)
      : new StructGenericWriteAccessor(world, ordinal, stamp, structLayout)
    return constructor === undefined ? accessor : withRawWrites(accessor, constructor)
  }
  const accessor = plainWrite(world, ordinal, stamp, numeric)
  return constructor === undefined ? accessor : withRawWrites(accessor, constructor)
}

/**
 * Monomorphic page-cached optional slot accessor for `{ x, y }` struct stores.
 */
class StructXYOptionalReadAccessor {
  readonly world: World
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  pageIndex = -1
  data: Float64Array = noStruct2
  present: Uint32Array = noSaved

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.world = world
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.pageIndex = -1
  }

  slowGet(record: EntityRecord, index: number): unknown {
    if (!this.stamp.live) staleRun(record.nameAt(this.ordinal))
    const page = this.pages[index]
    if (page === undefined) return undefined
    const slot = record.id & P_MASK
    if (page.structData !== undefined) {
      if ((page.present[slot >>> 5]! & (1 << (slot & 31))) === 0) return undefined
      return { x: page.structData[slot]!, y: page.structData[P_SIZE + slot]! }
    }
    const value = page.values[slot]
    if (value === ABSENT) return undefined
    if (value === PRESENT) return page.numbers[slot]
    return value
  }

  get(record: EntityRecord): unknown {
    const id = record.id
    const index = id >>> P_BITS
    if (index !== this.pageIndex) {
      if (!this.stamp.live) staleRun(record.nameAt(this.ordinal))
      const page = this.pages[index]
      if (page === undefined) {
        this.data = noStruct2
        this.present = noSaved
        this.pageIndex = index
        return undefined
      }
      if (page.structData === undefined) return this.slowGet(record, index)
      this.data = page.structData
      this.present = page.present
      this.pageIndex = index
    }
    const slot = id & P_MASK
    if ((this.present[slot >>> 5]! & (1 << (slot & 31))) === 0) return undefined
    const data = this.data
    return { x: data[slot]!, y: data[P_SIZE + slot]! }
  }

  has(record: EntityRecord): boolean {
    if (!this.stamp.live) staleRun(record.nameAt(this.ordinal))
    const page = this.pages[record.id >>> P_BITS]
    return page !== undefined && slotPresent(page, record.id & P_MASK)
  }
}

/**
 * Monomorphic page-cached optional slot accessor: matches `ReadAccessor`'s
 * hot-path speed while returning `undefined` / `false` when the entity or page
 * lacks the component.
 */
class OptionalReadAccessor {
  readonly world: World
  readonly pages: Array<Page | undefined>
  readonly ordinal: number
  readonly stamp: Stamp
  pageIndex = -1
  values: Array<unknown> = noValues
  structData: Float64Array | undefined = undefined
  present: Uint32Array | undefined = undefined

  constructor(world: World, ordinal: number, stamp: Stamp) {
    this.world = world
    this.pages = world.pagesOf(ordinal)
    this.ordinal = ordinal
    this.stamp = stamp
  }

  reset(): void {
    this.pageIndex = -1
  }

  enter(index: number, record: EntityRecord): void {
    if (!this.stamp.live) staleRun(record.nameAt(this.ordinal))
    const page = this.pages[index]
    if (page === undefined) {
      this.values = noValues
      this.structData = undefined
      this.present = undefined
    } else if (page.structData !== undefined) {
      this.values = noValues
      this.structData = page.structData
      this.present = page.present
    } else {
      this.values = page.values
      this.structData = undefined
      this.present = undefined
    }
    this.pageIndex = index
  }

  get(record: EntityRecord): unknown {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.pageIndex) this.enter(index, record)
    const slot = id & PAGE_MASK
    if (this.structData !== undefined) {
      if ((this.present![slot >>> 5]! & (1 << (slot & 31))) === 0) return undefined
      return readStructSlot(this.structData, slot, this.world.structLayoutOf(this.ordinal)!)
    }
    const value = this.values[slot]
    if (typeof value !== "symbol") return value
    if (value === ABSENT) return undefined
    if (value === PRESENT) return this.pages[index]!.numbers[slot]
    return value
  }

  has(record: EntityRecord): boolean {
    const id = record.id
    const index = id >>> PAGE_BITS
    if (index !== this.pageIndex) this.enter(index, record)
    const slot = id & PAGE_MASK
    if (this.structData !== undefined) {
      return (this.present![slot >>> 5]! & (1 << (slot & 31))) !== 0
    }
    return this.values[slot] !== ABSENT
  }
}

/** The accessor of an optional slot: `undefined` when the entity lacks the component. */
export const optionalAccessor = (
  world: World,
  ordinal: number,
  stamp: Stamp,
  structLayout: StructLayout | undefined
): { reset(): void; get(record: EntityRecord): unknown; has(record: EntityRecord): boolean } =>
  structLayout?.kind === "xy"
    ? new StructXYOptionalReadAccessor(world, ordinal, stamp)
    : new OptionalReadAccessor(world, ordinal, stamp)

/**
 * The accessor of a relation slot: reads through `read`, which gives `undefined`
 * when the entity lacks the relation. A required slot throws then: its entity
 * outlived what the query proved.
 */
export const relationAccessor = <T>(stamp: Stamp, name: string, required: boolean, read: (id: number) => T | undefined): { get(record: EntityRecord): T | undefined; has(record: EntityRecord): boolean } => {
  const held = (record: EntityRecord): T | undefined => {
    if (!stamp.live) staleRun(name)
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
 * transaction journaling (eliminating `Map` lookups on hot resource reads and
 * writes while keeping stored references intact so reads never re-box numbers).
 */
export interface SlotStore {
  readonly values: Array<unknown>
  readonly present: Uint8Array
  readonly savedIn: Int32Array
  readonly originals: Array<unknown>
  readonly originalPresent: Uint8Array
  readonly dirty: Int32Array
  dirtyCount: number
  txId: number
}

export const makeSlotStore = (count: number): SlotStore => ({
  values: new Array<unknown>(count),
  present: new Uint8Array(count),
  savedIn: new Int32Array(count),
  originals: new Array<unknown>(count),
  originalPresent: new Uint8Array(count),
  dirty: new Int32Array(count),
  dirtyCount: 0,
  txId: 0
})

export const readSlotValue = (store: SlotStore, slot: number): unknown =>
  store.present[slot] === 0 ? undefined : store.values[slot]

export const readOriginalSlotValue = (store: SlotStore, slot: number): unknown =>
  store.originals[slot]

export const writeSlotDirect = (store: SlotStore, slot: number, value: unknown): void => {
  store.present[slot] = 1
  store.values[slot] = value
}

class SlotReadCell {
  readonly values: Array<unknown>
  readonly slot: number

  constructor(store: SlotStore, slot: number) {
    this.values = store.values
    this.slot = slot
  }

  get(): unknown {
    return this.values[this.slot]
  }
}

const journalSlot = (store: SlotStore, slot: number, tx: number): void => {
  store.savedIn[slot] = tx
  store.originalPresent[slot] = store.present[slot]!
  store.originals[slot] = store.values[slot]
  store.dirty[store.dirtyCount++] = slot
}

class SlotWriteCell extends WriteCellBase<unknown> {
  readonly store: SlotStore
  readonly values: Array<unknown>
  readonly savedIn: Int32Array
  readonly slot: number

  constructor(store: SlotStore, slot: number) {
    super()
    this.store = store
    this.values = store.values
    this.savedIn = store.savedIn
    this.slot = slot
  }

  get(): unknown {
    return this.values[this.slot]
  }

  set(value: unknown): void {
    const slot = this.slot
    const store = this.store
    const tx = store.txId
    if (this.savedIn[slot] !== tx) journalSlot(store, slot, tx)
    store.present[slot] = 1
    this.values[slot] = value
  }
}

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
