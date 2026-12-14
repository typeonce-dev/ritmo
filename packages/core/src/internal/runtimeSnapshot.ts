import { advanceTick as world_advanceTick, ordinalOf as world_ordinalOf, setNextEntity as world_setNextEntity } from "./world.ts"
/**
 * Standalone `Snapshot.save` and `Snapshot.restore` runtime implementation,
 * imported only by `Snapshot.ts`. A game that never calls `Snapshot.save` or
 * `Snapshot.restore` never bundles this module or `worldSnapshot.ts`.
 */
import * as DescriptorModule from "../Descriptor.ts"
import type { Descriptor } from "../Descriptor.ts"
import * as Result from "../Result.ts"
import * as Snapshot from "../Snapshot.ts"
import * as Cells from "./cells.ts"
import type * as Entity from "./modules/Entity.ts"
import * as EntityScopeModule from "./modules/EntityScope.ts"
import type * as Machine from "./modules/Machine.ts"
import type * as Relation from "./modules/Relation.ts"
import { internalsOf, type RuntimeInternals } from "./runtimeSymbol.ts"
import { requirementIndex, type RequirementIndex } from "./requirements.ts"
import { construction, constructionOf } from "./schema.ts"
import type { Construction } from "./schema.ts"
import { stateCodec } from "./states.ts"
import { exportEntities, exportRelations, exportScopes, replaceAll, spawnEntityFlat } from "./worldSnapshot.ts"

interface ComponentRestoreInfo {
  readonly descriptor: Descriptor<"component", string, any>
  readonly ordinal: number
  readonly validateFn: Construction["codec"]["~standard"]["validate"] | undefined
  readonly encode: Construction["encode"]
}

interface SnapshotCache {
  readonly componentsByName: Map<string, ComponentRestoreInfo>
  readonly anyComponentEncoder: boolean
  readonly resourcesByName: Map<string, { readonly descriptor: Descriptor<"resource", string, any>; readonly slot: number }>
  readonly relationsByName: Map<string, Relation.Relation.Any>
  readonly machinesByName: Map<string, Machine.StateMachine.Any>
  readonly machineSchemas: Map<symbol, Construction>
  readonly requirements: RequirementIndex
}

const snapshotCaches = /*#__PURE__*/ new WeakMap<RuntimeInternals, SnapshotCache>()

const cacheOf = (internals: RuntimeInternals): SnapshotCache => {
  let cached = snapshotCaches.get(internals)
  if (cached !== undefined) return cached
  const { schema, world, resourceDescriptors, machineDefinitions, machineEntries } = internals
  const componentsByName = new Map<string, ComponentRestoreInfo>()
  let anyComponentEncoder = false
  for (const descriptor of Object.values(schema.components) as ReadonlyArray<Descriptor<"component", string, any>>) {
    const ctor = constructionOf(descriptor)
    if (ctor?.encode !== undefined) anyComponentEncoder = true
    componentsByName.set(descriptor.name, {
      descriptor,
      ordinal: world_ordinalOf(world, descriptor),
      validateFn: ctor?.codec["~standard"].validate,
      encode: ctor?.encode
    })
  }
  const resourcesByName = new Map(
    resourceDescriptors.map((descriptor, slot) => [descriptor.name, { descriptor, slot }] as const)
  )
  const relationsByName = new Map(
    (Object.values(schema.relations) as ReadonlyArray<Relation.Relation.Any>)
      .map((relation) => [relation.name, relation] as const)
  )
  const machinesByName = new Map<string, Machine.StateMachine.Any>()
  for (const machine of machineDefinitions) machinesByName.set(machine.name, machine)
  for (const provision of machineEntries) machinesByName.set(provision.machine.name, provision.machine)
  cached = {
    componentsByName,
    anyComponentEncoder,
    resourcesByName,
    relationsByName,
    machinesByName,
    machineSchemas: new Map<symbol, Construction>(),
    requirements: requirementIndex(schema)
  }
  snapshotCaches.set(internals, cached)
  return cached
}

const machineSchemaOf = (cache: SnapshotCache, machine: Machine.StateMachine.Any): Construction => {
  let schema = cache.machineSchemas.get(machine.key)
  if (schema === undefined) {
    schema = construction(stateCodec(machine.states))
    cache.machineSchemas.set(machine.key, schema)
  }
  return schema
}

const encoded = (schema: Construction | undefined, value: unknown): Result.Result<unknown, DescriptorModule.SchemaIssues> =>
  schema?.encode === undefined ? Result.success(value) : schema.encode(value)

