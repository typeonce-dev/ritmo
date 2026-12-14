/**
 * Flat structure-of-arrays deferred command buffer used by `Runtime`.
 *
 * Avoids per-command object and closure allocations on hot structural paths
 * (`spawn`, `despawn`, `insert`, `remove`) while preserving exact FIFO
 * ordering, stale-target detection, phase truncation, checkpoint cloning, and
 * debug tracing tags.
 */
import type * as Command from "./modules/Command.ts"
import type * as Debug from "../Debug.ts"
import type { Descriptor } from "../Descriptor.ts"
import type * as Entity from "./modules/Entity.ts"
import type * as EntityScope from "./modules/EntityScope.ts"
import type * as Relation from "./modules/Relation.ts"
import type { Schema } from "../Schema.ts"
import { scopeAttachSymbol } from "./featureSymbols.ts"
import { requirementIndex } from "./requirements.ts"
import type { RuntimeRelations } from "./worldRelations.ts"
import type { ScopeAttachFn } from "./worldScopes.ts"
import type { WorldState } from "./world.ts"
import { advanceTick, forEachHeld, has, isLive, ordinalOf } from "./world.ts"

export interface CommandVerbTable {
  spawn?: {
    readonly single: (w: WorldState, id: Entity.EntityId<any>, components: ReadonlyArray<Entity.StagedComponent>) => void
    readonly batch: (w: WorldState, ids: ReadonlyArray<number>, drafts: ReadonlyArray<Entity.EntityDraft<any, any, any>>, start: number, end: number) => void
  }
  despawn?: {
    readonly single: (w: WorldState, id: number) => void
    readonly batch: (w: WorldState, ids: ReadonlyArray<number>, start: number, end: number) => void
  }
  insert?: {
    readonly single: (w: WorldState, id: number, entries: ReadonlyArray<Entity.StagedComponent>) => void
    readonly batch: (w: WorldState, ids: ReadonlyArray<number>, vals: ReadonlyArray<unknown>, start: number, end: number, descriptor: Descriptor<"component", string, any>) => void
  }
  remove?: {
    readonly single: (w: WorldState, id: number, descriptors: ReadonlyArray<Descriptor<"component", string, any>>) => void
    readonly batch: (w: WorldState, ids: ReadonlyArray<number>, start: number, end: number, descriptor: Descriptor<"component", string, any>) => void
  }
}

export const mergeVerbTables = (target: CommandVerbTable, source: CommandVerbTable | undefined): void => {
  if (source === undefined) return
  if (source.spawn !== undefined) target.spawn = source.spawn
  if (source.despawn !== undefined) target.despawn = source.despawn
  if (source.insert !== undefined) target.insert = source.insert
  if (source.remove !== undefined) target.remove = source.remove
}

export const CmdKind = {
  Spawn: 0,
  SpawnIn: 1,
  Insert: 2,
  Despawn: 3,
  DespawnStale: 4,
  DespawnScope: 5,
  Remove: 6,
  RemoveStale: 7,
  Relate: 8,
  Unrelate: 9,
  ReorderChildren: 10
} as const

export type CmdKind = (typeof CmdKind)[keyof typeof CmdKind]

const cmdTags: ReadonlyArray<string> = [
  "spawn",
  "spawnIn",
  "insert",
  "despawn",
  "despawn",
  "despawnScope",
  "remove",
  "remove",
  "relate",
  "unrelate",
  "reorderChildren"
]

export const commandTag = (kind: CmdKind): string => cmdTags[kind]!

export interface CommandSnapshot {
  readonly kinds: ReadonlyArray<CmdKind>
  readonly ids: ReadonlyArray<number>
  readonly argA: ReadonlyArray<unknown>
  readonly argB: ReadonlyArray<unknown>
}

export class CommandBuffer<S extends Schema.Any> {
  kinds: Array<CmdKind> = []
  ids: Array<number> = []
  argA: Array<unknown> = []
  argB: Array<unknown> = []

  length = 0
  hasArgB = false

  push(kind: CmdKind, id: number, a: unknown, b: unknown): void {
    const i = this.length++
    this.kinds[i] = kind
    this.ids[i] = id
    this.argA[i] = a
    if (b !== undefined) {
      this.hasArgB = true
      this.argB[i] = b
    }
  }

