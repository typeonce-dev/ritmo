/**
 * A system that mirrors ECS entities into renderer nodes.
 *
 * Every renderer integration does the same bookkeeping: keep one node for
 * every entity that has the renderable, the transform, and every required
 * `select` slot; re-apply it when its transform changes; destroy it when the
 * entity loses any of them or despawns. A node appears whichever of those
 * components arrives last, and goes as soon as one leaves. `RenderSync.system(...)` builds one system that does all three,
 * in a safe order (destroy, create, update), for one bound `Game`. What a
 * node looks like and how state is applied stay caller-defined. The registry
 * belongs to the system: when removals were dropped before it read them
 * (`lagged()`, after it did not run for long or after a `runtime.restore`),
 * it destroys every node whose entity no longer matches, and the node of
 * every entity added since, which a load may have given to another entity
 * under the same id: that entity gets a new node. So give each
 * `RenderSync.system` its own registry.
 *
 * Change detection is per system, so the system sees every addition, change,
 * and removal exactly once, wherever it sits in the schedule, and applies each
 * node at most once per run: a node created in a run is not applied again for
 * the same changes. `redrawOn` lists more components whose changes re-run
 * `apply`, for node state beyond the transform (animation frames, tints,
 * interpolation). Place the system after the `applyDeferred()` that commits
 * spawns to render new entities in the same tick.
 *
 * A node follows its renderable: when the entity's renderable value is no
 * longer the one its node was made from (a system wrote another one, or
 * after a rewind another entity holds an id the system drew), the node is
 * destroyed and made again from the new value, then applied. An equal value,
 * compared as plain data, keeps the node. Making a node costs more than
 * applying one, so the renderable holds what decides which node to make (a
 * kind, a texture, a mesh), and what changes while the node lives (a frame,
 * a tint, a facing) goes in other components, listed in `redrawOn` and set by
 * `apply`.
 *
 * `create` and `apply` receive one context: the renderable and transform
 * values, the entity id, extra read-only slots declared in `select` (as read
 * cells in `data`), resources declared in `resources` (as read cells), and extra
 * services declared in `services`. Those resources and services become
 * runtime requirements like the registry itself.
 *
 * With `hierarchy` (a `Descriptor.Hierarchy` of the game), a child's node is
 * attached under its parent's node instead of the root, and moved whenever
 * its parent changes, so the renderer composes the transforms: `apply` sets
 * the child's own (local) transform, relative to the parent's node, and no
 * world-transform math happens in the system.
 *
 * Its spec is erased, so it does not count as a writer for
 * `Game.System.thisTick(...)` order checks.
 *
 * @module RenderSync
 * @docGroup render
 *
 * @example
 * ```ts
 * import { Sprite, type Texture } from "pixi.js"
 *
 * const Assets = Descriptor.Service<{ readonly textures: Readonly<Record<string, Texture>> }>()("Game/Assets")
 * // ---cut---
 * const Sprites = Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()("Game/Sprites")
 *
 * const Render = RenderSync.system(Game, {
 *   name: "Game/Render",
 *   renderable: Renderable,
 *   transform: Position,
 *   registry: Sprites,
 *   services: { assets: Assets },
 *   create: ({ renderable, services }) => new Sprite(services.assets.textures[renderable.texture]),
 *   apply: (sprite, { transform }) => sprite.position.set(transform.x, transform.y)
 * })
 *
 * const update = Game.Schedule(Move, Game.Schedule.applyDeferred(), Render)
 * ```
 */
import type { Descriptor } from "@typeonce/ritmo/Descriptor"
import type { Condition, ConditionNeedsFromConditions } from "@typeonce/ritmo/Machine"
import type * as Entity from "@typeonce/ritmo/Entity"
import type { Relation } from "@typeonce/ritmo/Relation"
import type { OptionalReadAccess, ReadAccess, ReadCell, ReadonlyValue } from "@typeonce/ritmo/Query"
import type { Schema } from "@typeonce/ritmo/Schema"
import type { HierarchicalNodeRegistry, NodeRegistry } from "./NodeRegistry.ts"
import { added as queryAdded, anyOf as queryAnyOf, changed as queryChanged } from "@typeonce/ritmo/Query"
import { readRemoved } from "@typeonce/ritmo/System"

type RegistryService = Descriptor<"service", string, any>
type ServiceDescriptor = Descriptor<"service", string, any>
type ResourceDescriptor = Descriptor<"resource", string, any>