const stateOf = (value: unknown): string | undefined => (value as { readonly _tag: string } | undefined)?._tag

const asyncRestoreIssues: DescriptorModule.SchemaIssues = {
  _tag: "SchemaIssues",
  issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
}

const validate = (value: unknown, descriptor: Descriptor.Any): Result.Result<unknown, DescriptorModule.SchemaIssues> | undefined =>
  constructionOf(descriptor)?.decode(value)

const invalidNextState = (name: string, path: ReadonlyArray<string>, message: string) =>
  Result.failure<Snapshot.RestoreError>({ _tag: "InvalidNextState", name, error: { _tag: "SchemaIssues", issues: [{ message, path }] } })

/**
 * Brings a parsed save to `migrations.latest`: runs every step after its
 * game version, checking the structure after each.
 */
const migrateSave = (
  save: Snapshot.WorldSnapshot,
  saves: Snapshot.Migrations | undefined
): Result.Result<Snapshot.WorldSnapshot, Snapshot.RestoreError> => {
  const latest = saves?.latest ?? 0
  if (save.gameVersion > latest) return Result.failure({ _tag: "NewerGameVersion", gameVersion: save.gameVersion, latest })
  if (saves !== undefined && save.schema !== undefined && save.gameVersion === latest && save.schema !== saves.schema) {
    return Result.failure({ _tag: "SaveSchemaMismatch", gameVersion: save.gameVersion, expected: saves.schema, actual: save.schema })
  }
  let current = save
  for (const step of saves?.steps ?? []) {
    if (step.to <= current.gameVersion) continue
    const next = Snapshot.parse({ ...step.migrate(current), gameVersion: step.to })
    if (!next.ok) return next
    current = next.value
  }
  return Result.success(current)
}

export const saveRuntime = (runtime: unknown): Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError> => {
  const internals = internalsOf(runtime)
  internals.assertBetweenTicks(
    "Snapshot.save",
    "Snapshot.save was called while a schedule is running: it would capture writes a failing system rolls back; take it between ticks"
  )
  return saveInternals(internals)
}

export const saveInternals = (internals: RuntimeInternals): Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError> => {
  const pendingCommands = internals.getPendingCommands()
  if (pendingCommands !== undefined && pendingCommands.length > 0) return Result.failure({ _tag: "QueuedCommands", count: pendingCommands.length })
  const cache = cacheOf(internals)
  const snapshotHost = internals.world
  const savedEntities = exportEntities(snapshotHost, DescriptorModule.isTransient)
  if (cache.anyComponentEncoder) {
    for (let i = 0; i < savedEntities.length; i++) {
      const entity = savedEntities[i]!
      const comps = entity.components
      for (const name in comps) {
        const encode = cache.componentsByName.get(name)!.encode
        if (encode === undefined) continue
        const saved = encode(comps[name])
        if (!saved.ok) return Result.failure({ _tag: "UnencodableComponent", entityId: entity.id, name, error: saved.error })
        comps[name] = saved.value
      }
    }
  }
  const savedResources: Record<string, unknown> = {}
  const { resourceDescriptors, resourceStore } = internals
  for (let slot = 0; slot < resourceDescriptors.length; slot++) {
    if (resourceStore.present[slot] === 0) continue
    const descriptor = resourceDescriptors[slot]!
    if (DescriptorModule.isTransient(descriptor)) continue
    const saved = encoded(constructionOf(descriptor), Cells.readSlotValue(resourceStore, slot))
    if (!saved.ok) return Result.failure({ _tag: "UnencodableResource", name: descriptor.name, error: saved.error })
    savedResources[descriptor.name] = saved.value
  }
  const savedMachines: Record<string, unknown> = {}
  const machines = internals.machines
  if (machines !== undefined) {
    for (const [name, machine] of cache.machinesByName) {
      const value = machines.get(machine.key)
      if (value === undefined) continue
      const saved = encoded(machineSchemaOf(cache, machine), value)
      if (!saved.ok) return Result.failure({ _tag: "UnencodableMachineState", name, error: saved.error })
      savedMachines[name] = saved.value
    }
  }
  const savedNextStates: Record<string, Snapshot.NextStateSnapshot> = {}
  if (machines !== undefined && machines.pendingMachines.size > 0) {
    for (const [name, machine] of cache.machinesByName) {
      const pending = machines.pendingMachines.get(machine.key)
      if (pending === undefined) continue
      const saved = encoded(machineSchemaOf(cache, machine), pending.value)
      if (!saved.ok) return Result.failure({ _tag: "UnencodableNextState", name, error: saved.error })
      savedNextStates[name] = pending.from === undefined
        ? { state: saved.value, ifChanged: pending.skipIfSame }
        : { state: saved.value, ifChanged: pending.skipIfSame, from: pending.from }
    }
  }
  const savedScopes: Record<string, ReadonlyArray<number>> = {}
  for (const [key, members] of exportScopes(snapshotHost)) {
    const name = EntityScopeModule.nameOf(key)
    if (name !== undefined) savedScopes[name] = members
  }
  const saves = internals.saves
  if (saves === undefined) {
    return Result.success({
      version: Snapshot.version,
      gameVersion: 0,
      nextEntity: internals.world.nextEntity,
      entities: savedEntities,
      relations: exportRelations(snapshotHost),
      resources: savedResources,
      machines: savedMachines,
      nextStates: savedNextStates,
      scopes: savedScopes
    })
  }
  return Result.success({
    version: Snapshot.version,
    gameVersion: saves.latest,
    schema: saves.schema,
    nextEntity: internals.world.nextEntity,
    entities: savedEntities,
    relations: exportRelations(snapshotHost),
    resources: savedResources,
    machines: savedMachines,
    nextStates: savedNextStates,
    scopes: savedScopes
  })
}