  truncate(length: number): void {
    if (this.kinds.length > 4096) {
      this.kinds.length = length
      this.ids.length = length
      this.argA.length = length
      if (this.hasArgB) this.argB.length = length
    } else if (length < this.length) {
      this.argA.fill(undefined, length, this.length)
      if (this.hasArgB) this.argB.fill(undefined, length, Math.min(this.length, this.argB.length))
    }
    if (length === 0) this.hasArgB = false
    this.length = length
  }

  clear(): void {
    if (this.length !== 0) this.truncate(0)
  }

  snapshot(): CommandSnapshot | undefined {
    if (this.length === 0) return undefined
    const len = this.length
    return {
      kinds: this.kinds.slice(0, len),
      ids: this.ids.slice(0, len),
      argA: this.argA.slice(0, len),
      argB: this.hasArgB ? this.argB.slice(0, len) : new Array(len)
    }
  }

  restore(snap: CommandSnapshot | undefined): void {
    if (snap === undefined) {
      this.clear()
      return
    }
    const len = snap.kinds.length
    if (len < this.length) this.truncate(len)
    this.length = len
    let anyB = false
    for (let i = 0; i < len; i++) {
      this.kinds[i] = snap.kinds[i]!
      this.ids[i] = snap.ids[i]!
      this.argA[i] = snap.argA[i]
      const b = snap.argB[i]
      if (b !== undefined) anyB = true
      this.argB[i] = b
    }
    this.hasArgB = anyB
  }

  drainInto(target: CommandBuffer<S>): number {
    const count = this.length
    if (count === 0) return 0
    const dstKinds = target.kinds
    const dstIds = target.ids
    const dstA = target.argA
    const dstB = target.argB
    if (target.length === 0) {
      target.length = count
      target.hasArgB = this.hasArgB
      this.length = 0
      this.hasArgB = false
      target.kinds = this.kinds
      target.ids = this.ids
      target.argA = this.argA
      target.argB = this.argB
      this.kinds = dstKinds
      this.ids = dstIds
      this.argA = dstA
      this.argB = dstB
      return count
    }
    let dst = target.length
    const copyB = this.hasArgB
    if (copyB) target.hasArgB = true
    for (let i = 0; i < count; i++) {
      dstKinds[dst] = this.kinds[i]!
      dstIds[dst] = this.ids[i]!
      dstA[dst] = this.argA[i]
      if (copyB) dstB[dst] = this.argB[i]
      dst += 1
    }
    target.length = dst
    this.clear()
    return count
  }

  tags(): Array<string> {
    const len = this.length
    const out = new Array<string>(len)
    for (let i = 0; i < len; i++) out[i] = cmdTags[this.kinds[i]!]!
    return out
  }
}

export const applyCommand = (
  world: Command.InternalWorld,
  kind: CmdKind,
  id: number,
  a: unknown,
  b: unknown
): void => {
  switch (kind) {
    case CmdKind.Spawn: {
      const draft = a as Entity.EntityDraft<any, any, any>
      if (!world.spawnEntity(id as Entity.EntityId<any>, draft.components)) return
      const relations = draft.relations
      for (let i = 0; i < relations.length; i++) {
        const rel = relations[i]!
        world.tryRelate(id as Entity.EntityId<any>, rel.relation, rel.target)
      }
      return
    }
    case CmdKind.SpawnIn: {
      const draft = a as Entity.EntityDraft<any, any, any>
      if (!world.spawnEntity(id as Entity.EntityId<any>, draft.components)) return
      world.assignEntityScope(id as Entity.EntityId<any>, b as EntityScope.EntityScope.Any)
      const relations = draft.relations
      for (let i = 0; i < relations.length; i++) {
        const rel = relations[i]!
        world.tryRelate(id as Entity.EntityId<any>, rel.relation, rel.target)
      }
      return
    }
    case CmdKind.Insert:
      world.insertComponents(id as Entity.EntityId<any>, a as ReadonlyArray<Entity.StagedComponent>)
      return
    case CmdKind.Despawn:
      world.destroyEntity(id as Entity.EntityId<any>)
      return
    case CmdKind.DespawnStale:
      world.reportStaleTarget("despawn", id as Entity.EntityId<any>)
      return
    case CmdKind.DespawnScope:
      world.destroyEntityScope(a as EntityScope.EntityScope.Any)
      return
    case CmdKind.Remove:
      world.removeComponents(id as Entity.EntityId<any>, a as ReadonlyArray<Descriptor<"component", string, any>>)
      return
    case CmdKind.RemoveStale:
      world.reportStaleTarget("remove", id as Entity.EntityId<any>)
      return
    case CmdKind.Relate:
      world.tryRelate(id as Entity.EntityId<any>, a as Relation.Relation.Any, b as Entity.EntityId<any>)
      return
    case CmdKind.Unrelate:
      world.unrelate(id as Entity.EntityId<any>, a as Relation.Relation.Any)
      return
    case CmdKind.ReorderChildren:
      world.reorderChildren(id as Entity.EntityId<any>, a as Relation.Relation.Hierarchy, b as ReadonlyArray<Entity.EntityId<any>>)
      return
  }
}