type CheckedRegistryForHierarchy<Registry extends RegistryService, Hierarchy> =
  Descriptor.Value<Registry> extends NodeRegistry<any>
    ? [Hierarchy] extends [undefined]
      ? Registry
      : Descriptor.Value<Registry> extends HierarchicalNodeRegistry<any>
        ? Registry
        : "RenderSync with a hierarchy requires a HierarchicalNodeRegistry service (pass attachChild(node, parent) to NodeRegistry.make, or use PixiNodeRegistry.make)"
    : "registry must be a NodeRegistry service"

/**
 * The `hierarchy` option: a `Descriptor.Hierarchy` relation of the game's
 * schema, or a message naming the fix for anything else.
 */
export type HierarchyOption<S extends Schema.Any, H> =
  [H] extends [undefined] ? H
  : [H] extends [Schema.RelationDescriptor<S>]
    ? [H] extends [Relation.Hierarchy]
      ? H
      : "hierarchy must be a Descriptor.Hierarchy relation: a Descriptor.Relation does not make a parent's node hold its children"
    : "hierarchy must be a relation of the game's schema: add it to Schema.fragment({ relations })"

/**
 * The node type held by a registry service.
 */
export type NodeOf<R extends RegistryService> =
  Descriptor.Value<R> extends NodeRegistry<infer Node> ? Node : never

/**
 * Extra read-only slots available to `create` and `apply`.
 */
export type Selection<S extends Schema.Any> = Readonly<Record<
  string,
  ReadAccess<Schema.ComponentDescriptor<S>> | OptionalReadAccess<Schema.ComponentDescriptor<S>>
>>

type SelectionCells<Select> = {
  readonly [K in keyof Select]:
    Select[K] extends ReadAccess<infer D> ? ReadCell<Descriptor.Value<D>>
    : Select[K] extends OptionalReadAccess<infer D> ? ReadCell<Descriptor.Value<D>> | undefined
    : never
}

type ResourceCells<Resources> = {
  readonly [K in keyof Resources]: Resources[K] extends ResourceDescriptor ? ReadCell<Descriptor.Value<Resources[K]>> : never
}

type ServiceValues<Services> = {
  readonly [K in keyof Services]: Services[K] extends ServiceDescriptor ? Descriptor.Value<Services[K]> : never
}

/** The transform value a callback sees: `undefined` when no transform is configured. */
export type TransformValue<Transform> =
  Transform extends Descriptor<"component", string, any> ? ReadonlyValue<Descriptor.Value<Transform>> : undefined

/**
 * What `create` and `apply` see for one entity.
 */
export interface NodeContext<
  S extends Schema.Any,
  Root,
  Renderable extends Schema.ComponentDescriptor<S>,
  Transform extends Schema.ComponentDescriptor<S> | undefined,
  Select,
  Services,
  Resources = {}
> {
  readonly entity: Entity.EntityId<Root>
  readonly renderable: ReadonlyValue<Descriptor.Value<Renderable>>
  readonly transform: TransformValue<Transform>
  readonly data: SelectionCells<Select>
  readonly resources: ResourceCells<Resources>
  readonly services: ServiceValues<Services>
}

/** The options of `system`. */
export interface Options<
  S extends Schema.Any,
  Root,
  Renderable extends Schema.ComponentDescriptor<S>,
  Transform extends Schema.ComponentDescriptor<S> | undefined,
  Registry extends RegistryService,
  Select extends Selection<S>,
  Services extends Readonly<Record<string, ServiceDescriptor>>,
  Resources extends Readonly<Record<string, Schema.ResourceDescriptor<S>>> = {},
  When extends ReadonlyArray<Condition> = readonly [],
  Hierarchy extends Relation.Any | undefined = undefined
