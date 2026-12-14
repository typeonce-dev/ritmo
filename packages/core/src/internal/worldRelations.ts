/**
 * Opt-in relation storage, traversal, and runtime streams.
 *
 * Self-attached onto `WorldState.relations` when a schema contains descriptors
 * built with `Descriptor.Relation` or `Descriptor.Hierarchy`. Games without
 * relations never bundle this module or `internal/relations.ts`.
 */
import * as Result from "../Result.ts"
import type * as Entity from "./modules/Entity.ts"
import type * as Relation from "./modules/Relation.ts"
import type {
  DroppedRelationReadView,
  LookupApi,
  RelationFailureReadView
} from "./modules/System.ts"
import * as RelationErrors from "./relations.ts"
import * as Streams from "./streams.ts"
import type { ReaderState } from "./runtimeSymbol.ts"
import { relationAttachSymbol } from "./featureSymbols.ts"
import { entityIdOf, isLive } from "./world.ts"
import type { WorldState } from "./world.ts"

const noSources: ReadonlyArray<number> = /*#__PURE__*/ Object.freeze([])

export { relationAttachSymbol }

export type RelationAttachFn = (
  w: WorldState,
  definitions: ReadonlyArray<Relation.Relation.Any>
) => WorldRelations

export interface RuntimeRelationDebug {
  readonly isTracing: () => boolean
  readonly recordEffect: (effect: { readonly kind: "relationFailure"; readonly entity: number; readonly relation: string; readonly error: string } | { readonly kind: "relationDropped"; readonly entity: number; readonly relation: string; readonly target: number }) => void
}

export interface RuntimeRelations<Root> {
  readonly relationFailures: Streams.Streams<Relation.Relation.MutationFailure<Relation.Relation.Any, Root>>
  readonly droppedRelations: Streams.Streams<Relation.Relation.Dropped<Relation.Relation.Any, Root>>
  readonly lookup: LookupApi<Root, any>
  readonly appendFailure: (
    relation: Relation.Relation.Any,
    operation: Relation.Relation.MutationOperation,
    sourceId: number,
    targetId: number,
    error: Relation.Relation.MutationError
  ) => void
  readonly makeFailureReadView: <R extends Relation.Relation.Any>(
    relation: R,
    reader: ReaderState
  ) => RelationFailureReadView<R, Root>
  readonly makeDroppedReadView: <R extends Relation.Relation.Any>(
    relation: R,
    reader: ReaderState
  ) => DroppedRelationReadView<R, Root>
  readonly children: <Match>(
    target: Entity.EntityId<Root>,
    relation: Relation.Relation.Any,
    match: (ids: ReadonlyArray<Entity.EntityId<Root>>) => Array<Match>
  ) => Result.Result<Array<Match>, Relation.Relation.LookupError>
  readonly registerReaders: (
    spec: {
      readonly relationFailures: Record<string, { readonly relation: Relation.Relation.Any }>
      readonly droppedRelations: Record<string, { readonly relation: Relation.Relation.Any }>
    },
    reader: ReaderState
  ) => void
  readonly unregisterReader: (reader: ReaderState) => void
  readonly hasLogs: () => boolean
  readonly trim: (boundary: number) => void
  readonly clear: (tick: number) => void
}

export interface WorldRelations {
  readonly definitions: ReadonlyArray<Relation.Relation.Any>
  readonly targets: Map<symbol, Map<number, number>>
  readonly sources: Map<symbol, Map<number, Array<number>>>
  readonly versions: Map<symbol, number>
  active: number
  droppedEdge: ((sourceId: number, relation: Relation.Relation.Any, targetId: number) => void) | undefined
  bump(key: symbol): void
  version(key: symbol): number
  sourceIds(relation: Relation.Relation.Any, targetId: number): ReadonlyArray<number>
  sourcesMap(relation: Relation.Relation.Any): ReadonlyMap<number, ReadonlyArray<number>> | undefined
  target(relation: Relation.Relation.Any, sourceId: number): number | undefined
  unrelate(sourceId: number, relation: Relation.Relation.Any): void
  tryRelate(sourceId: number, relation: Relation.Relation.Any, targetId: number): Result.Result<void, Relation.Relation.MutationError>
  reorderChildren(parentId: number, relation: Relation.Relation.Any, childIds: ReadonlyArray<number>): Result.Result<void, Relation.Relation.MutationError>
  cleanupEntity(id: number, destroy: (w: WorldState, id: number) => void): void
  attachRuntime<Root>(streamCapacity: number, getDebug: () => RuntimeRelationDebug | undefined): RuntimeRelations<Root>
}