const batchScratchVals: Array<unknown> = []
const batchDespawnIds: Array<number> = []
const batchSpawnIds: Array<number> = []
const batchSpawnDrafts: Array<Entity.EntityDraft<any, any, any>> = []

/**
 * Applies a non-debug command buffer with run-length batching of:
 * - interleaved/consecutive `Despawn` (of pre-existing ids) and relation-free
 *   `Spawn` runs (single O(len) chunk compaction + cached-archetype tail append!)
 * - consecutive single-descriptor `Insert` and `Remove` runs
 * while preserving exact FIFO semantics whenever dependencies exist.
 */
export const applyCommandBatchFast = <S extends Schema.Any>(
  commandWorld: Command.InternalWorld,
  world: WorldState,
  verbs: CommandVerbTable,
  batch: CommandBuffer<S>,
  count: number,
  hasRequirements: boolean,
  checkSpawn?: (components: ReadonlyArray<Entity.StagedComponent>) => boolean
): void => {
  const kinds = batch.kinds
  const ids = batch.ids
  const argA = batch.argA
  const argB = batch.argB
  let i = 0
  while (i < count) {
    const kind = kinds[i]!
    if (kind === CmdKind.Despawn) {
      let end = i + 1
      while (end < count && kinds[end] === CmdKind.Despawn) end++
      // Pure contiguous Despawn run (not immediately interleaved with Spawn after a single Despawn):
      if (end === count || kinds[end] !== CmdKind.Spawn || end - i >= 2) {
        if (end - i >= 2) {
          verbs.despawn!.batch(world, ids, i, end)
        } else {
          commandWorld.destroyEntity(ids[i]! as Entity.EntityId<any>)
        }
        i = end
        continue
      }
      // Fall through to interleaved Despawn + Spawn coalescer below!
    }
    if (kind === CmdKind.Spawn || kind === CmdKind.Despawn) {
      // Check pure contiguous Spawn run first (zero scratch-array copy).
      if (kind === CmdKind.Spawn) {
        let end = i
        while (end < count && kinds[end] === CmdKind.Spawn) {
          const draft = argA[end] as Entity.EntityDraft<any, any, any>
          if (draft.relations.length > 0 || (checkSpawn !== undefined && !checkSpawn(draft.components))) break
          end++
        }
        if (end > i && (end === count || kinds[end] !== CmdKind.Despawn)) {
          if (end - i >= 2) {
            verbs.spawn!.batch(world, ids, argA as ReadonlyArray<Entity.EntityDraft<any, any, any>>, i, end)
          } else {
            const draft = argA[i] as Entity.EntityDraft<any, any, any>
            commandWorld.spawnEntity(ids[i]! as Entity.EntityId<any>, draft.components)
          }
          i = end
          continue
        }
      }
      // Interleaved Despawn + Spawn run (e.g. entity_cycle or per-entity despawn+respawn):
      // Partition into one `destroyBatch` (for pre-existing ids < minSpawnId) + one `spawnBatch`!
      let cur = i
      let minSpawnId = Infinity
      let despawnCount = 0
      let spawnCount = 0
      while (cur < count) {
        const k = kinds[cur]!
        if (k === CmdKind.Despawn) {
          const id = ids[cur]!
          if (id >= minSpawnId) break
          batchDespawnIds[despawnCount++] = id
          cur++
        } else if (k === CmdKind.Spawn) {
          const draft = argA[cur] as Entity.EntityDraft<any, any, any>
          if (draft.relations.length > 0 || (checkSpawn !== undefined && !checkSpawn(draft.components))) break
          const id = ids[cur]!
          if (id < minSpawnId) minSpawnId = id
          batchSpawnIds[spawnCount] = id
          batchSpawnDrafts[spawnCount] = draft
          spawnCount++
          cur++
        } else {
          break
        }
      }
      if (cur > i) {
        if (despawnCount >= 2) verbs.despawn!.batch(world, batchDespawnIds, 0, despawnCount)
        else if (despawnCount === 1) commandWorld.destroyEntity(batchDespawnIds[0]! as Entity.EntityId<any>)
        if (spawnCount >= 2) {
          verbs.spawn!.batch(world, batchSpawnIds, batchSpawnDrafts, 0, spawnCount)
        } else if (spawnCount === 1) {
          commandWorld.spawnEntity(batchSpawnIds[0]! as Entity.EntityId<any>, batchSpawnDrafts[0]!.components)
        }
        if (spawnCount > 0) {
          for (let k = 0; k < spawnCount; k++) batchSpawnDrafts[k] = undefined as never
          if (spawnCount > 4096) {
            batchSpawnIds.length = 0
            batchSpawnDrafts.length = 0
          }
        }
        if (despawnCount > 4096) batchDespawnIds.length = 0
        i = cur
        continue
      }
    }
    if (!hasRequirements && kind === CmdKind.Remove) {
      const firstDs = argA[i] as ReadonlyArray<Descriptor<"component", string, any>>
      if (firstDs.length === 1) {
        const desc = firstDs[0]!
        let end = i + 1
        while (end < count && kinds[end] === CmdKind.Remove) {
          const nextDs = argA[end] as ReadonlyArray<Descriptor<"component", string, any>>
          if (nextDs.length !== 1 || nextDs[0] !== desc) break
          end++
        }
        if (end - i >= 2) {
          verbs.remove!.batch(world, ids, i, end, desc)
          i = end
          continue
        }
      }
    }
    if (!hasRequirements && kind === CmdKind.Insert) {
      const firstEntries = argA[i] as ReadonlyArray<Entity.StagedComponent>
      if (firstEntries.length === 1) {
        const desc = firstEntries[0]![0]
        let end = i + 1
        while (end < count && kinds[end] === CmdKind.Insert) {
          const nextEntries = argA[end] as ReadonlyArray<Entity.StagedComponent>
          if (nextEntries.length !== 1 || nextEntries[0]![0] !== desc) break
          end++
        }
        if (end - i >= 2) {
          const len = end - i
          if (batchScratchVals.length < end) batchScratchVals.length = end
          for (let k = i; k < end; k++) {
            batchScratchVals[k] = (argA[k] as ReadonlyArray<Entity.StagedComponent>)[0]![1]
          }
          verbs.insert!.batch(world, ids, batchScratchVals, i, end, desc)
          for (let k = i; k < end; k++) batchScratchVals[k] = undefined
          if (len > 4096) batchScratchVals.length = 0
          i = end
          continue
        }
      }
    }
    applyCommand(commandWorld, kind, ids[i]!, argA[i], argB[i])
    i++
  }
}

