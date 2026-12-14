/**
 * Finite-state machine definitions and transition metadata.
 *
 * State machines model queued discrete phase changes whose commit boundaries
 * matter to schedule execution.
 *
 * Use this module when gameplay depends not only on the current mode, but also
 * on exactly when a mode change becomes committed and which schedules should
 * run around that boundary. Menus, rounds, encounter phases, pause flows, and
 * restart/reset pipelines are the canonical cases.
 *
 * A machine holds one value for the whole game. A state that each entity has
 * on its own (an enemy's attack windup, a door's open/closed) is not a
 * machine: use a `Descriptor.EntityState(...)` component instead. Both are
 * written one way: an optional `transitions` graph of allowed moves, checked
 * at compile time, and a compare-and-set `transition({ from, to, data })`;
 * a machine's move is queued and commits at `applyStateTransitions(...)`.
 * A machine that declares the graph moves only with `transition`.
 *
 * @example
 * ```ts
 * // Model a gameplay phase whose transition timing matters.
 * const GameFlow = Machine.make(Game, "Game/GameFlow", { Menu: {}, Playing: z.object({ level: z.int() }) })
 *
 * // Gate one system so it only runs in the committed playing phase.
 * const isPlaying = Condition.inState(GameFlow, "Playing")
 * ```
 *
 * Define machines with `Machine.make(Game, ...)`, bundle transition schedules
 * with `Machine.transitions(...)`, and gate systems with `Condition`.
 *
 * @module Machine
 * @docGroup core
 *
 * @groupDescription Namespaces
 * Grouped machine helper types for conditions, transitions, and machine-aware requirements.
 *
 * @groupDescription Interfaces
 * Public state-machine contracts and transition bundle shapes.
 *
 * @groupDescription Type Aliases
 * Shared machine state, transition, and requirement helper types.
 */
import type { CheckedStates, CheckedTransitions, Named, StateDefinitions, StateTransitions } from "./Descriptor.ts"
import type * as MachineModule from "./internal/modules/Machine.ts"
import type * as QueryModule from "./internal/modules/Query.ts"
import * as Schedule from "./internal/modules/Schedule.ts"
import * as Requirement from "./Requirement.ts"
import type {
  BoundTransitionBundleInput,
  BoundTransitionBundleResult,
  BoundTransitionEntry,
  BoundTransitionScheduleResult,
  NoApplyDeferredInExit,
  NoApplyStateTransitionsInTransition,
  Schema
} from "./Schema.ts"
import { exitApplyDeferredMessage, gameInternalsOf } from "./internal/game.ts"
import { phaseAttachSymbol, transitionEventAttachSymbol } from "./internal/featureSymbols.ts"
import { attachRuntimeMachines } from "./internal/runtimeMachines.ts"
import * as Streams from "./internal/streams.ts"
import { attachWorldPhase } from "./internal/worldPhase.ts"

export type * from "./internal/modules/Machine.ts"

/**
 * Declares one game-wide finite-state machine bound to `game` (menu, playing,
 * paused, game over). Pass `options.within` to declare a sub-state that exists
 * only while its parent machine is in one state, and `options.transitions` to
 * enforce a compile-time transition graph.
 */
export function make<
  S extends Schema.Any,
  Root,
  const Name extends string,
  const States extends StateDefinitions,
  const Transitions extends StateTransitions<States> = StateTransitions<States>
>(
  game: Schema.Game<S, Root>,
  name: Name,
  states: States & CheckedStates<States, "a state machine needs at least one state">,
  options?: { readonly transitions: CheckedTransitions<States, Transitions> }
): Named<Name, Schema.BoundStateMachine<Root, Name, States, unknown, Transitions>>
export function make<
  S extends Schema.Any,
  Root,
  const Name extends string,
  const States extends StateDefinitions,
  Parent extends MachineModule.StateMachine.Any,
  const Transitions extends StateTransitions<States> = StateTransitions<States>
>(
  game: Schema.Game<S, Root>,
  name: Name,
  states: States & CheckedStates<States, "a state machine needs at least one state">,
  options: {
    readonly within: readonly [Parent & MachineModule.SameGame<Parent, Root>, MachineModule.StateMachine.State<Parent>]
    readonly transitions?: CheckedTransitions<States, Transitions>
  }
): Named<Name, Schema.BoundStateMachine<Root, Name, States, Parent, Transitions>>
export function make(
  game: Schema.Game<any, any>,
  name: string,
  states: StateDefinitions,
  options?: {
    readonly within?: readonly [MachineModule.StateMachine.Any, string]
    readonly transitions?: StateTransitions<StateDefinitions>
  }
) {
  const internals = gameInternalsOf(game)
  if (internals.definedMachineNames.has(name)) {
    throw new Error(`Duplicate state machine name: ${name}`)
  }
  const machine: MachineModule.StateMachine.Any = {
    kind: "stateMachine",
    name,
    key: Symbol.for(`ritmo/stateMachine/${name}`),
    states,
    ...(options?.within === undefined ? {} : { within: { machine: options.within[0], state: options.within[1] } }),
    ...(options?.transitions === undefined ? {} : { transitions: options.transitions })
  }
  internals.definedMachines.push(machine)
  internals.definedMachineNames.add(name)
  internals.machineAttach = attachRuntimeMachines
  return machine as never
}

/**
 * Declares a per-reader stream of a machine's committed transitions
 * (`transitionEvents`), read in any schedule like events. Use
 * `Game.System.readTransition` inside the machine's own transition schedules.
 */
