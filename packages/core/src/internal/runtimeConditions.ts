/**
 * Opt-in schedule/system run-condition compiler and evaluator (`Condition.*`).
 *
 * Self-attached onto `Game` and `Runtime` when any `Condition.*` helper is
 * imported. Games without `when`/`pauseWhile` conditions never bundle this
 * module.
 */
import type * as Inspector from "./modules/Inspector.ts"
import type * as Machine from "./modules/Machine.ts"
import type { SystemDefinition } from "./modules/System.ts"
import type { SystemSlot } from "./runtimeSymbol.ts"
import type { RuntimeMachinesController } from "./runtimeMachines.ts"
import { beginRun, endRun } from "./world.ts"
import type { WorldState } from "./world.ts"

export type CompiledCondition =
  | { readonly kind: "alwaysTrue"; readonly raw: Machine.Condition }
  | { readonly kind: "alwaysFalse"; readonly raw: Machine.Condition }
  | { readonly kind: "inState"; readonly slot: number; readonly state: string; readonly raw: Machine.Condition }
  | { readonly kind: "stateChanged"; readonly key: symbol; readonly raw: Machine.Condition }
  | { readonly kind: "not"; readonly inner: CompiledCondition; readonly raw: Machine.Condition }
  | { readonly kind: "and"; readonly items: ReadonlyArray<CompiledCondition>; readonly raw: Machine.Condition }
  | { readonly kind: "or"; readonly items: ReadonlyArray<CompiledCondition>; readonly raw: Machine.Condition }
  | { readonly kind: "check"; readonly projection: Inspector.InspectorDefinition<any, boolean>; readonly raw: Machine.Condition }

export interface ConditionRuntimeHost {
  readonly world: WorldState
  readonly machines: RuntimeMachinesController | undefined
  readonly slotOf: (system: SystemDefinition<any, any, any>, holdsStreams: boolean) => SystemSlot<any, any>
}

export interface RuntimeConditions {
  compile(condition: Machine.Condition): CompiledCondition
  evaluateCompiled(condition: CompiledCondition): boolean
  evaluate(condition: Machine.Condition): boolean
}

export type ConditionAttachFn = (host: ConditionRuntimeHost) => RuntimeConditions

export const attachRuntimeConditions: ConditionAttachFn = (host) => {
  const compile = (condition: Machine.Condition): CompiledCondition => {
    switch (condition.kind) {
      case "inState": {
        const machines = host.machines
        if (machines === undefined) return { kind: "alwaysFalse", raw: condition }
        return { kind: "inState", slot: machines.ensureSlot(condition.machine), state: condition.state, raw: condition }
      }
      case "stateChanged":
        return { kind: "stateChanged", key: condition.machine.key, raw: condition }
      case "not": {
        const inner = compile(condition.condition)
        if (inner.kind === "alwaysTrue") return { kind: "alwaysFalse", raw: condition }
        if (inner.kind === "alwaysFalse") return { kind: "alwaysTrue", raw: condition }
        return { kind: "not", inner, raw: condition }
      }
      case "and": {
        if (condition.conditions.length === 0) return { kind: "alwaysTrue", raw: condition }
        const items: Array<CompiledCondition> = []
        for (const c of condition.conditions) {
          const compiled = compile(c)
          if (compiled.kind === "alwaysFalse") return { kind: "alwaysFalse", raw: condition }
          if (compiled.kind !== "alwaysTrue") items.push(compiled)
        }
        return items.length === 0 ? { kind: "alwaysTrue", raw: condition } : { kind: "and", items, raw: condition }
      }
      case "or": {
        if (condition.conditions.length === 0) return { kind: "alwaysFalse", raw: condition }
        const items: Array<CompiledCondition> = []
        for (const c of condition.conditions) {
          const compiled = compile(c)
          if (compiled.kind === "alwaysTrue") return { kind: "alwaysTrue", raw: condition }
          if (compiled.kind !== "alwaysFalse") items.push(compiled)
        }
        return items.length === 0 ? { kind: "alwaysFalse", raw: condition } : { kind: "or", items, raw: condition }
      }
      case "check":
        return { kind: "check", projection: condition.projection as Inspector.InspectorDefinition<any, boolean>, raw: condition }
    }
  }

  const evaluateCompiled = (condition: CompiledCondition): boolean => {
    switch (condition.kind) {
      case "alwaysTrue":
        return true
      case "alwaysFalse":
        return false
      case "inState": {
        const machines = host.machines
        if (machines === undefined) return false
        const v = machines.machineCurrent[condition.slot]
        return v !== undefined && (v as { readonly _tag: string })._tag === condition.state
      }
      case "stateChanged": {
        const machines = host.machines
        return machines !== undefined && machines.changedMachines.has(condition.key)
      }
      case "not":
        return !evaluateCompiled(condition.inner)
      case "and": {
        const items = condition.items
        for (let i = 0; i < items.length; i++) if (!evaluateCompiled(items[i]!)) return false
        return true
      }
      case "or": {
        const items = condition.items
        for (let i = 0; i < items.length; i++) if (evaluateCompiled(items[i]!)) return true
        return false
      }
      case "check": {
        const { context } = host.slotOf(condition.projection.system, false)
        beginRun(host.world)
        try {
          return condition.projection.read(context as never) === true
        } finally {
          endRun(host.world)
        }
      }
    }
  }

  return {
    compile,
    evaluateCompiled,
    evaluate: (condition) => evaluateCompiled(compile(condition))
  }
}