interface CommandMethods<S extends Schema.Any, Root> {
  readonly spawn: (draft: Entity.EntityDraft<any, Root, any>) => Entity.EntityId<Root>
  readonly spawnIn: (scope: EntityScope.EntityScope<string, Root>, draft: Entity.EntityDraft<any, Root, any>) => Entity.EntityId<Root>
  readonly insert: (entity: Entity.EntityId<Root>, ...entries: ReadonlyArray<Command.SchemaEntry<S>>) => Entity.EntityId<Root>
  readonly despawn: (entity: Entity.EntityId<Root>) => void
  readonly despawnScope: (scope: EntityScope.EntityScope<string, Root>) => void
  readonly remove: (entity: Entity.EntityId<Root>, ...descriptors: ReadonlyArray<Descriptor<"component", string, any>>) => Entity.EntityId<Root>
  readonly relate: (entity: Entity.EntityId<Root>, relation: Relation.Relation.Any, target: Entity.EntityId<Root>) => void
  readonly unrelate: (entity: Entity.EntityId<Root>, relation: Relation.Relation.Any) => void
  readonly reorderChildren: (entity: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy, children: ReadonlyArray<Entity.EntityId<Root>>) => void
}

export interface FastCommandQueue<S extends Schema.Any, Root = unknown> extends Omit<CommandMethods<S, Root>, "insert" | "remove"> {
  readonly insert: (target: Entity.EntityId<Root>, entries: ReadonlyArray<Command.SchemaEntry<S>>) => Entity.EntityId<Root>
  readonly remove: (target: Entity.EntityId<Root>, descriptors: ReadonlyArray<Descriptor<"component", string, any>>) => Entity.EntityId<Root>
  readonly buffer: CommandBuffer<S>
  readonly resetSpawns: () => void
  readonly discard: () => void
}