export const attachWorldRelations: RelationAttachFn = (w, definitions) => {
  const targets = new Map<symbol, Map<number, number>>()
  const sources = new Map<symbol, Map<number, Array<number>>>()
  const versions = new Map<symbol, number>()
  let active = 0
  let droppedEdge: ((sourceId: number, relation: Relation.Relation.Any, targetId: number) => void) | undefined

  const bump = (key: symbol): void => {
    versions.set(key, (versions.get(key) ?? 0) + 1)
  }
  const sourceIds = (relation: Relation.Relation.Any, targetId: number): ReadonlyArray<number> =>
    sources.get(relation.key)?.get(targetId) ?? noSources
  const target = (relation: Relation.Relation.Any, sourceId: number): number | undefined =>
    targets.get(relation.key)?.get(sourceId)
  const addRelatedSource = (relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
    if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, targetId)
    let store = sources.get(relation.key)
    if (store === undefined) sources.set(relation.key, store = new Map())
    const entries = store.get(targetId)
    if (entries === undefined) store.set(targetId, [sourceId])
    else entries.push(sourceId)
  }
  const removeRelatedSource = (relation: Relation.Relation.Any, targetId: number, sourceId: number): void => {
    if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, targetId)
    const store = sources.get(relation.key)
    const entries = store?.get(targetId)
    if (store === undefined || entries === undefined) return
    const next = entries.filter((entry) => entry !== sourceId)
    if (next.length === 0) store.delete(targetId)
    else store.set(targetId, next)
  }
  const unrelate = (sourceId: number, relation: Relation.Relation.Any): void => {
    const map = targets.get(relation.key)
    const previousTarget = map?.get(sourceId)
    if (previousTarget === undefined) return
    if (w.newestMark !== undefined) w.cp!.keepTarget(relation.key, sourceId)
    map!.delete(sourceId)
    active -= 1
    removeRelatedSource(relation, previousTarget, sourceId)
    bump(relation.key)
    if (w.hooks !== undefined && w.hookDepth === 0) w.hooks.unrelated(sourceId, relation)
  }
  const wouldCreateHierarchyCycle = (relation: Relation.Relation.Any, sourceId: number, targetId: number): boolean => {
    let current: number | undefined = targetId
    while (current !== undefined) {
      if (current === sourceId) return true
      current = target(relation, current)
    }
    return false
  }

  return {
    definitions,
    targets,
    sources,
    versions,
    get active() { return active },
    set active(v) { active = v },
    get droppedEdge() { return droppedEdge },
    set droppedEdge(v) { droppedEdge = v },
    bump,
    version: (key) => versions.get(key) ?? 0,
    sourceIds,
    sourcesMap: (relation) => sources.get(relation.key),
    target,
    unrelate,
    tryRelate(sourceId, relation, targetId) {
      if (!isLive(w, sourceId)) return Result.failure(RelationErrors.missingEntityError(sourceId))
      if (!isLive(w, targetId)) return Result.failure(RelationErrors.missingTargetEntityError(sourceId, targetId, relation.name))
      if (!relation.allowSelf && sourceId === targetId) {
        return Result.failure(RelationErrors.selfRelationNotAllowedError(sourceId, relation.name))
      }
      if (relation.relationKind === "hierarchy" && wouldCreateHierarchyCycle(relation, sourceId, targetId)) {
        return Result.failure(RelationErrors.hierarchyCycleError(sourceId, targetId, relation.name))
      }
      let map = targets.get(relation.key)
      if (map === undefined) targets.set(relation.key, map = new Map())
      const previousTarget = map.get(sourceId)
      if (previousTarget !== undefined && previousTarget !== targetId) {
        removeRelatedSource(relation, previousTarget, sourceId)
      }
      if (w.newestMark !== undefined) w.cp!.keepTarget(relation.key, sourceId)
      if (previousTarget === undefined) active += 1
      map.set(sourceId, targetId)
      if (previousTarget !== targetId) addRelatedSource(relation, targetId, sourceId)
      bump(relation.key)
      if (w.hooks !== undefined) w.hooks.related(sourceId, relation, targetId)
      return Result.success(undefined)
    },
    reorderChildren(parentId, relation, childIds) {
      if (!isLive(w, parentId)) return Result.failure(RelationErrors.missingEntityError(parentId))
      const currentChildren = sourceIds(relation, parentId)
      const seenChildren = new Set<number>()
      for (const childId of childIds) {
        if (!isLive(w, childId)) return Result.failure(RelationErrors.missingChildEntityError(parentId, childId, relation.name))
        if (seenChildren.has(childId)) return Result.failure(RelationErrors.duplicateChildError(parentId, childId, relation.name))
        seenChildren.add(childId)
        if (target(relation, childId) !== parentId) {
          return Result.failure(RelationErrors.childNotRelatedToParentError(parentId, childId, relation.name))
        }
      }
      if (currentChildren.length !== childIds.length) return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
      for (const childId of currentChildren) {
        if (!seenChildren.has(childId)) return Result.failure(RelationErrors.childSetMismatchError(parentId, relation.name))
      }
      if (childIds.length > 0) {
        if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, parentId)
        sources.get(relation.key)!.set(parentId, [...childIds])
        bump(relation.key)
      }
      return Result.success(undefined)
    },
    cleanupEntity(id, destroy) {
      for (let i = 0; i < definitions.length; i++) {
        const relation = definitions[i]!
        const srcs = sourceIds(relation, id)
        if (srcs.length > 0) {
          if (w.newestMark !== undefined) w.cp!.keepSources(relation.key, id)
          sources.get(relation.key)!.delete(id)
        }
        if (relation.linkedDespawn) {
          for (let s = 0; s < srcs.length; s++) destroy(w, srcs[s]!)
        } else {
          for (let s = 0; s < srcs.length; s++) {
            const sourceId = srcs[s]!
            unrelate(sourceId, relation)
            if (droppedEdge !== undefined) droppedEdge(sourceId, relation, id)
          }
        }
        unrelate(id, relation)
      }
    },
    attachRuntime<Root>(streamCapacity: number, getDebug: () => RuntimeRelationDebug | undefined): RuntimeRelations<Root> {
      const entityId = (id: number): Entity.EntityId<Root> => entityIdOf(id)
      const relationFailures = Streams.make<Relation.Relation.MutationFailure<Relation.Relation.Any, Root>>(streamCapacity)
      const droppedRelations = Streams.make<Relation.Relation.Dropped<Relation.Relation.Any, Root>>(streamCapacity)

      const appendFailure = (
        relation: Relation.Relation.Any,
        operation: Relation.Relation.MutationOperation,
        sourceId: number,
        targetId: number,
        error: Relation.Relation.MutationError
      ): void => {
        const dbg = getDebug()
        if (dbg !== undefined && dbg.isTracing()) {
          dbg.recordEffect({ kind: "relationFailure", entity: sourceId, relation: relation.name, error: error._tag })
        }
        relationFailures.append(relation.key, w.tick, [
          RelationErrors.mutationFailure(relation, operation, entityIdOf(sourceId), entityIdOf(targetId), error)
        ])
      }

      droppedEdge = (sourceId, relation, targetId) => {
        const dbg = getDebug()
        if (dbg !== undefined && dbg.isTracing()) {
          dbg.recordEffect({ kind: "relationDropped", entity: sourceId, relation: relation.name, target: targetId })
        }
        droppedRelations.append(relation.key, w.tick, [{
          relation,
          source: entityIdOf(sourceId),
          target: entityIdOf(targetId)
        }])
      }

      const lookup = {
        related(id: Entity.EntityId<Root>, relation: Relation.Relation.Any): Result.Result<Entity.EntityId<Root>, Relation.Relation.LookupError> {
          if (!isLive(w, id)) return Result.failure(RelationErrors.missingEntityError(id))
          const targetId = target(relation, id)
          if (targetId === undefined) return Result.failure(RelationErrors.missingRelationError(id, relation.name))
          return Result.success(entityId(targetId))
        },
        relatedSources(id: Entity.EntityId<Root>, relation: Relation.Relation.Any) {
          if (!isLive(w, id)) return Result.failure(RelationErrors.missingEntityError(id))
          return Result.success(sourceIds(relation, id).map(entityId))
        },
        ancestors(id: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy) {
          if (!isLive(w, id)) return Result.failure(RelationErrors.missingEntityError(id))
          const ancestors: Array<Entity.EntityId<Root>> = []
          let current = target(relation, id)
          while (current !== undefined) {
            ancestors.push(entityId(current))
            current = target(relation, current)
          }
          return Result.success(ancestors)
        },
        descendants(id: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy, options?: { readonly order?: "breadth" | "depth" }) {
          if (!isLive(w, id)) return Result.failure(RelationErrors.missingEntityError(id))
          const map = sources.get(relation.key)
          if (map === undefined) return Result.success([])
          const rootChildren = map.get(id)
          if (rootChildren === undefined || rootChildren.length === 0) return Result.success([])
          const descendants: Array<Entity.EntityId<Root>> = []
          if (options?.order === "breadth") {
            const pending = rootChildren.slice()
            for (let index = 0; index < pending.length; index++) {
              const nextId = pending[index]!
              descendants.push(nextId as Entity.EntityId<Root>)
              const children = map.get(nextId)
              if (children !== undefined) {
                for (let child = 0; child < children.length; child++) pending.push(children[child]!)
              }
            }
          } else {
            const pending: Array<number> = new Array(rootChildren.length)
            for (let i = 0, j = rootChildren.length - 1; j >= 0; i++, j--) pending[i] = rootChildren[j]!
            while (pending.length > 0) {
              const nextId = pending.pop()!
              descendants.push(nextId as Entity.EntityId<Root>)
              const children = map.get(nextId)
              if (children !== undefined) {
                for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]!)
              }
            }
          }
          return Result.success(descendants)
        },
        root(id: Entity.EntityId<Root>, relation: Relation.Relation.Hierarchy) {
          if (!isLive(w, id)) return Result.failure(RelationErrors.missingEntityError(id))
          let current: number = id
          let parentId = target(relation, current)
          while (parentId !== undefined) {
            current = parentId
            parentId = target(relation, current)
          }
          return Result.success(entityId(current))
        }
      } as unknown as LookupApi<Root, any>

      return {
        relationFailures,
        droppedRelations,
        lookup,
        appendFailure,
        makeFailureReadView: <R extends Relation.Relation.Any>(relation: R, reader: ReaderState): RelationFailureReadView<R, Root> => ({
          all: () => relationFailures.since(relation.key, reader.streamSince) as unknown as ReadonlyArray<Relation.Relation.MutationFailure<R, Root>>,
          lagged: () => relationFailures.lagged(relation.key, reader.streamSince, reader.registeredAt)
        }),
        makeDroppedReadView: <R extends Relation.Relation.Any>(relation: R, reader: ReaderState): DroppedRelationReadView<R, Root> => ({
          all: () => droppedRelations.since(relation.key, reader.streamSince) as unknown as ReadonlyArray<Relation.Relation.Dropped<R, Root>>,
          lagged: () => droppedRelations.lagged(relation.key, reader.streamSince, reader.registeredAt)
        }),
        children: (id, relation, match) => {
          if (!isLive(w, id)) return Result.failure(RelationErrors.missingEntityError(id))
          return Result.success(match(sourceIds(relation, id).map(entityId)))
        },
        registerReaders: (spec, reader) => {
          for (const access of Object.values(spec.relationFailures)) relationFailures.register(access.relation.key, reader)
          for (const access of Object.values(spec.droppedRelations)) droppedRelations.register(access.relation.key, reader)
        },
        unregisterReader: (reader) => {
          relationFailures.unregister(reader)
          droppedRelations.unregister(reader)
        },
        hasLogs: () => relationFailures.hasLogs() || droppedRelations.hasLogs(),
        trim: (boundary) => {
          if (relationFailures.hasLogs()) relationFailures.trim(boundary)
          if (droppedRelations.hasLogs()) droppedRelations.trim(boundary)
        },
        clear: (tick) => {
          relationFailures.clear(tick)
          droppedRelations.clear(tick)
        }
      }
    }
  }
}