export const readTransitionEvent = <M extends MachineModule.StateMachine.Any>(
  machine: M
): MachineModule.TransitionEventRead<M> => {
  const attach = (capacity: number) => Streams.make<MachineModule.TransitionSnapshot>(capacity)
  if ((machine as unknown as Record<symbol, unknown>)[transitionEventAttachSymbol] === undefined) {
    Object.defineProperty(machine, transitionEventAttachSymbol, { value: attach, enumerable: false, configurable: true })
  }
  const access: MachineModule.TransitionEventRead<M> = { machine }
  Object.defineProperty(access, transitionEventAttachSymbol, { value: attach, enumerable: false })
  return access
}

const makeTransitionSchedule = (
  game: Schema.Game<any, any>,
  transition: MachineModule.TransitionScheduleDefinition["transition"],
  plan: ReadonlyArray<Schedule.ScheduleEntry>
) => {
  const internals = gameInternalsOf(game)
  const schedule = Schedule.make(internals.schema, plan)
  if (transition.phase !== "enter" && schedule.steps.some((step) => !Schedule.isSystemStep(step) && step.kind === "applyDeferred")) {
    throw new Error(exitApplyDeferredMessage)
  }
  return { ...schedule, requirements: Requirement.collect([...schedule.requirements, transition.machine]), transition }
}

type EntrySchema<E> =
  E extends { readonly schema: infer S extends Schema.Any } ? S
  : E extends { readonly entries: ReadonlyArray<{ readonly schema: infer S extends Schema.Any }> } ? S
  : never

type EntryRoot<E> =
  E extends { readonly __schemaRoot?: infer Root | undefined } ? Exclude<Root, undefined> : never

/**
 * Groups `Machine.onEnter` / `Machine.onExit` / `Machine.onTransition`
 * schedules (and other bundles) into one bundle for
 * `Game.Schedule.applyStateTransitions(bundle)`.
 */
export const transitions = <
  const First extends BoundTransitionBundleInput<Schema.Any, any>,
  const Rest extends ReadonlyArray<BoundTransitionBundleInput<EntrySchema<First>, EntryRoot<First>>>
>(
  first: First,
  ...rest: Rest
): BoundTransitionBundleResult<EntrySchema<First>, EntryRoot<First>, readonly [First, ...Rest]> =>
  Schedule.transitions(...([first, ...rest] as never)) as never

/**
 * Systems run when `machine` enters `state`, after the new value is committed.
 */
export const onEnter = <
  S extends Schema.Any,
  Root,
  M extends Schema.BoundStateMachine<Root>,
  const Entries extends ReadonlyArray<BoundTransitionEntry<S, Root>>
>(
  game: Schema.Game<S, Root>,
  machine: M,
  state: MachineModule.StateMachine.State<M>,
  plan: readonly [...Entries] & NoApplyStateTransitionsInTransition<Entries> & Schedule.ValidateUniqueScheduleSystems<Entries>
): BoundTransitionScheduleResult<S, Root, M, Entries> =>
  makeTransitionSchedule(game, { machine, phase: "enter", state }, plan as ReadonlyArray<Schedule.ScheduleEntry>) as never

/**
 * Systems run when `machine` leaves `state` inside a transactional exit phase:
 * when a system in it fails, everything the phase did is undone and the
 * transition stays queued.
 */
export const onExit = <
  S extends Schema.Any,
  Root,
  M extends Schema.BoundStateMachine<Root>,
  const Entries extends ReadonlyArray<BoundTransitionEntry<S, Root>>
>(
  game: Schema.Game<S, Root>,
  machine: M,
  state: MachineModule.StateMachine.State<M>,
  plan: readonly [...Entries] & NoApplyDeferredInExit<Entries> & NoApplyStateTransitionsInTransition<Entries> & Schedule.ValidateUniqueScheduleSystems<Entries>
): BoundTransitionScheduleResult<S, Root, M, Entries> => {
  const internals = gameInternalsOf(game)
  internals.phaseAttach = attachWorldPhase
  const built = makeTransitionSchedule(game, { machine, phase: "exit", state }, plan as ReadonlyArray<Schedule.ScheduleEntry>)
  Object.defineProperty(built, phaseAttachSymbol, { value: attachWorldPhase, enumerable: false })
  return built as never
}

/**
 * Systems run on one `[from, to]` transition, last in its transactional exit
 * phase (see `Machine.onExit`).
 */
export const onTransition = <
  S extends Schema.Any,
  Root,
  M extends Schema.BoundStateMachine<Root>,
  const From extends MachineModule.StateMachine.State<M> & keyof MachineModule.StateMachine.Transitions<M>,
  const Entries extends ReadonlyArray<BoundTransitionEntry<S, Root>>
>(
  game: Schema.Game<S, Root>,
  machine: M,
  transition: readonly [From, QueryModule.StateTargets<MachineModule.StateMachine.Transitions<M>, From> & MachineModule.StateMachine.State<M>],
  plan: readonly [...Entries] & NoApplyDeferredInExit<Entries> & NoApplyStateTransitionsInTransition<Entries> & Schedule.ValidateUniqueScheduleSystems<Entries>
): BoundTransitionScheduleResult<S, Root, M, Entries> => {
  const internals = gameInternalsOf(game)
  internals.phaseAttach = attachWorldPhase
  const built = makeTransitionSchedule(game, { machine, phase: "transition", from: transition[0], to: transition[1] }, plan as ReadonlyArray<Schedule.ScheduleEntry>)
  Object.defineProperty(built, phaseAttachSymbol, { value: attachWorldPhase, enumerable: false })
  return built as never
}
