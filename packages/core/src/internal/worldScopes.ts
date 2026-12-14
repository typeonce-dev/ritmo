/**
 * Opt-in entity-scope storage and machine-triggered scope despawns.
 *
 * Self-attached onto `Game` and `WorldState.scopes` when `EntityScope.make` is
 * imported. Games that do not use entity scopes never bundle this module.
 */
import type * as Debug from "../Debug.ts"
import type * as EntityScope from "./modules/EntityScope.ts"
import type * as Machine from "./modules/Machine.ts"
import { scopeAttachSymbol } from "./featureSymbols.ts"
import type { WorldState } from "./world.ts"
import { destroyEntity, isLive } from "./world.ts"

export { scopeAttachSymbol }

export type ScopeAttachFn = (
  w: WorldState,
  definitions: ReadonlyArray<EntityScope.EntityScope.Any>
) => WorldScopes

export interface ScopeTriggerDebug {
  readonly despawnScopeWithTrace: (
    origin: string,
    scope: EntityScope.EntityScope.Any,
    applied: Array<Debug.AppliedCommand>
  ) => void
  readonly emitDeferredScopeCommands: (applied: Array<Debug.AppliedCommand>) => void
}

export interface WorldScopes {
  readonly scopeByEntity: Map<number, symbol>
  readonly scopeMembers: Map<symbol, Set<number>>
  readonly size: number
  clearEntity(id: number): void
  assign(id: number, scopeKey: symbol): void
  destroy(scopeKey: symbol): void
  clear(): void
  exportScopes(): Array<readonly [symbol, ReadonlyArray<number>]>
  despawnTriggered(
    machineKey: symbol,
    snapshot: Machine.TransitionSnapshot,
    debug: ScopeTriggerDebug | undefined,
    destroyScope: (scope: EntityScope.EntityScope.Any) => void
  ): void
}

export const attachWorldScopes: ScopeAttachFn = (w, definitions) => {
  const scopeByEntity = new Map<number, symbol>()
  const scopeMembers = new Map<symbol, Set<number>>()
  const triggers = new Map<symbol, Array<{ readonly trigger: EntityScope.Trigger; readonly scope: EntityScope.EntityScope.Any }>>()
  for (const scope of definitions) {
    for (const trigger of scope.despawnOn) {
      const list = triggers.get(trigger.machine.key)
      if (list === undefined) triggers.set(trigger.machine.key, [{ trigger, scope }])
      else list.push({ trigger, scope })
    }
  }

  const clearEntity = (id: number): void => {
    if (scopeByEntity.size === 0) return
    const scopeKey = scopeByEntity.get(id)
    if (scopeKey === undefined) return
    if (w.newestMark !== undefined) w.cp!.keepScope(id, scopeKey)
    scopeByEntity.delete(id)
    const members = scopeMembers.get(scopeKey)
    members?.delete(id)
    if (members?.size === 0) scopeMembers.delete(scopeKey)
  }

  return {
    scopeByEntity,
    scopeMembers,
    get size() { return scopeByEntity.size },
    clearEntity,
    assign(id, scopeKey) {
      if (!isLive(w, id)) return
      clearEntity(id)
      if (w.newestMark !== undefined) w.cp!.keepScope(id, scopeKey)
      let members = scopeMembers.get(scopeKey)
      if (members === undefined) scopeMembers.set(scopeKey, members = new Set())
      members.add(id)
      scopeByEntity.set(id, scopeKey)
    },
    destroy(scopeKey) {
      const members = scopeMembers.get(scopeKey)
      if (members === undefined) return
      for (const id of [...members]) destroyEntity(w, id)
    },
    clear() {
      if (scopeByEntity.size > 0) {
        scopeByEntity.clear()
        scopeMembers.clear()
      }
    },
    exportScopes: () =>
      scopeMembers.size === 0
        ? []
        : [...scopeMembers]
            .sort(([left], [right]) => (left.description ?? "") < (right.description ?? "") ? -1 : (left.description ?? "") > (right.description ?? "") ? 1 : 0)
            .map(([key, members]) => [key, [...members].sort((left, right) => left - right)] as const),
    despawnTriggered(machineKey, snapshot, debug, destroyScope) {
      const list = triggers.get(machineKey)
      if (list === undefined) return
      if (debug === undefined) {
        for (const { trigger, scope } of list) {
          if ((trigger.phase === "exit" ? trigger.state === snapshot.from : trigger.state === snapshot.to)) {
            destroyScope(scope)
          }
        }
        return
      }
      const applied: Array<Debug.AppliedCommand> = []
      for (const { trigger, scope } of list) {
        if (!(trigger.phase === "exit" ? trigger.state === snapshot.from : trigger.state === snapshot.to)) continue
        const origin = `${trigger.phase === "exit" ? "onExit" : "onEnter"}(${trigger.machine.name}=${String(trigger.state)})`
        debug.despawnScopeWithTrace(origin, scope, applied)
      }
      debug.emitDeferredScopeCommands(applied)
    }
  }
}
