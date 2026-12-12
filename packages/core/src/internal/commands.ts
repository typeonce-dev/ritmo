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

  // Keep capacity across ordinary frames. Only the active prefix belongs to
  // this batch, including when a checkpoint is taken between two flushes.
  length = 0

  push(kind: CmdKind, id: number, a: unknown, b: unknown): void {
    const i = this.length++
    this.kinds[i] = kind
    this.ids[i] = id
    this.argA[i] = a
    this.argB[i] = b
  }

  truncate(length: number): void {
    // A level load should not pin its high-water mark on every producer.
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
    // A first producer can transfer its whole batch in constant time.
    // Checkpoint snapshots own copies, and the producer takes back the
    // empty vectors. Later producers must append in schedule order.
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

interface CommandMethods<S extends Schema.Any, Root> {
  readonly spawn: (draft: Entity.EntityDraft<S, any, Root, any>) => Entity.EntityId<S, Root>
  readonly spawnIn: (scope: EntityScope.EntityScope<string, Root>, draft: Entity.EntityDraft<S, any, Root, any>) => Entity.EntityId<S, Root>
  readonly insert: (entity: Entity.EntityId<S, Root> | { readonly id: Entity.EntityId<S, Root> }, ...entries: ReadonlyArray<Command.SchemaEntry<S>>) => Entity.EntityId<S, Root>
  readonly despawn: (entity: Entity.EntityId<S, Root> | { readonly id: Entity.EntityId<S, Root> }) => void
  readonly despawnScope: (scope: EntityScope.EntityScope<string, Root>) => void
  readonly remove: (entity: Entity.EntityId<S, Root> | { readonly id: Entity.EntityId<S, Root> }, ...descriptors: ReadonlyArray<Descriptor<"component", string, any>>) => Entity.EntityId<S, Root>
  readonly relate: (entity: Entity.EntityId<S, Root>, relation: Relation.Relation.Any, target: Entity.EntityId<S, Root>) => void
  readonly unrelate: (entity: Entity.EntityId<S, Root>, relation: Relation.Relation.Any) => void
  readonly reorderChildren: (entity: Entity.EntityId<S, Root>, relation: Relation.Relation.Hierarchy, children: ReadonlyArray<Entity.EntityId<S, Root>>) => void
}

export interface FastCommandQueue<S extends Schema.Any, Root = unknown> extends Omit<CommandMethods<S, Root>, "insert" | "remove"> {
  readonly insert: (target: Parameters<CommandMethods<S, Root>["insert"]>[0], entries: ReadonlyArray<Command.SchemaEntry<S>>) => Entity.EntityId<S, Root>
  readonly remove: (target: Parameters<CommandMethods<S, Root>["remove"]>[0], descriptors: ReadonlyArray<Descriptor<"component", string, any>>) => Entity.EntityId<S, Root>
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
  recordAt: (id: number) => unknown,
  freeze?: (value: unknown) => void
): FastCommandQueue<S, Root> => {
  const buffer = new CommandBuffer<S>()
  let firstSpawnId = -1
  let lastSpawnId = -1

  const targetId = (target: { readonly id: Entity.EntityId<S, Root> }): Entity.EntityId<S, Root> => {
    const current = recordAt(target.id)
    // Missing targets retain the established deferred stale-target semantics.
    if (current !== undefined && current !== target) throw new Error("Resolve the entity in this runtime before queuing a command")
    return target.id
  }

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
      const entity = typeof target === "object" ? targetId(target) : target
      if (freeze !== undefined) {
        for (let i = 0; i < entries.length; i++) freeze(entries[i]![1])
      }
      buffer.push(CmdKind.Insert, entity, entries, undefined)
      return entity
    },
    despawn(entity) {
      if (typeof entity === "object") {
        buffer.push(CmdKind.Despawn, targetId(entity), undefined, undefined)
      } else {
        buffer.push(wasSpawnedThisRun(entity) ? CmdKind.Despawn : CmdKind.DespawnStale, entity, undefined, undefined)
      }
    },
    despawnScope(scope) {
      buffer.push(CmdKind.DespawnScope, 0, scope, undefined)
    },
    remove(target, descriptors) {
      if (typeof target === "object") {
        buffer.push(CmdKind.Remove, targetId(target), descriptors, undefined)
        return target.id
      }
      buffer.push(wasSpawnedThisRun(target) ? CmdKind.Remove : CmdKind.RemoveStale, target, descriptors, undefined)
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

// Keep destructuring valid, including a detached method. Bind only methods
// that the system actually calls. An idle command queue needs no closures.
class CommandView<S extends Schema.Any, Root> {
  readonly #queue: FastCommandQueue<S, Root>
  readonly #run: { readonly owner: unknown }

  constructor(queue: FastCommandQueue<S, Root>, run: { readonly owner: unknown }) {
    this.#queue = queue
    this.#run = run
  }

  #active() {
    if (this.#run.owner === undefined) throw new Error("Use commands only in the system invocation that supplied them")
    return this.#queue
  }

  #spawn: CommandMethods<S, Root>["spawn"] | undefined
  get spawn(): CommandMethods<S, Root>["spawn"] {
    return this.#spawn ??= (draft) => this.#active().spawn(draft)
  }

  #spawnIn: CommandMethods<S, Root>["spawnIn"] | undefined
  get spawnIn(): CommandMethods<S, Root>["spawnIn"] {
    return this.#spawnIn ??= (scope, draft) => this.#active().spawnIn(scope, draft)
  }

  #despawn: CommandMethods<S, Root>["despawn"] | undefined
  get despawn(): CommandMethods<S, Root>["despawn"] {
    return this.#despawn ??= (entity) => this.#active().despawn(entity)
  }

  #despawnScope: CommandMethods<S, Root>["despawnScope"] | undefined
  get despawnScope(): CommandMethods<S, Root>["despawnScope"] {
    return this.#despawnScope ??= (scope) => this.#active().despawnScope(scope)
  }

  #insert: CommandMethods<S, Root>["insert"] | undefined
  get insert(): CommandMethods<S, Root>["insert"] {
    return this.#insert ??= (entity, ...entries) => this.#active().insert(entity, entries)
  }

  #remove: CommandMethods<S, Root>["remove"] | undefined
  get remove(): CommandMethods<S, Root>["remove"] {
    return this.#remove ??= (entity, ...descriptors) => this.#active().remove(entity, descriptors)
  }

  #relate: CommandMethods<S, Root>["relate"] | undefined
  get relate(): CommandMethods<S, Root>["relate"] {
    return this.#relate ??= (entity, relation, target) => this.#active().relate(entity, relation, target)
  }

  #unrelate: CommandMethods<S, Root>["unrelate"] | undefined
  get unrelate(): CommandMethods<S, Root>["unrelate"] {
    return this.#unrelate ??= (entity, relation) => this.#active().unrelate(entity, relation)
  }

  #reorderChildren: CommandMethods<S, Root>["reorderChildren"] | undefined
  get reorderChildren(): CommandMethods<S, Root>["reorderChildren"] {
    return this.#reorderChildren ??= (entity, relation, children) => this.#active().reorderChildren(entity, relation, children)
  }
}

/** A retained command method must never enqueue work in a later invocation. */
export const commandView = <S extends Schema.Any, Root>(queue: FastCommandQueue<S, Root>, run: { readonly owner: unknown }): CommandMethods<S, Root> =>
  new CommandView(queue, run)