/**
 * Creates a zero-allocation per-system command queue backed by a flat
 * `CommandBuffer`. Because `world.allocateEntity()` returns monotonically
 * increasing ids within a synchronous run, `spawnedThisRun` is tracked as a
 * contiguous `[firstSpawnId, lastSpawnId]` interval with no `Set`.
 */
export class FastCommandQueueImpl<S extends Schema.Any, Root = unknown> implements FastCommandQueue<S, Root> {
  readonly buffer = new CommandBuffer<S>()
  readonly _alloc: () => Entity.EntityId<Root>
  readonly _valid: (id: number) => boolean
  readonly _freeze: ((value: unknown) => void) | undefined
  firstSpawnId = -1
  lastSpawnId = -1

  constructor(
    allocateId: () => Entity.EntityId<Root>,
    isValidQueryTarget: (id: number) => boolean,
    freeze?: (value: unknown) => void
  ) {
    this._alloc = allocateId
    this._valid = isValidQueryTarget
    this._freeze = freeze
  }

  spawn(draft: Entity.EntityDraft<any, Root, any>): Entity.EntityId<Root> {
    const id = this._alloc()
    if (this._freeze !== undefined) {
      const comps = draft.components
      for (let i = 0; i < comps.length; i++) this._freeze(comps[i]![1])
    }
    if (this.firstSpawnId === -1) this.firstSpawnId = id
    this.lastSpawnId = id
    const buf = this.buffer
    const i = buf.length++
    buf.kinds[i] = CmdKind.Spawn
    buf.ids[i] = id
    buf.argA[i] = draft
    return id
  }

  spawnIn(scope: EntityScope.EntityScope<string, Root>, draft: Entity.EntityDraft<any, Root, any>): Entity.EntityId<Root> {
    const id = this._alloc()
    if (this._freeze !== undefined) {
      const comps = draft.components
      for (let i = 0; i < comps.length; i++) this._freeze(comps[i]![1])
    }
    if (this.firstSpawnId === -1) this.firstSpawnId = id
    this.lastSpawnId = id
    this.buffer.push(CmdKind.SpawnIn, id, draft, scope)
    return id
  }

  insert(target: Entity.EntityId<Root>, entries: ReadonlyArray<Command.SchemaEntry<S>>): Entity.EntityId<Root> {
    if (this._freeze !== undefined) {
      for (let i = 0; i < entries.length; i++) this._freeze(entries[i]![1])
    }
    this.buffer.push(CmdKind.Insert, target, entries, undefined)
    return target
  }

  despawn(entity: Entity.EntityId<Root>): void {
    const valid = (this.firstSpawnId !== -1 && entity >= this.firstSpawnId && entity <= this.lastSpawnId) || this._valid(entity)
    const buf = this.buffer
    const i = buf.length++
    buf.kinds[i] = valid ? CmdKind.Despawn : CmdKind.DespawnStale
    buf.ids[i] = entity
    buf.argA[i] = undefined
  }

  despawnScope(scope: EntityScope.EntityScope<string, Root>): void {
    this.buffer.push(CmdKind.DespawnScope, 0, scope, undefined)
  }

  remove(target: Entity.EntityId<Root>, descriptors: ReadonlyArray<Descriptor<"component", string, any>>): Entity.EntityId<Root> {
    const valid = (this.firstSpawnId !== -1 && target >= this.firstSpawnId && target <= this.lastSpawnId) || this._valid(target)
    this.buffer.push(valid ? CmdKind.Remove : CmdKind.RemoveStale, target, descriptors, undefined)
    return target
  }

  relate(entity: Entity.EntityId<Root>, relation: Relation.Relation.Any, target: Entity.EntityId<Root>): void {
    this.buffer.push(CmdKind.Relate, entity, relation, target)
  }

