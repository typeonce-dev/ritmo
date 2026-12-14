/**
 * Implementation of the bound `Game` surface returned by `Schema.bind(...)`.
 *
 * Every constructor here is a thin, schema-aware wrapper over the unbound
 * module functions; the precise public types live on `Schema.Game`.
 */
import * as Command from "./modules/Command.ts"
import type * as Debug from "../Debug.ts"
import type * as Snapshot from "../Snapshot.ts"
import type { Descriptor } from "../Descriptor.ts"
import * as Entity from "./modules/Entity.ts"
import { makeEntityId } from "./entity.ts"
import type * as EntityScope from "./modules/EntityScope.ts"
import * as Inspector from "./modules/Inspector.ts"
import type * as Machine from "./modules/Machine.ts"
import * as QueryModule from "./modules/Query.ts"
import * as Relation from "./modules/Relation.ts"
import * as Runtime from "./modules/Runtime.ts"
import * as Schedule from "./modules/Schedule.ts"
import type { Schema } from "../Schema.ts"
import * as System from "./modules/System.ts"
import { commandAttachSymbol, commandVerbSymbol, conditionAttachSymbol, gameInternalsSymbol, lifecycleAttachSymbol, transitionEventAttachSymbol } from "./featureSymbols.ts"
import type { CommandRuntimeAttachFn, CommandVerbTable } from "./commands.ts"
import type { ConditionAttachFn } from "./runtimeConditions.ts"
import type { MachineAttachFn, TransitionEventAttachFn } from "./runtimeMachines.ts"
import type { LifecycleAttachFn } from "./worldLifecycle.ts"
import type { PhaseAttachFn } from "./worldPhase.ts"
import type { ScopeAttachFn } from "./worldScopes.ts"
import { requirementIndex, withRequired } from "./requirements.ts"
import type { RequirementIndex } from "./requirements.ts"

/** Per-game registration state shared between `Game` and opt-in standalone feature modules. */
export interface GameInternals {
  readonly schema: Schema.Any
  readonly requirements: RequirementIndex
  readonly definedMachines: Array<Machine.StateMachine.Any>
  readonly definedMachineNames: Set<string>
  readonly definedScopes: Array<EntityScope.EntityScope.Any>
  readonly definedScopeNames: Set<string>
  scopeAttach: ScopeAttachFn | undefined
  lifecycleAttach: LifecycleAttachFn | undefined
  machineAttach: MachineAttachFn | undefined
  transitionEventAttach: TransitionEventAttachFn | undefined
  phaseAttach: PhaseAttachFn | undefined
  conditionAttach: ConditionAttachFn | undefined
  commandAttach: CommandRuntimeAttachFn | undefined
  readonly commandVerbs: CommandVerbTable
}

export const gameInternalsOf = (game: unknown): GameInternals => {
  const internals = (game as { readonly [gameInternalsSymbol]?: GameInternals } | null | undefined)?.[gameInternalsSymbol]
  if (internals === undefined) {
    throw new Error("Expected a bound Game created with Schema.bind(...)")
  }
  return internals
}

/** Why an exit phase (`onExit`, `onTransition`) cannot contain `applyDeferred()`. */
export const exitApplyDeferredMessage =
  "onExit and onTransition schedules cannot contain applyDeferred(): the exit phase rolls back as one when a system in it fails, so its commands are applied at the next applyDeferred() after the marker" as const

