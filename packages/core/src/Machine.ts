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
 * const GameFlow = Game.StateMachine("Game/GameFlow", { Menu: {}, Playing: z.object({ level: z.int() }) })
 *
 * // Gate one system so it only runs in the committed playing phase.
 * const isPlaying = Game.Condition.inState(GameFlow, "Playing")
 * ```
 *
 * This module holds the types; a game defines machines with
 * `Game.StateMachine(...)` and their conditions with `Game.Condition`.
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
export type * from "./internal/modules/Machine.ts"