> {
  /** The system name. */
  readonly name: string
  /**
   * The component whose presence means "this entity has a node", and whose
   * value decides which node `create` makes. When the entity's value is no
   * longer the one its node was made from, the node is destroyed and made
   * again from the new value; an equal value (compared as plain data) keeps
   * it. Keep here only what decides which node to make (a kind, a texture, a
   * mesh): a field written while the node lives (a frame, a tint) would make
   * the node again each time. Put that in its own component, listed in
   * `redrawOn` and set by `apply`.
   */
  readonly renderable: Renderable
  /**
   * The component applied to the node on creation and whenever it changes.
   * Omit it when nodes are placed some other way every frame (for example
   * by `interpolate`); `apply` then runs on creation and on `redrawOn`
   * changes only.
   */
  readonly transform?: Transform
  /** The service providing the node registry (requires a HierarchicalNodeRegistry when `hierarchy` is set). */
  readonly registry: CheckedRegistryForHierarchy<Registry, Hierarchy>
  /** Extra read-only query slots passed to the callbacks as `data`. */
  readonly select?: Select
  /** Extra services passed to the callbacks as `services`. */
  readonly services?: Services
  /** Resources passed to the callbacks as read-only cells in `resources`. */
  readonly resources?: Resources
  /**
   * More components whose changes re-run `apply`, for node state other than
   * the transform: animation frames, tints, interpolation. This is where data
   * that changes while the node lives belongs, not in the renderable, whose
   * new values make the node again (listing the renderable here only re-runs
   * `apply` when it is written with an equal value). `apply` then runs once
   * per changed entity per sync, however many of these changed, so it should
   * set the node's state rather than increment it.
   */
  readonly redrawOn?: ReadonlyArray<Schema.ComponentDescriptor<S>>
  /**
   * Run conditions, like a system's `when`. While they fail, nothing is
   * created, updated, or destroyed; additions, changes, and removals are
   * seen when the system runs again.
   */
  readonly when?: When
  /**
   * A `Descriptor.Hierarchy` of the game whose tree the nodes follow: a
   * child's node is attached under its parent's node (`attach(node, parent)`)
   * when the parent has a node in this registry, and at the root otherwise,
   * and is moved when the parent changes, is removed, or gains or loses its
   * node. Only the direct parent counts: a child of a parent without a node
   * sits at the root, not under a grandparent. `apply` then receives the
   * child's own components, which the renderer composes with its parent's
   * node: a child's transform is local to its parent. Despawning a parent
   * despawns its children (hierarchies despawn together), so their nodes go
   * with it; a parent that only loses its node hands its children's nodes
   * back to the root. Each run checks every renderable entity that has a
   * parent, so the cost grows with the number of children, not of changes.
   */
  readonly hierarchy?: HierarchyOption<S, Hierarchy>
  /**
   * Builds the node for a new renderable entity, and again whenever the
   * entity's renderable takes a value other than the one its node was made
   * from (the old node is destroyed first). Build from the renderable what
   * stays for the node's life; `apply` runs right after and sets the rest.
   */
  readonly create: (context: NodeContext<S, Root, Renderable, Transform, Select, Services, Resources>) => NodeOf<Registry>
  /**
   * Applies the current state to the node: on creation (also of a node made
   * again for a new renderable value), and whenever the transform or a
   * `redrawOn` component changes. Set here everything that changes while the
   * node lives, from the transform and the `redrawOn` components.
   */
  readonly apply: (node: NodeOf<Registry>, context: NodeContext<S, Root, Renderable, Transform, Select, Services, Resources>) => void
}

/**
 * The generated system. It requires the registry and any extra resources and
 * services.
 */
export type RenderSystem<S extends Schema.Any, Root, Needs extends ServiceDescriptor | ResourceDescriptor | ConditionNeedsFromConditions<ReadonlyArray<Condition>>> =
  Schema.BoundSystem<S, Root, any, never, string, Needs>

/**
 * Builds the render system for one renderable component: it creates,
 * applies, and destroys that component's nodes. To place nodes between fixed
 * steps every frame, add `interpolate` on the same registry after it.
 */
export const system = <
  S extends Schema.Any,
  Root,
  const Renderable extends Schema.ComponentDescriptor<S>,
  const Registry extends RegistryService,
  const Select extends Selection<S> = {},
  const Services extends Readonly<Record<string, ServiceDescriptor>> = {},
  const Resources extends Readonly<Record<string, Schema.ResourceDescriptor<S>>> = {},
  const When extends ReadonlyArray<Condition<Root>> = readonly [],
  const Transform extends Schema.ComponentDescriptor<S> | undefined = undefined,
  const Hierarchy extends Relation.Any | undefined = undefined