const restoreNextState = (
  internals: RuntimeInternals,
  cache: SnapshotCache,
  machine: Machine.StateMachine.Any,
  next: Snapshot.NextStateSnapshot,
  restoredMachines: ReadonlyMap<symbol, unknown>
): Result.Result<{ value: unknown; skipIfSame: boolean; from?: string }, Snapshot.RestoreError> => {
  const name = machine.name
  const decoded = machineSchemaOf(cache, machine).decode(next.state)
  if (!decoded.ok) return Result.failure({ _tag: "InvalidNextState", name, error: decoded.error })
  const within = machine.within
  if (within !== undefined && !restoredMachines.has(machine.key)) {
    return Result.failure({ _tag: "InactiveSubState", name, parent: within.machine.name, requires: within.state })
  }
  const from = next.from
  if (from !== undefined && !Object.hasOwn(machine.states, from)) return invalidNextState(name, ["from"], `${from} is not a state of ${name}`)
  const graph = machine.transitions
  if (graph !== undefined) {
    const to = stateOf(decoded.value)!
    if (from === undefined) return invalidNextState(name, ["from"], `${name} declares transitions, so a queued state moves from a state: from is missing`)
    if (!graph[from]!.includes(to)) return invalidNextState(name, ["state", "_tag"], `${name} has no transition from ${from} to ${to}`)
  }
  const value = internals.machines!.sharedValue(machine, decoded.value)
  internals.getDebug()?.freeze(value)
  return Result.success(from === undefined ? { value, skipIfSame: next.ifChanged } : { value, skipIfSame: next.ifChanged, from })
}

export const restoreRuntime = (runtime: unknown, data: unknown): Result.Result<void, Snapshot.RestoreError> => {
  const internals = internalsOf(runtime)
  internals.assertBetweenTicks(
    "Snapshot.restore",
    "Snapshot.restore was called while a schedule is running: the running systems' queued commands would land on the restored world; restore between ticks"
  )
  const result = restoreInternals(internals, data)
  internals.getDebug()?.onRestore(result.ok)
  return result
}

