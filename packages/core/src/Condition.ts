/**
 * Run conditions computed by code: `check(...)`.
 *
 * `Game.Condition.inState` and friends gate systems on state machines. A check gates
 * them on anything the world holds, with ordinary code instead of a growing
 * set of combinators:
 *
 * ```ts
 * const playing = Game.Condition.check("playing", {
 *   resources: { stop: Game.System.readResource(HitStop) },
 *   machines: { flow: Game.System.machine(Flow) }
 * }, ({ resources, machines }) => machines.flow.is("Playing") && resources.stop.get().remaining <= 0)
 *
 * Game.Schedule.when([playing], Move, Attack)
 * ```
 *
 * A check declares its reads like a system, and they become requirements of
 * whatever it gates, so a runtime without them is a compile error. Its access
 * is stricter than an inspector's: only resources, machines, and read-only
 * queries without change filters. Every read that consumes or advances a
 * per-reader cursor (events, transition events, `added`/`changed` filters,
 * removed/despawned records, relation failures) is rejected, and so are
 * services. A check gating many systems is evaluated once per system, and
 * with these reads it gives the same answer each time until something it
 * reads is written.
 *
 * Checks are evaluated just before each gated system runs, against committed
 * values: unlike machine conditions, whose values change only at
 * `applyStateTransitions` markers, a write by an earlier system in the same
 * run is visible. A predicate that throws is a defect: the exception
 * propagates like one thrown by a system.
 *
 * @module Condition
 * @docGroup runtime
 */
import * as ConditionModule from "./internal/modules/Condition.ts"
import * as MachineModule from "./internal/modules/Machine.ts"
import type * as System from "./internal/modules/System.ts"
import type { BoundCheckAccess, Schema } from "./Schema.ts"
import { conditionAttachSymbol } from "./internal/featureSymbols.ts"
import { gameInternalsOf } from "./internal/game.ts"
import { attachRuntimeConditions } from "./internal/runtimeConditions.ts"

export type * from "./internal/modules/Condition.ts"

const tag = <C extends object>(condition: C): C => {
  Object.defineProperty(condition, conditionAttachSymbol, { value: attachRuntimeConditions, enumerable: false })
  return condition
}

/**
 * Passes while `machine`'s committed state is `state`, whatever its fields.
 * For a sub-state it fails while the parent is in another state.
 */
export const inState = <M extends MachineModule.StateMachine.Any>(
  machine: M,
  state: MachineModule.StateMachine.State<M>
): MachineModule.InStateCondition<M> => tag(MachineModule.inState(machine, state))

/** Passes in the schedule run where `applyStateTransitions(...)` changed `machine`. */
export const stateChanged = <M extends MachineModule.StateMachine.Any>(
  machine: M
): MachineModule.StateChangedCondition<M> => tag(MachineModule.stateChanged(machine))

/** Negates one run condition. */
export const not = <C extends MachineModule.Condition<any>>(
  condition: C
): MachineModule.NotCondition<C, MachineModule.ConditionNeeds<C>> => tag(MachineModule.not(condition))

/** Passes when every listed run condition passes. */
export const and = <const C extends ReadonlyArray<MachineModule.Condition<any>>>(
  ...conditions: C
): MachineModule.AndCondition<C, MachineModule.ConditionNeeds<C[number]>> => tag(MachineModule.and(...conditions))

/** Passes when at least one listed run condition passes. */
export const or = <const C extends ReadonlyArray<MachineModule.Condition<any>>>(
  ...conditions: C
): MachineModule.OrCondition<C, MachineModule.ConditionNeeds<C[number]>> => tag(MachineModule.or(...conditions))

/**
 * A condition computed by a read-only predicate over declared resources,
 * machines, and plain queries. The reads become requirements of whatever the
 * check gates.
 */
export const check = <
  S extends Schema.Any,
  Root,
  const Name extends string,
  const Access extends BoundCheckAccess<S, Root>
>(
  game: Schema.Game<S, Root>,
  name: Name,
  spec: ConditionModule.ExactCheckAccess<Access>,
  predicate: (context: ConditionModule.CheckContext<System.SystemSpec<S, Access, Root>>) => boolean
): MachineModule.CheckCondition<Root, System.SystemAccessNeeds<Access>> => {
  const internals = gameInternalsOf(game)
  internals.conditionAttach = attachRuntimeConditions
  return tag(ConditionModule.check(internals.schema as S, name, spec as never, predicate))
}