>(
  Game: Schema.Game<S, Root>,
  options: Options<S, Root, Renderable, Transform, Registry, Select, Services, Resources, When, Hierarchy>
): RenderSystem<S, Root, Registry | Services[keyof Services] | Resources[keyof Resources] | ConditionNeedsFromConditions<When>> => {
  type Node = NodeOf<Registry>
  type Context = NodeContext<S, Root, Renderable, Transform, Select, Services, Resources>
  // Internally the generic descriptors are erased; the public result type
  // above carries the exact requirements (the registry and extra services).
  const System = Game.System as unknown as (name: string, spec: object, run: (context: any) => void) => unknown
  const Query = Game.Query as unknown as (spec: object) => object
  const anyOf = queryAnyOf as unknown as (...filters: ReadonlyArray<object>) => object
  const transform = options.transform as Schema.ComponentDescriptor<S> | undefined
  const hierarchy = options.hierarchy as Schema.RelationDescriptor<S> | undefined
  const selection = {
    ...options.select,
    __renderable: Game.Query.read(options.renderable),
    ...(transform === undefined ? {} : { __transform: Game.Query.read(transform) }),
    ...(hierarchy === undefined ? {} : { __parent: Game.Query.optionalRelation(hierarchy) })
  }
  const services: Record<string, unknown> = { __registry: Game.System.service(options.registry as Registry) }
  for (const [key, descriptor] of Object.entries(options.services ?? {})) {
    services[key] = Game.System.service(descriptor)
  }
  const resources: Record<string, unknown> = {}
  for (const [key, descriptor] of Object.entries(options.resources ?? {})) {
    resources[key] = Game.System.readResource(descriptor)
  }

  // Builds a monomorphic row reader once per batch for a scalar/object or SoA struct column.
  const makeColumnReader = (column: unknown): ((row: number) => unknown) => {
    if (column === undefined) return () => undefined
    if (Array.isArray(column) || ArrayBuffer.isView(column)) {
      const arr = column as ArrayLike<unknown>
      return (row: number) => arr[row]
    }
    const entries = Object.entries(column as Record<string, ArrayLike<unknown>>)
    if (entries.length === 2) {
      const [k0, c0] = entries[0]!
      const [k1, c1] = entries[1]!
      return (row: number) => ({ [k0]: c0[row], [k1]: c1[row] })
    }
    return (row: number) => {
      const out: Record<string, unknown> = {}
      for (let i = 0; i < entries.length; i++) {
        const [field, arr] = entries[i]!
        out[field] = arr[row]
      }
      return out
    }
  }

  // The selected slots as read cells of one entity, for the callbacks: an optional slot is `undefined` while empty.
  const selectedSlots = Object.entries(options.select ?? {}).map(([slot, access]) => [slot, access.mode === "optional"] as const)
  const noCells = {}
  const makeSelectedReaders = (batch: Record<string, any>): ReadonlyArray<readonly [string, ((row: number) => unknown) | undefined]> => {
    if (selectedSlots.length === 0) return []
    return selectedSlots.map(([slot, optional]) => {
      const col = batch[slot]
      return [slot, optional && col === undefined ? undefined : makeColumnReader(col)] as const
    })
  }
  const selectedCells = (
    readers: ReadonlyArray<readonly [string, ((row: number) => unknown) | undefined]>,
    row: number
  ): object => {
    if (readers.length === 0) return noCells
    const cells: Record<string, unknown> = {}
    for (let i = 0; i < readers.length; i++) {
      const [slot, reader] = readers[i]!
      cells[slot] = reader === undefined ? undefined : { get: () => reader(row) }
    }
    return cells
  }

  // The components an entity needs to have a node: the query's required slots.
  const required = [
    options.renderable,
    ...(transform === undefined ? [] : [transform]),
    ...Object.values(options.select ?? {}).flatMap((access) => access.mode === "read" ? [access.descriptor] : [])
  ].filter((descriptor, index, all) => all.indexOf(descriptor) === index)

  // A changed query also sees additions. Reuse it for membership rather
  // than querying a moving transform twice on every frame.
  const triggers = [...new Set([...(transform === undefined ? [] : [transform]), ...(options.redrawOn ?? [])])]
  const additions = required.filter((descriptor) => !triggers.includes(descriptor))
  const queries: Record<string, object> = {}
  const removedReads: Record<string, unknown> = {}
  required.forEach((descriptor, index) => {
    // Despawns are recorded as removals of every component, so these cover them too.
    removedReads[`removed${index}`] = readRemoved(descriptor)
  })
  // When `apply` runs: a required component was added, or a trigger changed.
  const applyFilters = [
    ...additions.map((descriptor) => queryAdded(descriptor)),
    ...triggers.map((trigger) => queryChanged(trigger))
  ]
  // A node follows its renderable, so the sync also meets every entity whose
  // renderable changed, to compare it with the value its node was made from.
  const renderableTriggers = triggers.includes(options.renderable)
  const syncFilters = renderableTriggers ? applyFilters : [...applyFilters, queryChanged(options.renderable)]
  // One query: an entity whose required component was added, or whose
  // trigger or renderable changed, is synced once.
  queries["sync"] = Query({ selection, filters: [syncFilters.length === 1 ? syncFilters[0] : anyOf(...syncFilters)] })
  // Whether `apply` runs for an entity the sync met only for its renderable:
  // looked up (`get` checks one entity against the filters for this reader)
  // when the renderable was written with an equal value, never iterated.
  queries["applies"] = Query({
    selection: { __renderable: Game.Query.read(options.renderable) },
    filters: [applyFilters.length === 1 ? applyFilters[0] : anyOf(...applyFilters)]
  })
  // Every entity that should have a node: read only after removals were lost.
  queries["members"] = Query({
    selection: { __renderable: Game.Query.read(options.renderable) },
    with: required.filter((descriptor) => descriptor !== options.renderable)
  })
  // Every entity added since the last run: read only after removals were lost.
  queries["added"] = Query({ selection: { __renderable: Game.Query.read(options.renderable) }, filters: [queryAdded(options.renderable)] })
  // Every renderable entity with a parent: checked each run against where
  // its node is attached. There is no per-reader filter for relation edges.
  if (hierarchy !== undefined) {
    queries["parented"] = Query({ selection: { __parent: Game.Query.readRelation(hierarchy) }, with: [options.renderable] })
  }

  // The renderable value each node was made from, by entity, for each
  // registry (one system may run in several runtimes). World values are
  // never mutated, so a value still held here by reference is unchanged.
  const madeFrom = new WeakMap<NodeRegistry<Node>, Map<number, unknown>>()
  const sourcesOf = (registry: NodeRegistry<Node>): Map<number, unknown> => {
    let sources = madeFrom.get(registry)
    if (sources === undefined) madeFrom.set(registry, sources = new Map())
    return sources
  }
  const destroy = (registry: NodeRegistry<Node>, sources: Map<number, unknown>, entity: number): void => {
    registry.remove(entity)
    sources.delete(entity)
  }

  // The context of the node being created, read by one shared thunk, so a
  // creation allocates no closure.
  let creating: Context | undefined
  const createNode = (): Node => options.create(creating!)
  const create = (
    registry: NodeRegistry<Node>,
    sources: Map<number, unknown>,
    entityId: number,
    batch: Record<string, any>,
    row: number,
    context: Context
  ): Node => {
    // A child met before its parent's node exists starts at the root; the
    // reattach pass moves it under the parent in this same run.
    // Read `batch.__parent` lazily here so update-only ticks never materialize the relation column.
    const parent: number | undefined = hierarchy === undefined
      ? undefined
      : (batch["__parent"] as ReadonlyArray<number | undefined> | undefined)?.[row]
    creating = context
    const node = registry.ensure(entityId, createNode, parent)
    creating = undefined
    sources.set(entityId, context.renderable)
    return node
  }

  // An entity whose renderable is not the value its node was made from (by
  // reference): another value makes the node again, an equal one keeps it
  // and is applied only when the entity was met for more than its renderable.
  // A node the system did not make is applied as it is.
  const follow = (
    registry: NodeRegistry<Node>,
    sources: Map<number, unknown>,
    applies: { get(entity: number): { readonly ok: boolean } },
    entityId: number,
    batch: Record<string, any>,
    row: number,
    node: Node,
    context: Context
  ): void => {
    if (!sources.has(entityId)) return options.apply(node, context)
    if (!sameValue(sources.get(entityId), context.renderable)) {
      registry.remove(entityId)
      return options.apply(create(registry, sources, entityId, batch, row, context), context)
    }
    sources.set(entityId, context.renderable)
    if (renderableTriggers || applies.get(entityId).ok) options.apply(node, context)
  }

  const built = System(options.name, {
    queries,
    removed: removedReads,
    resources,
    services,
    when: options.when ?? []
  }, ({ queries, removed, resources, services, lookup }) => {
    const registry = services.__registry as NodeRegistry<Node>
    const sources = sourcesOf(registry)
    // Destroy first: an entity that lost a required component has no node,
    // and one that lost it and got it back since the last run gets a fresh one.
    let lagged = false
    for (let index = 0; index < required.length; index++) {
      const stream = removed[`removed${index}`]
      for (const entity of stream.all()) destroy(registry, sources, entity)
      if (stream.lagged()) lagged = true
    }
    // Removals were dropped before this system read them (it did not run
    // for longer than the stream keeps them, or a restore replaced the
    // world): destroy every node whose entity no longer has one, so none
    // stays on screen, and every node of an entity added since, which may
    // be another entity under the same id. The sync then makes those once.
    if (lagged) {
      const members = new Set<number>()
      for (const batch of queries["members"].each()) {
        const { count, entities } = batch
        for (let i = 0; i < count; i++) members.add(entities[i])
      }
      for (const [entity] of [...registry.entries()]) {
        if (!members.has(entity)) destroy(registry, sources, entity)
      }
      for (const batch of queries["added"].each()) {
        const { count, entities } = batch
        for (let i = 0; i < count; i++) destroy(registry, sources, entities[i])
      }
    }

    const applies = queries["applies"]
    const hasSelected = selectedSlots.length > 0
    for (const batch of queries["sync"].each()) {
      const { count, entities } = batch
      const readRenderable = makeColumnReader(batch["__renderable"])
      const readTransform = transform === undefined ? undefined : makeColumnReader(batch["__transform"])
      const selectedReaders = hasSelected ? makeSelectedReaders(batch) : []
      for (let i = 0; i < count; i++) {
        const entityId = entities[i]
        const renderable = readRenderable(i)
        const context = {
          entity: entityId,
          renderable,
          transform: readTransform === undefined ? undefined : readTransform(i),
          data: hasSelected ? selectedCells(selectedReaders, i) : noCells,
          resources,
          services
        } as unknown as Context
        const node = registry.get(entityId)
        if (node === undefined) options.apply(create(registry, sources, entityId, batch, i, context), context)
        else if (sources.get(entityId) !== renderable) follow(registry, sources, applies, entityId, batch, i, node, context)
        else options.apply(node, context)
      }
    }

    if (hierarchy !== undefined) reattach(registry, queries["parented"], lookup, hierarchy)
  }) as Record<PropertyKey, unknown>
  built[Symbol.for("ritmo/renderSyncRenderable")] = options.renderable.name
  return built as unknown as RenderSystem<S, Root, Registry | Services[keyof Services] | Resources[keyof Resources] | ConditionNeedsFromConditions<When>>
}