const restoreInternals = (internals: RuntimeInternals, data: unknown): Result.Result<void, Snapshot.RestoreError> => {
  const parsed = Snapshot.parse(data)
  if (!parsed.ok) return parsed
  const migrated = migrateSave(parsed.value, internals.saves)
  if (!migrated.ok) return migrated
  const saved = migrated.value
  const cache = cacheOf(internals)

  const savedEntities = saved.entities
  const entityCount = savedEntities.length
  const entityIds = new Float64Array(entityCount)
  const entityEnds = new Int32Array(entityCount)
  const flatOrds: Array<number> = []
  const flatVals: Array<unknown> = []
  let ids: Set<number> | undefined
  const ensureIds = (): Set<number> => {
    if (ids === undefined) {
      ids = new Set<number>()
      for (let j = 0; j < entityCount; j++) ids.add(entityIds[j]!)
    }
    return ids
  }
  let prevId = -Infinity
  let nextEntity = saved.nextEntity
  const hasRequirements = !cache.requirements.empty
  const reqCheckEntries: Array<Entity.StagedComponent> | undefined = hasRequirements ? [] : undefined
  for (let i = 0; i < entityCount; i++) {
    const entity = savedEntities[i]!
    const id = entity.id
    if (id > prevId) {
      prevId = id
      if (ids !== undefined) {
        if (ids.has(id)) return Result.failure({ _tag: "DuplicateEntity", entityId: id })
        ids.add(id)
      }
    } else {
      if (ids === undefined) {
        ids = new Set<number>()
        for (let j = 0; j < i; j++) ids.add(entityIds[j]!)
      }
      if (ids.has(id)) return Result.failure({ _tag: "DuplicateEntity", entityId: id })
      ids.add(id)
    }
    entityIds[i] = id
    if (id >= nextEntity) nextEntity = id + 1
    if (reqCheckEntries !== undefined) reqCheckEntries.length = 0
    const rawComps = entity.components
    for (const name in rawComps) {
      if (!Object.prototype.hasOwnProperty.call(rawComps, name)) continue
      const info = cache.componentsByName.get(name)
      const validateFn = info?.validateFn
      if (info === undefined || validateFn === undefined) return Result.failure({ _tag: "UnknownComponent", entityId: id, name })
      const outcome = validateFn(rawComps[name])
      if (outcome instanceof Promise) {
        outcome.catch(() => {})
        return Result.failure({ _tag: "InvalidComponent", entityId: id, name, error: asyncRestoreIssues })
      }
      if (outcome.issues !== undefined) {
        return Result.failure({ _tag: "InvalidComponent", entityId: id, name, error: { _tag: "SchemaIssues", issues: outcome.issues } })
      }
      flatOrds.push(info.ordinal)
      flatVals.push(outcome.value)
      if (reqCheckEntries !== undefined) reqCheckEntries.push([info.descriptor, outcome.value])
    }
    if (reqCheckEntries !== undefined) {
      let missing: readonly [string, string] | undefined
      for (const [descriptor] of reqCheckEntries) {
        for (const required of cache.requirements.requires.get(descriptor.name) ?? []) {
          if (!DescriptorModule.isTransient(required) && !reqCheckEntries.some(([staged]) => staged.name === required.name)) {
            missing = [descriptor.name, required.name]
            break
          }
        }
        if (missing !== undefined) break
      }
      if (missing !== undefined) {
        return Result.failure({ _tag: "MissingRequiredComponent", entityId: id, name: missing[1], requiredBy: missing[0] })
      }
    }
    entityEnds[i] = flatOrds.length
  }
  const validatedResources: Array<readonly [number, unknown]> = []
  for (const [name, raw] of Object.entries(saved.resources)) {
    const entry = cache.resourcesByName.get(name)
    const value = entry === undefined ? undefined : validate(raw, entry.descriptor)
    if (entry === undefined || value === undefined) return Result.failure({ _tag: "UnknownResource", name })
    if (!value.ok) return Result.failure({ _tag: "InvalidResource", name, error: value.error })
    validatedResources.push([entry.slot, value.value])
  }
  const edges: Array<readonly [Relation.Relation.Any, number, number]> = []
  for (const [name, groups] of Object.entries(saved.relations)) {
    const relation = cache.relationsByName.get(name)
    if (!relation) return Result.failure({ _tag: "UnknownRelation", name })
    if (groups.length === 0) continue
    const idSet = ensureIds()
    const parents = new Map<number, number>()
    for (const [target, sources] of groups) {
      for (const source of sources) {
        const valid = idSet.has(source) && idSet.has(target) && (relation.allowSelf || source !== target) && !parents.has(source)
        if (!valid) return Result.failure({ _tag: "InvalidRelation", name, sourceId: source, targetId: target })
        parents.set(source, target)
        edges.push([relation, source, target])
      }
    }
    if (relation.relationKind === "hierarchy") {
      for (const [source] of parents) {
        const seen = new Set<number>([source])
        for (let current = parents.get(source); current !== undefined; current = parents.get(current)) {
          if (seen.has(current)) {
            return Result.failure({ _tag: "InvalidRelation", name, sourceId: source, targetId: parents.get(source)! })
          }
          seen.add(current)
        }
      }
    }
  }
  const machines = internals.machines
  const restoredMachines = new Map(machines?.initialMachines)
  for (const [name, raw] of Object.entries(saved.machines)) {
    const machine = cache.machinesByName.get(name)
    if (!machine) return Result.failure({ _tag: "UnknownMachine", name })
    const value = machineSchemaOf(cache, machine).decode(raw)
    if (!value.ok) return Result.failure({ _tag: "InvalidMachineState", name, error: value.error })
    restoredMachines.set(machine.key, machines!.sharedValue(machine, value.value))
  }
  for (const machine of internals.machineDefinitions) {
    const within = machine.within
    if (within === undefined) continue
    const active = stateOf(restoredMachines.get(within.machine.key)) === within.state
    if (Object.hasOwn(saved.machines, machine.name)) {
      if (!active) {
        return Result.failure({ _tag: "InactiveSubState", name: machine.name, parent: within.machine.name, requires: within.state })
      }
    } else if (active && machines !== undefined && machines.subStateEntry.has(machine.key)) {
      restoredMachines.set(machine.key, machines.subStateEntry.get(machine.key))
    } else {
      restoredMachines.delete(machine.key)
    }
  }
  const restoredNextStates: Array<readonly [symbol, { value: unknown; skipIfSame: boolean; from?: string }]> = []
  for (const [name, next] of Object.entries(saved.nextStates)) {
    const machine = cache.machinesByName.get(name)
    if (!machine) return Result.failure({ _tag: "UnknownMachine", name })
    const queued = restoreNextState(internals, cache, machine, next, restoredMachines)
    if (!queued.ok) return queued
    restoredNextStates.push([machine.key, queued.value])
  }

  const scoped = new Set<number>()
  const memberships: Array<readonly [number, symbol]> = []
  for (const [name, members] of Object.entries(saved.scopes)) {
    if (!internals.scopeDefinitions.some((scope) => scope.name === name)) return Result.failure({ _tag: "UnknownScope", name })
    if (members.length === 0) continue
    const idSet = ensureIds()
    for (const id of members) {
      if (!idSet.has(id) || scoped.has(id)) return Result.failure({ _tag: "InvalidScope", name, entityId: id })
      scoped.add(id)
      memberships.push([id, EntityScopeModule.keyOf(name)])
    }
  }

  const rebuiltLocals = internals.localSlots.map(({ make }) => make())

  const hostReaders = internals.getHostReaders()
  if (hostReaders !== undefined && hostReaders.active()) hostReaders.pull()
  internals.getCp()?.releaseAll("restored")
  internals.getPendingCommands()?.clear()
  internals.getDebug()?.clearPendingOrigins()
  if (machines !== undefined) {
    if (machines.pendingMachines.size > 0) machines.pendingMachines.clear()
    for (const [key, value] of restoredNextStates) machines.pendingMachines.set(key, value)
    if (machines.previousMachines.size > 0) machines.previousMachines.clear()
  }
  const loadedAt = world_advanceTick(internals.world)
  internals.runtimeEvents?.clear(loadedAt)
  machines?.transitionEvents?.clear(loadedAt)
  internals.runtimeRelations?.clear(loadedAt)
  for (const reader of internals.allReaders) reader.reverts = undefined
  const snapshotHost = internals.world
  replaceAll(snapshotHost)
  world_setNextEntity(internals.world, nextEntity)
  let start = 0
  for (let i = 0; i < entityCount; i++) {
    const end = entityEnds[i]!
    spawnEntityFlat(snapshotHost, entityIds[i]!, flatOrds, flatVals, start, end)
    start = end
  }
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]!
    internals.world.relations!.tryRelate(edge[1], edge[0], edge[2])
  }
  for (let i = 0; i < memberships.length; i++) {
    const membership = memberships[i]!
    internals.world.scopes!.assign(membership[0], membership[1])
  }
  const { resourceDescriptors, resourceStore, initialResourceValues, initialResourceNumbers, initialResourcePresent, resourceChangedAt } = internals
  for (let slot = 0; slot < resourceDescriptors.length; slot++) {
    resourceStore.values[slot] = initialResourceValues[slot]
  }
  resourceStore.numbers.set(initialResourceNumbers)
  resourceStore.present.set(initialResourcePresent)
  resourceStore.numericTx.fill(0)
  for (let i = 0; i < validatedResources.length; i++) {
    const entry = validatedResources[i]!
    Cells.writeSlotDirect(resourceStore, entry[0], entry[1])
  }
  resourceChangedAt.fill(loadedAt)
  if (machines !== undefined) {
    machines.machineCurrent.fill(undefined)
    for (const [key, value] of restoredMachines) machines.set(key, value)
  }
  internals.resetVerifiedSchedules()
  internals.localSlots.forEach(({ slot }, index) => { (slot.context as { local: unknown }).local = rebuiltLocals[index] })
  if (hostReaders !== undefined && hostReaders.active()) hostReaders.restored()
  return internals.succeeded
}