  unrelate(entity: Entity.EntityId<Root>, relation: Relation.Relation.Any): void {
    this.buffer.push(CmdKind.Unrelate, entity, relation, undefined)
  }

  reorderChildren(entity: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy, children: ReadonlyArray<Entity.EntityId<Root>>): void {
    this.buffer.push(CmdKind.ReorderChildren, entity, relation, children)
  }

  resetSpawns(): void {
    this.firstSpawnId = -1
    this.lastSpawnId = -1
  }

  discard(): void {
    this.firstSpawnId = -1
    this.lastSpawnId = -1
    this.buffer.clear()
  }
}

export const makeFastCommands = <S extends Schema.Any, Root = unknown>(
  allocateId: () => Entity.EntityId<Root>,
  isValidQueryTarget: (id: number) => boolean,
  freeze?: (value: unknown) => void
): FastCommandQueue<S, Root> => new FastCommandQueueImpl(allocateId, isValidQueryTarget, freeze)

const staleCommands = (): never => {
  throw new Error("Use commands only in the system invocation that supplied them")
}

class CommandView<S extends Schema.Any, Root> implements CommandMethods<S, Root> {
  readonly _q: FastCommandQueueImpl<S, Root>
  readonly _buf: CommandBuffer<S>
  readonly _s: number
  readonly _inv: { readonly serial: number }
  readonly _act: (serial: number) => boolean

  constructor(
    queue: FastCommandQueue<S, Root>,
    serial: number,
    inv: { readonly serial: number },
    isRunActive: (serial: number) => boolean
  ) {
    this._q = queue as FastCommandQueueImpl<S, Root>
    this._buf = queue.buffer
    this._s = serial
    this._inv = inv
    this._act = isRunActive
  }

  spawn(draft: Entity.EntityDraft<any, Root, any>): Entity.EntityId<Root> {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    const q = this._q
    const id = q._alloc()
    if (q._freeze !== undefined) {
      const comps = draft.components
      for (let i = 0; i < comps.length; i++) q._freeze(comps[i]![1])
    }
    if (q.firstSpawnId === -1) q.firstSpawnId = id
    q.lastSpawnId = id
    const buf = this._buf
    const i = buf.length++
    buf.kinds[i] = CmdKind.Spawn
    buf.ids[i] = id
    buf.argA[i] = draft
    return id
  }

  spawnIn(scope: EntityScope.EntityScope<string, Root>, draft: Entity.EntityDraft<any, Root, any>): Entity.EntityId<Root> {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    return this._q.spawnIn(scope, draft)
  }

  despawn(entity: Entity.EntityId<Root>): void {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    const q = this._q
    const valid = (q.firstSpawnId !== -1 && entity >= q.firstSpawnId && entity <= q.lastSpawnId) || q._valid(entity)
    const buf = this._buf
    const i = buf.length++
    buf.kinds[i] = valid ? CmdKind.Despawn : CmdKind.DespawnStale
    buf.ids[i] = entity
    buf.argA[i] = undefined
  }

  despawnScope(scope: EntityScope.EntityScope<string, Root>): void {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    this._q.despawnScope(scope)
  }

  insert(entity: Entity.EntityId<Root>, ...entries: ReadonlyArray<Command.SchemaEntry<S>>): Entity.EntityId<Root> {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    return this._q.insert(entity, entries)
  }

  remove(entity: Entity.EntityId<Root>, ...descriptors: ReadonlyArray<Descriptor<"component", string, any>>): Entity.EntityId<Root> {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    return this._q.remove(entity, descriptors)
  }

  relate(entity: Entity.EntityId<Root>, relation: Relation.Relation.Any, target: Entity.EntityId<Root>): void {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    this._q.relate(entity, relation, target)
  }

  unrelate(entity: Entity.EntityId<Root>, relation: Relation.Relation.Any): void {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    this._q.unrelate(entity, relation)
  }

  reorderChildren(entity: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy, children: ReadonlyArray<Entity.EntityId<Root>>): void {
    if (this._inv.serial !== this._s && !this._act(this._s)) staleCommands()
    this._q.reorderChildren(entity, relation, children)
  }
}