// The lookups `reattach` uses, with the generic ids erased.
interface HierarchyLookup {
  related(entity: number, relation: unknown): { readonly ok: boolean }
  ancestors(entity: number, relation: unknown): { readonly ok: true; readonly value: ReadonlyArray<number> } | { readonly ok: false }
}

interface ParentedQuery {
  each(): ReadonlyArray<{ readonly count: number; readonly entities: ArrayLike<number>; readonly __parent: ReadonlyArray<number> }>
}

// Moves every node whose parent changed since it was attached: the entity
// gained, lost, or changed its parent, or the parent gained or lost its node.
// There is no per-reader filter for relation edges, so every parented entity
// is checked each run. Leaving parents go first, then the rest in depth
// order (parents before children), so a node never moves under a node that
// is still inside it and each move happens once.
const reattach = (
  registry: NodeRegistry<unknown>,
  parented: ParentedQuery,
  lookup: HierarchyLookup,
  hierarchy: unknown
): void => {
  let moves: Array<{ readonly entity: number; readonly parent: number | undefined; depth: number }> | undefined
  // Nested nodes whose entity still has a parent; any other nested node lost it.
  let stillParented = 0
  for (const batch of parented.each()) {
    const { count, entities, __parent } = batch
    for (let i = 0; i < count; i++) {
      const entity = entities[i]!
      const attached = registry.parents.get(entity)
      if (attached !== undefined) stillParented++
      const parent = __parent[i]!
      if (attached === parent) continue
      const wanted = registry.get(parent) === undefined ? undefined : parent
      if (attached === wanted || registry.get(entity) === undefined) continue
      ;(moves ??= []).push({ entity, parent: wanted, depth: 0 })
    }
  }
  if (stillParented < registry.parents.size) {
    const toRoot: Array<number> = []
    for (const [entity] of registry.parents) {
      if (!lookup.related(entity, hierarchy).ok) toRoot.push(entity)
    }
    for (const entity of toRoot) registry.reparent(entity, undefined)
  }
  if (moves === undefined) return
  if (moves.length > 1) {
    for (const move of moves) {
      const ancestors = lookup.ancestors(move.entity, hierarchy)
      move.depth = ancestors.ok ? ancestors.value.length : 0
    }
    moves.sort((a, b) => a.depth - b.depth)
  }
  for (const move of moves) registry.reparent(move.entity, move.parent)
}