export const makeGame = <S extends Schema.Any, Root>(schema: S, _root: Root): Schema.Game<S, Root> => {
  const requirements = requirementIndex(schema)
  const definedMachines: Array<Machine.StateMachine.Any> = []
  const definedMachineNames = new Set<string>()
  const definedScopes: Array<EntityScope.EntityScope.Any> = []
  const definedScopeNames = new Set<string>()
  const internals: GameInternals = {
    schema,
    requirements,
    definedMachines,
    definedMachineNames,
    definedScopes,
    definedScopeNames,
    scopeAttach: undefined,
    lifecycleAttach: undefined,
    machineAttach: undefined,
    transitionEventAttach: undefined,
    phaseAttach: undefined,
    conditionAttach: undefined,
    commandAttach: undefined,
    commandVerbs: {}
  }

  const scanConditions = (list: ReadonlyArray<unknown> | undefined): void => {
    if (internals.conditionAttach !== undefined || list === undefined) return
    for (let i = 0; i < list.length; i++) {
      const fn = (list[i] as Record<symbol, ConditionAttachFn | undefined> | undefined)?.[conditionAttachSymbol]
      if (fn !== undefined) {
        internals.conditionAttach = fn
        return
      }
    }
  }

  const scanSpecFeatures = (spec: Record<string, unknown>): void => {
    if (internals.lifecycleAttach === undefined) {
      const removed = spec.removed as Record<string, Record<symbol, LifecycleAttachFn | undefined>> | undefined
      if (removed !== undefined) {
        for (const k in removed) {
          const fn = removed[k]?.[lifecycleAttachSymbol]
          if (fn !== undefined) {
            internals.lifecycleAttach = fn
            break
          }
        }
      }
      if (internals.lifecycleAttach === undefined) {
        const despawned = spec.despawned as Record<string, Record<symbol, LifecycleAttachFn | undefined>> | undefined
        if (despawned !== undefined) {
          for (const k in despawned) {
            const fn = despawned[k]?.[lifecycleAttachSymbol]
            if (fn !== undefined) {
              internals.lifecycleAttach = fn
              break
            }
          }
        }
      }
    }
    if (internals.transitionEventAttach === undefined) {
      const te = spec.transitionEvents as Record<string, Record<symbol, TransitionEventAttachFn | undefined>> | undefined
      if (te !== undefined) {
        for (const k in te) {
          const fn = te[k]?.[transitionEventAttachSymbol]
          if (fn !== undefined) {
            internals.transitionEventAttach = fn
            break
          }
        }
      }
    }
    scanConditions(spec.when as ReadonlyArray<unknown> | undefined)
    scanConditions(spec.pauseWhile as ReadonlyArray<unknown> | undefined)
    const cmds = spec.commands as (Command.CommandAccess.Any & Record<symbol, unknown>) | undefined
    if (cmds !== undefined) {
      if (internals.commandAttach === undefined) {
        const fn = cmds[commandAttachSymbol] as CommandRuntimeAttachFn | undefined
        if (fn !== undefined) internals.commandAttach = fn
      }
      const verbs = cmds[commandVerbSymbol] as CommandVerbTable | undefined
      if (verbs !== undefined) {
        if (verbs.spawn !== undefined) internals.commandVerbs.spawn = verbs.spawn
        if (verbs.despawn !== undefined) internals.commandVerbs.despawn = verbs.despawn
        if (verbs.insert !== undefined) internals.commandVerbs.insert = verbs.insert
        if (verbs.remove !== undefined) internals.commandVerbs.remove = verbs.remove
      }
      if (!requirements.empty) {
        for (let i = 0; i < cmds.permissions.length; i++) {
          const perm = cmds.permissions[i]!
          if (perm.permission === "spawns") {
            const expanded = withRequired(requirements, perm.values as ReadonlyArray<Descriptor<"component", string, any>>)
            if (expanded.length !== perm.values.length) {
              ;(perm as { values: ReadonlyArray<unknown> }).values = expanded
            }
          }
        }
      }
    }
  }

  const game = {
    schema,
    Inspector: (name: string, spec: object, read: (context: any) => unknown) => {
      scanSpecFeatures(spec as Record<string, unknown>)
      return Inspector.make(name, { schema, ...spec } as never, read)
    },
    Entity: {
      handle: Entity.handle,
      id: (handle: number) => makeEntityId(handle)
    },
    Query: Object.assign((spec: never) => QueryModule.Query(spec), {
      read: QueryModule.read,
      write: QueryModule.write,
      optional: QueryModule.optional,
      added: QueryModule.added,
      changed: QueryModule.changed,
      anyOf: QueryModule.anyOf,
      readRelation: Relation.read,
      optionalRelation: Relation.optional,
      readRelated: Relation.readRelated,
      optionalRelated: Relation.optionalRelated
    }),
    Command: {
      spawn: Command.spawn,
      extend: Command.extend,
      entryRaw: Command.entryRaw,
      relate: Command.relate
    },
    System: Object.assign(
      (name: string, spec: object, run: (context: any) => any) => {
        scanSpecFeatures(spec as Record<string, unknown>)
        return System.System(name, { schema, ...spec } as never, run)
      },
      {
        readResource: System.readResource,
        writeResource: System.writeResource,
        changedResource: System.changedResource,
        readEvent: System.readEvent,
        writeEvent: System.writeEvent,
        thisTick: System.thisTick,
        service: System.service,
        consumeService: System.consumeService,
        machine: System.machine,
        updateMachine: System.updateMachine,
        nextState: System.nextState,
        readTransition: System.readTransition,
        readRelationFailures: System.readRelationFailures,
        readDroppedRelations: System.readDroppedRelations
      }
    ),
    Schedule: Object.assign(
      (...entries: ReadonlyArray<Schedule.ScheduleEntry>) => Schedule.make(schema, entries),
      {
        when: (conditions: ReadonlyArray<Machine.Condition>, ...entries: ReadonlyArray<Schedule.ScheduleEntry>) => {
          scanConditions(conditions)
          return Schedule.when(schema, conditions, entries)
        },
        pauseWhile: (conditions: ReadonlyArray<Machine.Condition>, ...entries: ReadonlyArray<Schedule.ScheduleEntry>) => {
          scanConditions(conditions)
          return Schedule.pauseWhile(schema, conditions, entries)
        },
        applyDeferred: Schedule.applyDeferred,
        applyStateTransitions: Schedule.applyStateTransitions
      }
    ),
    Runtime: {
      make: (options: {
        readonly services: Runtime.RuntimeServices<Record<string, unknown>>
        readonly resources?: object
        readonly machines?: Runtime.RuntimeMachines<any>
        readonly debug?: Debug.Enabled
        readonly saves?: Snapshot.Migrations
      }) => Runtime.make({
        schema,
        ...options,
        machineDefinitions: definedMachines,
        scopeDefinitions: definedScopes,
        scopeAttach: internals.scopeAttach,
        lifecycleAttach: internals.lifecycleAttach,
        machineAttach: internals.machineAttach,
        transitionEventAttach: internals.transitionEventAttach,
        phaseAttach: internals.phaseAttach,
        conditionAttach: internals.conditionAttach,
        commandAttach: internals.commandAttach,
        commandVerbs: internals.commandVerbs
      } as never),
      service: Runtime.service,
      services: Runtime.services,
      machine: Runtime.machine,
      machines: Runtime.machines
    }
  }

  Object.defineProperty(game, gameInternalsSymbol, { value: internals, enumerable: false })
  return game as unknown as Schema.Game<S, Root>
}