/** A retained command handle must never enqueue work in a later invocation. */
export const commandView = <S extends Schema.Any, Root>(
  queue: FastCommandQueue<S, Root>,
  serial: number,
  inv: { readonly serial: number },
  isRunActive: (serial: number) => boolean
): CommandMethods<S, Root> => new CommandView(queue, serial, inv, isRunActive)

export interface CommandRuntimeDebug<S extends Schema.Any> {
  readonly noteCommand: (kind: "spawns" | "despawns" | "despawnsScope" | "inserts" | "removes" | "relates", subject: string) => void
  readonly noteRelationMutation: (relation: Relation.Relation.Any) => void
  readonly watchAppliedValues: (entries: ReadonlyArray<Entity.StagedComponent>) => void
  readonly violateRequirement: (command: "spawn" | "insert" | "remove", id: number, pair: readonly [string, string]) => void
  readonly reportStaleTarget: (command: "despawn" | "remove", id: number) => void
  readonly applyDeferredDebug: (batch: CommandBuffer<S>, count: number, marker: Debug.DeferredEvent["marker"]) => void
}

export interface CommandRuntimeHost<S extends Schema.Any, Root> {
  readonly schema: S
  readonly world: WorldState
  readonly scopeDefinitions: ReadonlyArray<EntityScope.EntityScope.Any>
  readonly verbs: CommandVerbTable
  readonly runtimeRelations: RuntimeRelations<Root> | undefined
  readonly getDebug: () => CommandRuntimeDebug<S> | undefined
}

export type CommandRuntimeAttachFn = <S extends Schema.Any, Root>(
  host: CommandRuntimeHost<S, Root>
) => RuntimeCommands<S, Root>

export interface RuntimeCommands<S extends Schema.Any, Root> {
  readonly verbs: CommandVerbTable
  readonly commandWorld: Command.InternalWorld
  pendingCommands: CommandBuffer<S>
  applyingCommands: CommandBuffer<S>
  mergeVerbs(source: CommandVerbTable | undefined): void
  makeQueue(
    allocateId: () => Entity.EntityId<Root>,
    isValidQueryTarget: (id: number) => boolean,
    freeze?: (value: unknown) => void
  ): FastCommandQueue<S, Root>
  makeView(
    queue: FastCommandQueue<S, Root>,
    serial: number,
    inv: { readonly serial: number },
    isRunActive: (serial: number) => boolean
  ): CommandMethods<S, Root>
  applyDeferred(marker?: Debug.DeferredEvent["marker"]): void
}