// Structural equality for plain data, as the world compares resource writes:
// primitives by `Object.is`, arrays and plain objects by their entries, other
// objects (class instances, maps, sets) by reference.
const sameValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index++) {
      if (!sameValue(left[index], right[index])) return false
    }
    return true
  }
  if (Array.isArray(right) || !isPlain(left) || !isPlain(right)) return false
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length) return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  for (const key of leftKeys) {
    if (!(key in rightRecord) || !sameValue(leftRecord[key], rightRecord[key])) return false
  }
  return true
}

const isPlain = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value) as object | null
  return prototype === null || prototype === Object.prototype
}

/** A 2D position, the value `interpolate` blends when no `blend` is given. */
export interface Planar {
  readonly x: number
  readonly y: number
}

/**
 * Blends the previous value into the current one at `alpha`, in [0, 1), for
 * values beyond a 2D position (3D positions, angles, scales). Without it,
 * `interpolate` blends `x` and `y` linearly.
 */
export type Blend<From, To, Blended> = (from: From, to: To, alpha: number) => Blended

type ClockService = Descriptor<"service", string, { readonly alpha: number }>

// The numeric fields the default blend would drop (anything beyond x and y).
type Dropped<Value> = { [K in Exclude<keyof Value, "x" | "y">]: Value[K] extends number ? K : never }[Exclude<keyof Value, "x" | "y">]

