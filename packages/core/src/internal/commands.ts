/**
 * Flat structure-of-arrays deferred command buffer used by `Runtime`.
 *
 * Avoids per-command object and closure allocations on hot structural paths
 * (`spawn`, `despawn`, `insert`, `remove`) while preserving exact FIFO
 * ordering, stale-target detection, phase truncation, checkpoint cloning, and
 * debug tracing tags.
 */
import type * as Command from "./modules/Command.ts"
import type { Descriptor } from "../Descriptor.ts"
import type * as Entity from "./modules/Entity.ts"
import type * as EntityScope from "./modules/EntityScope.ts"
import type * as Relation from "./modules/Relation.ts"
import type { Schema } from "../Schema.ts"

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

  push(kind: CmdKind, id: number, a: unknown, b: unknown): void {
    const i = this.length++
    this.kinds[i] = kind
    this.ids[i] = id
    this.argA[i] = a
    this.argB[i] = b
  }

  truncate(length: number): void {
    if (this.kinds.length > 4096) {
      this.kinds.length = length
      this.ids.length = length
      this.argA.length = length
      this.argB.length = length
    } else {
      for (let i = length; i < this.length; i++) {
        this.argA[i] = undefined
        this.argB[i] = undefined
      }
    }
    this.length = length
  }

  clear(): void {
    if (this.length !== 0) this.truncate(0)
  }

  snapshot(): CommandSnapshot | undefined {
    if (this.length === 0) return undefined
    return {
      kinds: this.kinds.slice(0, this.length),
      ids: this.ids.slice(0, this.length),
      argA: this.argA.slice(0, this.length),
      argB: this.argB.slice(0, this.length)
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
    for (let i = 0; i < len; i++) {
      this.kinds[i] = snap.kinds[i]!
      this.ids[i] = snap.ids[i]!
      this.argA[i] = snap.argA[i]
      this.argB[i] = snap.argB[i]
    }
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
      this.length = 0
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
    for (let i = 0; i < count; i++) {
      dstKinds[dst] = this.kinds[i]!
      dstIds[dst] = this.ids[i]!
      dstA[dst] = this.argA[i]
      dstB[dst] = this.argB[i]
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

export const applyCommand = <S extends Schema.Any>(
  world: Command.InternalWorld<S>,
  kind: CmdKind,
  id: number,
  a: unknown,
  b: unknown
): void => {
  switch (kind) {
    case CmdKind.Spawn: {
      const draft = a as Entity.EntityDraft<S, any, any, any>
      if (!world.spawnEntity(id as Entity.EntityId<S, any>, draft.components)) return
      const relations = draft.relations
      for (let i = 0; i < relations.length; i++) {
        const rel = relations[i]!
        world.tryRelate(id as Entity.EntityId<S, any>, rel.relation, rel.target)
      }
      return
    }
    case CmdKind.SpawnIn: {
      const draft = a as Entity.EntityDraft<S, any, any, any>
      if (!world.spawnEntity(id as Entity.EntityId<S, any>, draft.components)) return
      world.assignEntityScope(id as Entity.EntityId<S, any>, b as EntityScope.EntityScope.Any)
      const relations = draft.relations
      for (let i = 0; i < relations.length; i++) {
        const rel = relations[i]!
        world.tryRelate(id as Entity.EntityId<S, any>, rel.relation, rel.target)
      }
      return
    }
    case CmdKind.Insert:
      world.insertComponents(id as Entity.EntityId<S, any>, a as ReadonlyArray<Entity.StagedComponent>)
      return
    case CmdKind.Despawn:
      world.destroyEntity(id as Entity.EntityId<S, any>)
      return
    case CmdKind.DespawnStale:
      world.reportStaleTarget("despawn", id as Entity.EntityId<S, any>)
      return
    case CmdKind.DespawnScope:
      world.destroyEntityScope(a as EntityScope.EntityScope.Any)
      return
    case CmdKind.Remove:
      world.removeComponents(id as Entity.EntityId<S, any>, a as ReadonlyArray<Descriptor<"component", string, any>>)
      return
    case CmdKind.RemoveStale:
      world.reportStaleTarget("remove", id as Entity.EntityId<S, any>)
      return
    case CmdKind.Relate:
      world.tryRelate(id as Entity.EntityId<S, any>, a as Relation.Relation.Any, b as Entity.EntityId<S, any>)
      return
    case CmdKind.Unrelate:
      world.unrelate(id as Entity.EntityId<S, any>, a as Relation.Relation.Any)
      return
    case CmdKind.ReorderChildren:
      world.reorderChildren(id as Entity.EntityId<S, any>, a as Relation.Relation.Hierarchy, b as ReadonlyArray<Entity.EntityId<S, any>>)
      return
  }
}

export interface BatchWorldOps {
  readonly spawnBatch: (ids: ReadonlyArray<number>, drafts: ReadonlyArray<Entity.EntityDraft<any, any, any, any>>, start: number, end: number) => void
  readonly destroyBatch: (ids: ReadonlyArray<number>, start: number, end: number) => void
  readonly insertSingleBatch: (ids: ReadonlyArray<number>, vals: ReadonlyArray<unknown>, start: number, end: number, descriptor: Descriptor<"component", string, any>) => void
  readonly removeSingleBatch: (ids: ReadonlyArray<number>, start: number, end: number, descriptor: Descriptor<"component", string, any>) => void
}

const batchScratchVals: Array<unknown> = []
const batchDespawnIds: Array<number> = []
const batchSpawnIds: Array<number> = []
const batchSpawnDrafts: Array<Entity.EntityDraft<any, any, any, any>> = []

/**
 * Applies a non-debug command buffer with run-length batching of:
 * - interleaved/consecutive `Despawn` (of pre-existing ids) and relation-free
 *   `Spawn` runs (single O(len) chunk compaction + cached-archetype tail append!)
 * - consecutive single-descriptor `Insert` and `Remove` runs
 * while preserving exact FIFO semantics whenever dependencies exist.
 */
export const applyCommandBatchFast = <S extends Schema.Any>(
  commandWorld: Command.InternalWorld<S>,
  batchOps: BatchWorldOps,
  batch: CommandBuffer<S>,
  count: number,
  hasRequirements: boolean
): void => {
  const kinds = batch.kinds
  const ids = batch.ids
  const argA = batch.argA
  const argB = batch.argB
  let i = 0
  while (i < count) {
    const kind = kinds[i]!
    if (!hasRequirements && (kind === CmdKind.Despawn || kind === CmdKind.Spawn)) {
      let end = i
      let minSpawnId = Infinity
      let despawnCount = 0
      let spawnCount = 0
      while (end < count) {
        const k = kinds[end]!
        if (k === CmdKind.Despawn) {
          const id = ids[end]!
          // Stop if this despawn could target an entity spawned earlier in the same run.
          if (id >= minSpawnId) break
          batchDespawnIds[despawnCount++] = id
          end++
        } else if (k === CmdKind.Spawn) {
          const draft = argA[end] as Entity.EntityDraft<S, any, any, any>
          if (draft.relations.length > 0) break
          const id = ids[end]!
          if (id < minSpawnId) minSpawnId = id
          batchSpawnIds[spawnCount] = id
          batchSpawnDrafts[spawnCount] = draft
          spawnCount++
          end++
        } else {
          break
        }
      }
      if (end > i) {
        if (despawnCount > 0) batchOps.destroyBatch(batchDespawnIds, 0, despawnCount)
        if (spawnCount > 0) {
          batchOps.spawnBatch(batchSpawnIds, batchSpawnDrafts, 0, spawnCount)
          for (let k = 0; k < spawnCount; k++) batchSpawnDrafts[k] = undefined as never
          if (spawnCount > 4096) {
            batchSpawnIds.length = 0
            batchSpawnDrafts.length = 0
          }
        }
        if (despawnCount > 4096) batchDespawnIds.length = 0
        i = end
        continue
      }
    }
    if (kind === CmdKind.Despawn) {
      let end = i + 1
      while (end < count && kinds[end] === CmdKind.Despawn) end++
      if (end - i >= 2) {
        batchOps.destroyBatch(ids, i, end)
      } else {
        commandWorld.destroyEntity(ids[i]! as Entity.EntityId<S, any>)
      }
      i = end
      continue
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
          batchOps.removeSingleBatch(ids, i, end, desc)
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
          batchOps.insertSingleBatch(ids, batchScratchVals, i, end, desc)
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
  readonly spawn: (draft: Entity.EntityDraft<S, any, Root, any>) => Entity.EntityId<S, Root>
  readonly spawnIn: (scope: EntityScope.EntityScope<string, Root>, draft: Entity.EntityDraft<S, any, Root, any>) => Entity.EntityId<S, Root>
  readonly insert: (entity: Entity.EntityId<S, Root>, ...entries: ReadonlyArray<Command.SchemaEntry<S>>) => Entity.EntityId<S, Root>
  readonly despawn: (entity: Entity.EntityId<S, Root>) => void
  readonly despawnScope: (scope: EntityScope.EntityScope<string, Root>) => void
  readonly remove: (entity: Entity.EntityId<S, Root>, ...descriptors: ReadonlyArray<Descriptor<"component", string, any>>) => Entity.EntityId<S, Root>
  readonly relate: (entity: Entity.EntityId<S, Root>, relation: Relation.Relation.Any, target: Entity.EntityId<S, Root>) => void
  readonly unrelate: (entity: Entity.EntityId<S, Root>, relation: Relation.Relation.Any) => void
  readonly reorderChildren: (entity: Entity.EntityId<S, Root>, relation: Relation.Relation.Hierarchy, children: ReadonlyArray<Entity.EntityId<S, Root>>) => void
}

export interface FastCommandQueue<S extends Schema.Any, Root = unknown> extends Omit<CommandMethods<S, Root>, "insert" | "remove"> {
  readonly insert: (target: Entity.EntityId<S, Root>, entries: ReadonlyArray<Command.SchemaEntry<S>>) => Entity.EntityId<S, Root>
  readonly remove: (target: Entity.EntityId<S, Root>, descriptors: ReadonlyArray<Descriptor<"component", string, any>>) => Entity.EntityId<S, Root>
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
export const makeFastCommands = <S extends Schema.Any, Root = unknown>(
  allocateId: () => Entity.EntityId<S, Root>,
  isValidQueryTarget: (id: number) => boolean,
  freeze?: (value: unknown) => void
): FastCommandQueue<S, Root> => {
  const buffer = new CommandBuffer<S>()
  let firstSpawnId = -1
  let lastSpawnId = -1

  const recordSpawn = (id: number): void => {
    if (firstSpawnId === -1) firstSpawnId = id
    lastSpawnId = id
  }

  const wasSpawnedThisRun = (id: number): boolean =>
    firstSpawnId !== -1 && id >= firstSpawnId && id <= lastSpawnId

  return {
    buffer,
    spawn(draft) {
      const id = allocateId()
      if (freeze !== undefined) {
        const comps = draft.components
        for (let i = 0; i < comps.length; i++) freeze(comps[i]![1])
      }
      recordSpawn(id)
      buffer.push(CmdKind.Spawn, id, draft, undefined)
      return id
    },
    spawnIn(scope, draft) {
      const id = allocateId()
      if (freeze !== undefined) {
        const comps = draft.components
        for (let i = 0; i < comps.length; i++) freeze(comps[i]![1])
      }
      recordSpawn(id)
      buffer.push(CmdKind.SpawnIn, id, draft, scope)
      return id
    },
    insert(target, entries) {
      if (freeze !== undefined) {
        for (let i = 0; i < entries.length; i++) freeze(entries[i]![1])
      }
      buffer.push(CmdKind.Insert, target, entries, undefined)
      return target
    },
    despawn(entity) {
      const valid = wasSpawnedThisRun(entity) || isValidQueryTarget(entity)
      buffer.push(valid ? CmdKind.Despawn : CmdKind.DespawnStale, entity, undefined, undefined)
    },
    despawnScope(scope) {
      buffer.push(CmdKind.DespawnScope, 0, scope, undefined)
    },
    remove(target, descriptors) {
      const valid = wasSpawnedThisRun(target) || isValidQueryTarget(target)
      buffer.push(valid ? CmdKind.Remove : CmdKind.RemoveStale, target, descriptors, undefined)
      return target
    },
    relate(entity, relation, target) {
      buffer.push(CmdKind.Relate, entity, relation, target)
    },
    unrelate(entity, relation) {
      buffer.push(CmdKind.Unrelate, entity, relation, undefined)
    },
    reorderChildren(entity, relation, children) {
      buffer.push(CmdKind.ReorderChildren, entity, relation, children)
    },
    resetSpawns() {
      firstSpawnId = -1
      lastSpawnId = -1
    },
    discard() {
      firstSpawnId = -1
      lastSpawnId = -1
      buffer.clear()
    }
  }
}

const staleCommands = (): never => {
  throw new Error("Use commands only in the system invocation that supplied them")
}

/** A retained command method must never enqueue work in a later invocation. */
export const commandView = <S extends Schema.Any, Root>(
  queue: FastCommandQueue<S, Root>,
  serial: number,
  inv: { readonly serial: number },
  isRunActive: (serial: number) => boolean
): CommandMethods<S, Root> => ({
  spawn(draft) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    return queue.spawn(draft)
  },
  spawnIn(scope, draft) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    return queue.spawnIn(scope, draft)
  },
  despawn(entity) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    queue.despawn(entity)
  },
  despawnScope(scope) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    queue.despawnScope(scope)
  },
  insert(entity, ...entries) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    return queue.insert(entity, entries)
  },
  remove(entity, ...descriptors) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    return queue.remove(entity, descriptors)
  },
  relate(entity, relation, target) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    queue.relate(entity, relation, target)
  },
  unrelate(entity, relation) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    queue.unrelate(entity, relation)
  },
  reorderChildren(entity, relation, children) {
    if (inv.serial !== serial && !isRunActive(serial)) staleCommands()
    queue.reorderChildren(entity, relation, children)
  }
})