export const attachCommandRuntime: CommandRuntimeAttachFn = <S extends Schema.Any, Root>(
  host: CommandRuntimeHost<S, Root>
): RuntimeCommands<S, Root> => {
  const { world, runtimeRelations, scopeDefinitions, getDebug } = host
  const verbs: CommandVerbTable = { ...host.verbs }
  const requirements = requirementIndex(host.schema)
  let pendingCommands = new CommandBuffer<S>()
  let applyingCommands = new CommandBuffer<S>()

  const holds = (id: number) => {
    const live = isLive(world, id)
    return (descriptor: Descriptor<"component", string, any>): boolean =>
      live && has(world, id, ordinalOf(world, descriptor))
  }

  const missingIn = (
    components: ReadonlyArray<Entity.StagedComponent>,
    alsoHeld: (descriptor: Descriptor<"component", string, any>) => boolean
  ): readonly [string, string] | undefined => {
    for (const [descriptor] of components) {
      for (const required of requirements.requires.get(descriptor.name) ?? []) {
        if (!alsoHeld(required) && !components.some(([staged]) => staged.name === required.name)) {
          return [descriptor.name, required.name]
        }
      }
    }
    return undefined
  }

  const commandWorld: Command.InternalWorld = {
    spawnEntity(id, components) {
      const debug = getDebug()
      if (!requirements.empty) {
        const missing = missingIn(components, () => false)
        if (missing !== undefined) {
          debug?.violateRequirement("spawn", id, missing)
          return false
        }
      }
      if (debug !== undefined) {
        for (let i = 0; i < components.length; i++) debug.noteCommand("spawns", components[i]![0].name)
        debug.watchAppliedValues(components)
      }
      verbs.spawn!.single(world, id, components)
      return true
    },
    destroyEntity(id) {
      const debug = getDebug()
      if (debug !== undefined && isLive(world, id)) {
        forEachHeld(world, id, (ordinal) => debug.noteCommand("despawns", world.descriptors[ordinal]!.name))
      }
      verbs.despawn!.single(world, id)
    },
    assignEntityScope(id, scope) {
      let scopes = world.scopes
      if (scopes === undefined) {
        const attach = (scope as unknown as Record<symbol, ScopeAttachFn | undefined>)[scopeAttachSymbol]
        if (attach === undefined) return
        scopes = world.scopes = attach(world, scopeDefinitions)
      }
      scopes.assign(id, scope.key)
    },
    destroyEntityScope(scope) {
      getDebug()?.noteCommand("despawnsScope", scope.name)
      world.scopes?.destroy(scope.key)
    },
    removeComponents(id, descriptors) {
      const debug = getDebug()
      if (!requirements.empty && isLive(world, id)) {
        const held = holds(id)
        for (const descriptor of descriptors) {
          for (const requirer of requirements.requiredBy.get(descriptor.name) ?? []) {
            if (held(requirer) && !descriptors.some((removed) => removed.name === requirer.name)) {
              debug?.violateRequirement("remove", id, [requirer.name, descriptor.name])
              return
            }
          }
        }
      }
      if (debug !== undefined) {
        for (let i = 0; i < descriptors.length; i++) debug.noteCommand("removes", descriptors[i]!.name)
      }
      verbs.remove!.single(world, id, descriptors)
    },
    insertComponents(id, entries) {
      const debug = getDebug()
      if (!requirements.empty && isLive(world, id)) {
        const missing = missingIn(entries, holds(id))
        if (missing !== undefined) {
          debug?.violateRequirement("insert", id, missing)
          return
        }
      }
      if (debug !== undefined) {
        for (let i = 0; i < entries.length; i++) debug.noteCommand("inserts", entries[i]![0].name)
        if (isLive(world, id)) debug.watchAppliedValues(entries)
      }
      verbs.insert!.single(world, id, entries)
    },
    reportStaleTarget: (command, id) => getDebug()?.reportStaleTarget(command, id),
    tryRelate(id, relation, target) {
      const debug = getDebug()
      if (debug !== undefined) {
        debug.noteRelationMutation(relation)
        debug.noteCommand("relates", relation.name)
      }
      const result = world.relations!.tryRelate(id, relation, target)
      if (!result.ok) runtimeRelations!.appendFailure(relation, "relate", id, target, result.error)
      return result
    },
    unrelate(id, relation) {
      getDebug()?.noteCommand("relates", relation.name)
      world.relations!.unrelate(id, relation)
    },
    reorderChildren(id, relation, children) {
      const debug = getDebug()
      if (debug !== undefined) {
        debug.noteRelationMutation(relation)
        debug.noteCommand("relates", relation.name)
      }
      const result = world.relations!.reorderChildren(id, relation, children.map((child) => child))
      if (!result.ok) {
        const targetId = result.error._tag === "MissingChildEntity"
          || result.error._tag === "DuplicateChild"
          || result.error._tag === "ChildNotRelatedToParent"
          ? result.error.childId
          : id
        runtimeRelations!.appendFailure(relation, "reorderChildren", id, targetId, result.error)
      }
      return result
    }
  }

  return {
    verbs,
    commandWorld,
    get pendingCommands() { return pendingCommands },
    set pendingCommands(v) { pendingCommands = v },
    get applyingCommands() { return applyingCommands },
    set applyingCommands(v) { applyingCommands = v },
    mergeVerbs: (source) => mergeVerbTables(verbs, source),
    makeQueue: (allocateId, isValidQueryTarget, freeze) => makeFastCommands(allocateId, isValidQueryTarget, freeze),
    makeView: (queue, serial, inv, isRunActive) => commandView(queue, serial, inv, isRunActive),
    applyDeferred(marker = "applyDeferred") {
      advanceTick(world)
      const count = pendingCommands.length
      if (count === 0) return
      const batch = pendingCommands
      pendingCommands = applyingCommands
      applyingCommands = batch
      const debug = getDebug()
      if (debug === undefined) {
        try {
          applyCommandBatchFast(
            commandWorld,
            world,
            verbs,
            batch,
            count,
            !requirements.empty,
            requirements.empty ? undefined : (components) => missingIn(components, () => false) === undefined
          )
        } finally {
          batch.clear()
        }
        return
      }
      debug.applyDeferredDebug(batch, count, marker)
    }
  }
}