// Whether the default blend covers a value: `{ x, y }` and no other numbers.
type BlendsByDefault<Value> = Value extends Planar ? [Dropped<Value>] extends [never] ? true : false : false

declare const noBlend: unique symbol
/** Stands for "no `blend` given" until `blend`'s result is inferred. */
export interface NoBlend {
  readonly [noBlend]: true
}

/** What `place` receives: the result of `blend`, or the blended `{ x, y }`. */
export type Placed<Result> = [Result] extends [NoBlend] ? Planar : Result

/**
 * `blend` is optional when both values blend by default (`{ x, y }` and no
 * other numbers), and required otherwise, so nothing (a `z`, an angle) is
 * silently left unblended.
 */
export type BlendOption<From, To, Result> =
  [BlendsByDefault<From>, BlendsByDefault<To>] extends [true, true]
    ? { readonly blend?: Blend<From, To, Result> }
    : { readonly blend: Blend<From, To, Result> }

/**
 * The options of `interpolate`: `blend` is required when the components hold
 * numbers beyond `x` and `y` (see `BlendOption`).
 */
export type InterpolateOptions<
  S extends Schema.Any,
  Root,
  Previous extends Schema.ComponentDescriptor<S>,
  Current extends Schema.ComponentDescriptor<S>,
  Registry extends RegistryService,
  Clock extends ServiceDescriptor,
  When extends ReadonlyArray<Condition> = readonly [],
  Result = NoBlend
> =
  & InterpolateBase<S, Root, Previous, Current, Registry, Clock, When, Result>
  & BlendOption<Descriptor.Value<Previous>, Descriptor.Value<Current>, Result>

interface InterpolateBase<
  S extends Schema.Any,
  Root,
  Previous extends Schema.ComponentDescriptor<S>,
  Current extends Schema.ComponentDescriptor<S>,
  Registry extends RegistryService,
  Clock extends ServiceDescriptor,
  When extends ReadonlyArray<Condition>,
  Result
> {
  /** The system name. */
  readonly name: string
  /** The service providing the node registry (the same one `system` fills). */
  readonly registry: Descriptor.Value<Registry> extends NodeRegistry<any> ? Registry : "registry must be a NodeRegistry service"
  /** The value at the start of the latest fixed step. */
  readonly previous: Previous
  /** The value after the latest fixed step. */
  readonly current: Current
  /**
   * A service whose `alpha` is the fraction of a fixed step elapsed since the
   * latest one, in [0, 1): `FixedLoop`'s render `alpha`.
   */
  readonly clock: Descriptor.Value<Clock> extends { readonly alpha: number } ? Clock : "The clock service must provide alpha"
  /** Run conditions, like a system's `when`. */
  readonly when?: When
  /**
   * Places a node at the blended value. Called every run for every entity
   * that has both components and a node, so it should set, not accumulate.
   */
  readonly place: (node: NodeOf<Registry>, position: Placed<Result>, entity: Entity.EntityId<Root>) => void
}

/**
 * Builds the system that draws moving entities between fixed steps.
 *
 * A fixed-step simulation moves things in steps; drawing them at their
 * latest position makes motion stutter whenever the display rate differs
 * from the step rate. This system places every node at
 * `previous + (current - previous) * alpha`, where `alpha` comes from the
 * loop (`FixedLoop`'s render callback). The game copies `current` into
 * `previous` at the start of each step.
 *
 * Only `x` and `y` are blended by default, so components holding other
 * numbers (a `z`, an angle) are rejected unless `blend` says how to blend
 * them; `place` then receives what `blend` returns.
 *
 * @example
 * ```ts
 * import type { Sprite } from "pixi.js"
 *
 * interface Mesh { readonly position: { set(x: number, y: number, z: number): void } }
 * const PrevPosition = Descriptor.TransientComponent<{ x: number; y: number }>()("Game/PrevPosition")
 * const Position3 = Descriptor.TransientComponent<{ x: number; y: number; z: number }>()("Game/Position3")
 * const PrevPosition3 = Descriptor.TransientComponent<{ x: number; y: number; z: number }>()("Game/PrevPosition3")
 * const Root = Schema.defineRoot("Game")
 * const Game = Schema.bind(Schema.fragment({ components: { Position, PrevPosition, Position3, PrevPosition3 } }), Root)
 * const Sprites = Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()("Game/Sprites")
 * const Meshes = Descriptor.Service<NodeRegistry.NodeRegistry<Mesh>>()("Game/Meshes")
 * // The loop's render alpha, provided by the host each frame:
 * const RenderClock = Descriptor.Service<{ readonly alpha: number }>()("Game/RenderClock")
 * // ---cut---
 * const Interpolate = RenderSync.interpolate(Game, {
 *   name: "Game/Interpolate",
 *   registry: Sprites,
 *   previous: PrevPosition,
 *   current: Position,
 *   clock: RenderClock,
 *   place: (sprite, { x, y }) => sprite.position.set(x, y)
 * })
 * const render = Game.Schedule(Interpolate) // after the RenderSync.system that creates the nodes
 *
 * // 3D: blend every coordinate.
 * RenderSync.interpolate(Game, {
 *   name: "Game/Interpolate3D",
 *   registry: Meshes,
 *   previous: PrevPosition3,
 *   current: Position3,
 *   clock: RenderClock,
 *   blend: (from, to, alpha) => ({
 *     x: from.x + (to.x - from.x) * alpha,
 *     y: from.y + (to.y - from.y) * alpha,
 *     z: from.z + (to.z - from.z) * alpha
 *   }),
 *   place: (mesh, { x, y, z }) => mesh.position.set(x, y, z)
 * })
 * ```
 */
export const interpolate = <
  S extends Schema.Any,
  Root,
  const Previous extends Schema.ComponentDescriptor<S>,
  const Current extends Schema.ComponentDescriptor<S>,
  const Registry extends RegistryService,
  const Clock extends ServiceDescriptor,
  const When extends ReadonlyArray<Condition<Root>> = readonly [],
  Result = NoBlend
>(
  Game: Schema.Game<S, Root>,
  options: InterpolateOptions<S, Root, Previous, Current, Registry, Clock, When, Result>
): RenderSystem<S, Root, Registry | Clock | ConditionNeedsFromConditions<When>> => {
  type Node = NodeOf<Registry>
  const System = Game.System as unknown as (name: string, spec: object, run: (context: any) => void) => unknown
  const Query = Game.Query as unknown as (spec: object) => object
  const entities = Query({
    selection: {
      previous: Game.Query.read(options.previous),
      current: Game.Query.read(options.current)
    }
  })
  const blend = options.blend as Blend<unknown, unknown, Placed<Result>> | undefined
  const place = options.place
  const spec = {
    queries: { entities },
    services: {
      registry: Game.System.service(options.registry as Registry),
      clock: Game.System.service(options.clock as ClockService)
    },
    when: options.when ?? []
  }
  const readValue = (column: unknown, row: number): unknown => {
    if (Array.isArray(column) || ArrayBuffer.isView(column)) return (column as ArrayLike<unknown>)[row]
    const out: Record<string, unknown> = {}
    for (const [field, arr] of Object.entries(column as Record<string, ArrayLike<unknown>>)) {
      out[field] = arr[row]
    }
    return out
  }
  if (blend !== undefined) {
    return System(options.name, spec, ({ queries, services }) => {
      const registry = services.registry as NodeRegistry<Node>
      const alpha = (services.clock as { readonly alpha: number }).alpha
      for (const batch of queries.entities.each()) {
        const { count, entities, previous, current } = batch
        for (let i = 0; i < count; i++) {
          const id = entities[i]!
          const node = registry.get(id)
          if (node === undefined) continue
          place(node, blend(readValue(previous, i), readValue(current, i), alpha), id)
        }
      }
    }) as RenderSystem<S, Root, Registry | Clock | ConditionNeedsFromConditions<When>>
  }
  return System(options.name, spec, ({ queries, services }) => {
    const registry = services.registry as NodeRegistry<Node>
    const alpha = (services.clock as { readonly alpha: number }).alpha
    for (const batch of queries.entities.each()) {
      const { count, entities, previous, current } = batch
      if (!Array.isArray(previous) && !ArrayBuffer.isView(previous)) {
        const px = (previous as { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> }).x
        const py = (previous as { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> }).y
        const cx = (current as { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> }).x
        const cy = (current as { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> }).y
        for (let i = 0; i < count; i++) {
          const id = entities[i]!
          const node = registry.get(id)
          if (node === undefined) continue
          const fx = px[i]!
          const fy = py[i]!
          place(node, { x: fx + (cx[i]! - fx) * alpha, y: fy + (cy[i]! - fy) * alpha } as Placed<Result>, id)
        }
      } else {
        const prevCol = previous as ArrayLike<Planar>
        const curCol = current as ArrayLike<Planar>
        for (let i = 0; i < count; i++) {
          const id = entities[i]!
          const node = registry.get(id)
          if (node === undefined) continue
          const from = prevCol[i]!
          const to = curCol[i]!
          place(node, { x: from.x + (to.x - from.x) * alpha, y: from.y + (to.y - from.y) * alpha } as Placed<Result>, id)
        }
      }
    }
  }) as RenderSystem<S, Root, Registry | Clock | ConditionNeedsFromConditions<When>>
}
