/**
 * Implementation of the public `System` module. `src/System.ts` re-exports
 * its types, and only the values that have no `Game.*` twin.
 */
import type { Descriptor, StateName, StateValueOf } from "../../Descriptor.ts"
import type * as Entity from "./Entity.ts"
import * as Machine from "./Machine.ts"
import type * as Relation from "./Relation.ts"
import type {
  BoundMatchOf,
  BoundProvenEntityOf,
  BoundQueryBatch,
  BoundQueryMatch,
  BoundQueryRow,
  ConstructedRegularWriteSlotName,
  ConstructedWriteError,
  ConstructedWriteRaw,
  ConstructedWriteSlotName,
  EntityStateMismatchError,
  EntityStateSlotStates,
  EntityStateSlotTransitions,
  EntityStateWriteSlotName,
  ExactUpdate,
  MatchOf,
  ProvenEntityOf,
  Query,
  QueryBatch,
  QueryMatch,
  QueryRow,
  QueryValues,
  RegularWriteSlotName,
  WriteSlotDescriptorName,
  WriteSlotInput,
  WriteSlotName,
  WriteSlotValue
} from "./Query.ts"
import type { ConstructedWriteCell, ReadCell, ReadonlyValue, StateExactFields, StateMoveData, StateTargets, StateUpdateResult, WriteCell } from "./Query.ts"
import * as Requirement from "../../Requirement.ts"
import type * as Result from "../../Result.ts"
import type { RootToken, Schema } from "../../Schema.ts"
import type { CommandAccess, CommandsApi, NotDeclared } from "./Command.ts"

/**
 * System declarations, typed execution context, and runtime requirements.
 *
 * Systems are explicit dependency declarations. A system spec lists exactly
 * what the implementation may read or write, and the runtime context is
 * derived from that spec.
 *
 * The main mental model is:
 *
 * - declare access up front with `Game.System.*` helpers
 * - derive a typed context from the declaration
 * - run the implementation with no hidden world access
 *
 * Runtime visibility:
 *
 * - deferred commands become visible after `Game.Schedule.applyDeferred()`
 *   (or `applyStateTransitions(...)`), the only explicit boundaries
 * - `added`/`changed` filters, removed/despawned reads, events, transition
 *   events, and relation failures are per-reader streams: each run sees what
 *   was published since the system's own previous run
 *
 * @example
 * ```ts
 * const Move = Game.System("Game/Move", {
 *   queries: {
 *     moving: Game.Query({
 *       selection: {
 *         position: Game.Query.write(Position),
 *         velocity: Game.Query.read(Velocity)
 *       }
 *     })
 *   },
 *   resources: {
 *     dt: Game.System.readResource(DeltaTime)
 *   }
 * }, ({ queries, resources }) => {
 *   const dt = resources.dt.get()
 *   for (const { count, position, velocity } of queries.moving.each()) {
 *     for (let i = 0; i < count; i++) {
 *       const p = position[i]!
 *       const v = velocity[i]!
 *       position[i] = { x: p.x + v.x * dt, y: p.y + v.y * dt }
 *     }
 *   }
 * })
 * ```
 */

declare const consumedMethods: unique symbol

/**
 * Marks the methods of a service type that drain it, for
 * {@link consumeService}: `interface Source extends System.Consumes<"snapshot">`.
 * A system that declares the service with {@link service} sees those methods
 * as a compile error naming the fix; one that declares it with
 * {@link consumeService} calls them. The mark is type-only (an optional
 * property no value sets). Use it in packages that author draining services
 * (input sources, queues); game code does not need it.
 */
export interface Consumes<Methods extends string> {
  readonly [consumedMethods]?: Methods
}

/**
 * A service value as a system sees it: with {@link service}, the methods a
 * {@link Consumes} mark names become an error naming {@link consumeService}.
 */
type ServiceView<V, Name extends string, Consumed extends boolean> = Consumed extends true ? V
  : V extends { readonly [consumedMethods]?: infer Methods extends string } ? {
    readonly [P in keyof V]: P extends Methods
      ? (this: `${P & string}() drains ${Name}: declare it with Game.System.consumeService, or read the resource its capture writes`) => never
      : V[P]
  }
  : V

/**
 * A service a system declares in its spec's `services`, made by
 * {@link service} (`Consumed` is `false`) or {@link consumeService}
 * (`Consumed` is `true`). `Consumed` decides whether the methods a
 * {@link Consumes} mark names are callable in the system.
 */
export interface ServiceRead<D extends Descriptor<"service", string, any>, Consumed extends boolean = boolean> {
  readonly descriptor: D
  /** Set by {@link consumeService}: each run takes what arrived since the previous one. */
  readonly consumes?: Consumed
}

/**
 * Declares that a system needs a service from the external runtime environment.
 *
 * Use this for host capabilities that should not live in ECS world storage:
 * render bridges, audio sinks, logs, persistence APIs, or network clients.
 * Simulation time is `Clock` and randomness is the `Random` resource, not
 * services. The matching implementation is
 * supplied when the runtime is created with `Game.Runtime.services(...)`.
 * Service effects (audio, network, storage) are not rolled back when the
 * system fails. The methods a {@link Consumes} mark names (an input
 * source's `snapshot()`) do not compile here: declare the service with
 * {@link consumeService} in the one system that drains it.
 */
export const service = <D extends Descriptor<"service", string, any>>(
  descriptor: D
): ServiceRead<D, false> => ({
  descriptor
})

/**
 * Declares a service the system drains: each run takes what arrived since
 * the previous one, so a second reader would see only what the first left
 * (an input source's `snapshot()`, a message queue). It gives the same
 * access as {@link service}, plus the methods a {@link Consumes} mark names
 * (which {@link service} rejects); `describe()` warns with
 * `service-consumed-twice` when the service is consumed at more than one
 * placement. Drain it in one system and share the result through a
 * resource. Use {@link service} for services a system only calls.
 */
export const consumeService = <D extends Descriptor<"service", string, any>>(
  descriptor: D
): ServiceRead<D, true> => ({
  descriptor,
  consumes: true
})

/**
 * Declares read-only access to a resource.
 */
export type ResourceRead<D extends Descriptor<"resource", string, any>> = {
  readonly mode: "read"
  readonly descriptor: D
}

/**
 * Declares writable access to a resource.
 */
export type ResourceWrite<D extends Descriptor<"resource", string, any>> = {
  readonly mode: "write"
  readonly descriptor: D
}

/**
 * Creates a resource-read declaration for a system spec.
 *
 * Use this for world-level singleton data the system observes read-only,
 * such as delta time, score snapshots, configuration, or
 * aggregated frame input. The resulting context slot is a read-only
 * `ReadCell`.
 */
export const readResource = <D extends Descriptor<"resource", string, any>>(
  descriptor: D
): ResourceRead<D> => ({
  mode: "read",
  descriptor
})

/**
 * Creates a resource-write declaration for a system spec.
 *
 * Use this when the system owns mutation of one world-level singleton, such as
 * score, UI summaries, accumulated damage, or frame-local caches. Declaring it
 * here makes that authority visible in the system contract before the body is
 * read.
 *
 * @example
 * ```ts
 * const CountUp = Game.System("Game/CountUp", {
 *   resources: {
 *     score: Game.System.writeResource(Score)
 *   }
 * }, ({ resources }) => {
 *   // Mutate the singleton through the explicit write cell.
 *   resources.score.update((score) => score + 1)
 * })
 * ```
 */
export const writeResource = <D extends Descriptor<"resource", string, any>>(
  descriptor: D
): ResourceWrite<D> => ({
  mode: "write",
  descriptor
})

/**
 * Declares read access to a resource plus whether it changed since this
 * system's previous completed run.
 */
export type ResourceChanged<D extends Descriptor<"resource", string, any>> = {
  readonly mode: "changed"
  readonly descriptor: D
}

/**
 * Creates a resource read that also reports `changed()`: whether a committed
 * write left a different value since this system's previous completed run.
 *
 * Use it for work worth doing only when a value moved: rewriting a HUD label,
 * rebuilding a cache from settings. Use `readResource` when the system needs
 * the value every run anyway.
 *
 * A write that leaves an equal value is not a change: primitives compare
 * with `Object.is`, plain objects and arrays by their entries, other objects
 * by reference. This differs from `Game.Query.changed`, where every write
 * through a component write slot counts. The first run reports `true`; a
 * failed run (rolled back) is not a change, and a failed reader sees the same
 * change again next run. Its own writes are not reported to the writer.
 *
 * Conditions (`Game.Condition.check`) cannot declare it: they own no cursor.
 *
 * @example
 * ```ts
 * const SyncHud = Game.System("Game/SyncHud", {
 *   resources: { score: Game.System.changedResource(Score) },
 *   services: { hud: Game.System.service(Hud) }
 * }, ({ resources, services }) => {
 *   if (!resources.score.changed()) return
 *   services.hud.score.textContent = `${resources.score.get()}`
 * })
 * ```
 */
export const changedResource = <D extends Descriptor<"resource", string, any>>(
  descriptor: D
): ResourceChanged<D> => ({
  mode: "changed",
  descriptor
})

/**
 * Declares read-only access to an event stream.
 */
export type EventRead<D extends Descriptor<"event", string, any>> = {
  readonly mode: "read"
  readonly descriptor: D
}

/**
 * Declares write access to an event stream.
 */
export type EventWrite<D extends Descriptor<"event", string, any>> = {
  readonly mode: "write"
  readonly descriptor: D
}

/**
 * Creates an event-read declaration for a system spec.
 *
 * Each run of the reading system sees the events published since its own
 * previous completed run, once, in emission order: events from earlier
 * systems in the same schedule, and events emitted after it ran last time.
 *
 * Events are kept until every system that reads them has run, so a reader in
 * a schedule ticked less often than the emitter's (a fixed update below the
 * render rate) still receives all of them. Events a system emitted that no
 * reader has read yet are kept for the current and previous
 * `runtime.tick(...)` call; events the host sent with `runtime.send` wait for
 * the first reader to run. A reader's first run sees whatever is still kept.
 * A system skipped by its run
 * conditions discards the events published meanwhile, but keeps its
 * change-detection position: `added`/`changed` filters and
 * `removed`/`despawned` reads still show everything since its previous
 * completed run when it runs again. Each stream is capped
 * at `Runtime.streamCapacity` entries; a reader that missed dropped ones sees
 * `lagged() === true`.
 *
 * This is the usual second half of a cross-system flow: one system emits an
 * event, and a later system reads it and re-validates any handles or lookups
 * it needs.
 *
 * @example
 * ```ts
 * const ApplyHits = Game.System("Game/ApplyHits", {
 *   events: { hit: Game.System.readEvent(Hit) },
 *   resources: { score: Game.System.writeResource(Score) }
 * }, ({ events, resources }) => {
 *   // `all()`: every event since this system's previous run, in emission order.
 *   for (const { amount } of events.hit.all()) resources.score.update((score) => score + amount)
 * })
 * ```
 */
export const readEvent = <D extends Descriptor<"event", string, any>>(
  descriptor: D
): EventRead<D> => ({
  mode: "read",
  descriptor
})

/**
 * Creates an event-write declaration for a system spec.
 *
 * Emitted events are published when the system completes successfully; a
 * failed run publishes nothing. Readers later in the same schedule see them,
 * and so do readers that run in a later tick.
 *
 * If the payload needs to name an entity for later work, emit a durable
 * `Game.Entity.handle(...)` (optionally with an intent component) and let the later
 * reader resolve it with `queries.x.get(handle)` (through a declared query).
 *
 * @example
 * ```ts
 * const EmitHit = Game.System("Game/EmitHit", {
 *   events: {
 *     hit: Game.System.writeEvent(Hit)
 *   }
 * }, ({ events }) => {
 *   events.hit.emit({ amount: 1 })
 * })
 * ```
 */
export const writeEvent = <D extends Descriptor<"event", string, any>>(
  descriptor: D
): EventWrite<D> => ({
  mode: "write",
  descriptor
})

/** The marker `thisTick(...)` adds to a read. */
export interface ThisTick {
  readonly thisTick: true
}

/**
 * Requires that every system writing this event or resource runs earlier in
 * the same `runtime.tick(...)` call than the reading system: the reader then
 * sees this tick's data, never last tick's. The library never reorders
 * anything; it only checks.
 *
 * `runtime.tick(...)` checks it at compile time over everything passed to that
 * call, in order (gated groups count by position), and rejects a writer that
 * runs after the reader and a call whose order is not statically known. A
 * read with no writer in the call compiles (a reader reused in several
 * ticks); the `event-never-written` lint reports data nobody writes.
 * `tryTick` checks the same at runtime. Plugin systems with erased specs
 * (`RenderSync.system`) do not count as writers; `InputCapture.system`
 * declares its write and counts.
 *
 * Use it on reads whose correctness depends on running after their writers
 * (damage applied the tick it is dealt). A plain read is right when last
 * tick's data is acceptable.
 *
 * On a query (`queries: { enemies: Game.System.thisTick(Enemies) }`), the
 * writers are systems whose declared commands can change what it matches:
 * `spawns` covering every component it requires, or `inserts` / `removes` of
 * any component it names (selection slots, optional ones included, `with`,
 * `without`, filters). `runtime.tick` rejects any writer not placed earlier
 * with an `applyDeferred()` (or `applyStateTransitions(...)`) between it and
 * the reader, since commands apply only there. `despawns` do not count: a
 * despawned entity stays visible
 * to queries until the next `applyDeferred()`. Nested schedules are
 * flattened, gated groups count by position, and a transition bundle counts
 * at its `applyStateTransitions(...)` step (which applies queued commands
 * first), as if every schedule in it runs, markers inside included.
 *
 * @example
 * ```ts
 * const DealDamage = Game.System("Game/DealDamage", { events: { damage: Game.System.writeEvent(Damage) } }, ({ events }) => {
 *   events.damage.emit({ amount: 1 })
 * })
 * const ApplyDamage = Game.System("Game/ApplyDamage", {
 *   events: { damage: Game.System.thisTick(Game.System.readEvent(Damage)) }
 * }, ({ events }) => {
 *   for (const { amount } of events.damage.all()) console.log(amount)
 * })
 *
 * runtime.tick(Game.Schedule(DealDamage, ApplyDamage))
 * // @ts-expect-error Game/ApplyDamage needs Game/Damage from this tick, but its writer Game/DealDamage runs after it
 * runtime.tick(Game.Schedule(ApplyDamage, DealDamage))
 *
 * const Enemies = Game.Query({ selection: { health: Game.Query.read(Health) }, with: [Enemy] })
 * const SpawnWave = Game.System("Game/SpawnWave", {
 *   commands: Game.System.commands(Game.System.spawns(Enemy, Health))
 * }, ({ commands }) => {
 *   commands.spawn(Game.Command.spawn([Enemy, {}], [Health, 3]))
 * })
 * const AimAtNewest = Game.System("Game/AimAtNewest", { queries: { enemies: Game.System.thisTick(Enemies) } }, ({ queries }) => {
 *   console.log(queries.enemies.count())
 * })
 * runtime.tick(Game.Schedule(SpawnWave, Game.Schedule.applyDeferred(), AimAtNewest))
 * // @ts-expect-error Game/AimAtNewest needs this tick's commands for queries.enemies, but Game/SpawnWave queues them with no applyDeferred() in between
 * runtime.tick(Game.Schedule(SpawnWave, AimAtNewest))
 * ```
 */
export const thisTick = <
  Read extends EventRead<Descriptor<"event", string, any>> | ResourceRead<Descriptor<"resource", string, any>> | ResourceChanged<Descriptor<"resource", string, any>> | Query.Any<any>
>(read: Read): Read & ThisTick => ({ ...read, thisTick: true })

/**
 * Declares read access to the current committed value of a finite-state machine.
 *
 * Use this when gameplay logic needs to branch on the current committed phase,
 * but should not see queued next-state writes early. Machines are the intended
 * default for menus, rounds, encounters, pause flows, and other discrete modes
 * whose transition boundary matters.
 */
export const machine = <M extends Machine.StateMachine.Any>(
  stateMachine: M
): Machine.MachineRead<M> => ({ machine: stateMachine, mode: "read" })

/**
 * Declares access that reads a machine and changes the fields of its current
 * state immediately (`machines.x.update(...)`), for per-frame data such as a
 * dialogue's typed letters or a countdown's frames left.
 *
 * The state name changes only at the commit; the current state's fields
 * change immediately. Use {@link nextState} to move to another state, which
 * takes the target's fields and commits at `applyStateTransitions(...)`.
 */
export const updateMachine = <M extends Machine.StateMachine.Any>(
  stateMachine: M
): Machine.MachineUpdate<M> => ({ machine: stateMachine, mode: "update" })

/**
 * Declares queued write access to the next value of a finite-state machine.
 *
 * This is the system-side request channel for a future phase change. It does
 * not immediately switch the committed state; the queued value is applied only
 * at an explicit `Game.Schedule.applyStateTransitions(...)` boundary.
 *
 * Use this instead of writing a resource when the transition timing itself is
 * part of the gameplay model, such as restarting a round, leaving a menu, or
 * entering a results screen after reset/setup schedules run.
 */
export const nextState = <M extends Machine.StateMachine.Any>(
  stateMachine: M
): Machine.NextMachineWrite<M> => ({ machine: stateMachine })

/**
 * Declares read access to the transition being applied to a machine, for
 * systems in its transition schedules (`onEnter` / `onExit`). Elsewhere
 * `get()` is `undefined`: from a regular schedule, use
 * {@link readTransitionEvent}.
 */
export const readTransition = <M extends Machine.StateMachine.Any>(
  stateMachine: M
): Machine.TransitionRead<M> => ({ machine: stateMachine })

/**
 * Declares read access to committed transition events for one machine.
 *
 * Transition events are published when a transition commits and read like
 * normal events: each run sees those published since its previous run.
 *
 * This is one of the clearest signs that the modeled value should be a machine
 * rather than a resource or a `Descriptor.EntityState` component.
 */
export const readTransitionEvent = <M extends Machine.StateMachine.Any>(
  stateMachine: M
): Machine.TransitionEventRead<M> => ({ machine: stateMachine })

/**
 * Internal union for all supported resource access declarations.
 */
type ResourceAccess =
  | ResourceRead<Descriptor<"resource", string, any>>
  | ResourceChanged<Descriptor<"resource", string, any>>
  | ResourceWrite<Descriptor<"resource", string, any>>
/**
 * Internal union for all supported event access declarations.
 */
type EventAccess = EventRead<Descriptor<"event", string, any>> | EventWrite<Descriptor<"event", string, any>>

/**
 * A read-only view over a resource value.
 */
export interface ResourceReadView<T> extends ReadCell<T> {}

/**
 * A read-only view over a resource value that also reports whether it
 * changed since this system's previous completed run (`changedResource`).
 */
export interface ResourceChangedView<T> extends ReadCell<T> {
  /** Whether a committed write left a different value since this system's previous completed run. `true` on the first run. */
  changed(): boolean
}

/**
 * A mutable view over a resource value.
 */
export type ResourceWriteView<D extends Descriptor<"resource", string, any>> =
  D extends import("../../Descriptor.ts").ConstructedDescriptor<"resource", string, infer Value, infer Raw, infer Error>
    ? ConstructedWriteCell<Value, Raw, Error, D["name"]>
    : WriteCell<Descriptor.Value<D>, D["name"]>

/**
 * A read-only event stream view.
 */
export interface EventReadView<T> {
  all(): ReadonlyArray<ReadonlyValue<T>>
  /**
   * Whether entries published since this system's previous run were dropped
   * before it read them. Entries wait for every reading system, so this only
   * happens when a reader has not run for so long that the stream exceeded
   * its capacity (see `Runtime.streamCapacity`), or for inspectors, which do
   * not hold entries.
   */
  lagged(): boolean
}

/**
 * A writable event stream view.
 */
export interface EventWriteView<T> {
  /** Publishes one event. Takes the readonly shape reads return, so a read event can be emitted again. */
  emit(value: import("./Query.ts").ReadonlyValue<T>): void
}

/**
 * A read-only view over one committed finite-state-machine value.
 */
export interface MachineReadView<M extends Machine.StateMachine.Any = Machine.StateMachine.Any> {
  /**
   * The committed value: the state's name in `_tag`, next to its fields
   * (narrow on `_tag` to read them); `undefined` only for a sub-state whose
   * parent is in another state.
   */
  get(): ReadonlyValue<Machine.CurrentValue<M>>
  /** Whether the committed state is `state`, whatever its fields. */
  is(state: Machine.StateMachine.State<M>): boolean
}

/**
 * A view that reads a machine and changes the fields of its current state at
 * once, given to systems that declare `machines: { x: Game.System.updateMachine(M) }`.
 */
export interface MachineUpdateView<M extends Machine.StateMachine.Any = Machine.StateMachine.Any> extends MachineReadView<M> {
  /**
   * Changes the fields of `state` if the machine is in it, without leaving
   * it: `data` maps the current value to the new fields. Otherwise it
   * returns `MachineStateMismatch` (or, for a sub-state without a value,
   * `SubStateInactive`) and writes nothing.
   *
   * The state name changes only at the commit; the current state's fields
   * change immediately. The write is visible to later systems in the same
   * run, rolled back with a failed system, and runs no enter or exit
   * schedules and publishes no transition event. Move to another state with
   * `nextMachines.x.transition(...)`; a move queued before the commit
   * replaces these fields with the target's.
   *
   * @example
   * ```ts
   * const Mode = Game.StateMachine("Town/Mode", { Exploring: {}, Talking: z.object({ line: z.string(), typed: z.int() }) })
   * // ---cut---
   * Game.System("Town/Typewriter", { machines: { mode: Game.System.updateMachine(Mode) } }, ({ machines }) => {
   *   machines.mode.update({ state: "Talking", data: (talking) => ({ ...talking, typed: talking.typed + 1 }) })
   * })
   * ```
   */
  update<const State extends Machine.StateMachine.State<M>, Next extends StateUpdateResult<M["states"], State>>(
    change: {
      readonly state: State
      readonly data: (current: ReadonlyValue<Machine.StateOf<M, State>>) => Next
    } & StateExactFields<M["states"], State, Next, "nextMachines.x.transition(...)">
  ): Machine.CompareAndSetResult<M>
}

/**
 * The type of `nextMachines.x.set` and `setIfChanged`: the unchecked write,
 * for a machine declared without `transitions`. For a machine declared with
 * them it is a message naming `transition`, so calling it does not compile
 * and no write gets around the graph.
 */
export type UncheckedMachineWrite<M extends Machine.StateMachine.Any> =
  Machine.DeclaresTransitions<M> extends true
    ? { readonly __fixMove__: "this machine declares `transitions`: move it with nextMachines.x.transition({ from, to, data }), which checks the graph and the current state" }
    : (value: ReadonlyValue<Machine.StateOf<M>>) => Machine.SetResult<M>

/**
 * A queued write view over one finite-state-machine transition target.
 *
 * `transition` queues a move the machine's graph allows, if the machine is
 * in the state the move starts from. `set` and `setIfChanged` queue any
 * value without checking either, and exist only on a machine declared
 * without `transitions`.
 */
export interface NextMachineWriteView<M extends Machine.StateMachine.Any = Machine.StateMachine.Any> {
  /** The value queued for the next `applyStateTransitions(...)`, if any. */
  getPending(): ReadonlyValue<Machine.StateOf<M>> | undefined
  /**
   * Queues a move from `from` to `to` if the machine's committed state is
   * `from`, with `to`'s fields from `data`: nothing carries over from
   * `from`. A state without fields takes no `data`. With a `transitions`
   * graph, only moves it allows from `from` compile; without
   * one, any pair of states is accepted. Use it for every move a system
   * makes itself. For a move from whatever state the machine is in (back to
   * a menu), pass the state read from `machines.x.get()._tag` as `from`:
   * with a union `from`, only moves every member allows compile.
   *
   * Otherwise it queues nothing and returns `MachineStateMismatch` (or, for
   * a sub-state whose parent is in another state, `SubStateInactive`). The
   * check reads the committed state when it is called, not a value queued
   * earlier. The move is queued exactly as `set` queues it: committed at
   * the next `applyStateTransitions(...)`, replacing a value queued before,
   * and a `to` equal to `from` re-enters the state. The marker commits it
   * only while the machine is still in `from`: a move queued from a
   * transition schedule (`onExit`, `onTransition`, another machine's
   * `onEnter`) while the machine is leaving `from` returns ok and is dropped
   * at the following marker, so no move the graph forbids ever commits.
   *
   * @example
   * ```ts
   * const Round = Game.StateMachine("Game/Round", {
   *   Lobby: {},
   *   Playing: z.object({ round: z.int() }),
   *   Over: z.object({ winner: z.int() })
   * }, { transitions: { Lobby: ["Playing"], Playing: ["Over"], Over: ["Lobby"] } })
   * // ---cut---
   * Game.System("Game/Start", { nextMachines: { round: Game.System.nextState(Round) } }, ({ nextMachines }) => {
   *   const started = nextMachines.round.transition({ from: "Lobby", to: "Playing", data: { round: 1 } })
   *   if (!started.ok) {
   *     // started.error.actual is the state the round is in
   *   }
   * })
   * ```
   */
  transition<
    const From extends Machine.StateMachine.State<M> & keyof Machine.StateMachine.Transitions<M>,
    const To extends StateTargets<Machine.StateMachine.Transitions<M>, From> & Machine.StateMachine.State<M>
  >(
    move: { readonly from: From; readonly to: To } & StateMoveData<M["states"], To>
  ): Machine.CompareAndSetResult<M>
  /**
   * Queues `value`: the target state's name in `_tag` and all of its fields
   * (nothing carries over from the current state), without checking the
   * transition graph or the current state: a reset, or the value a pure
   * function computed. Use `transition` for the moves a system makes
   * itself, so the current state is checked. On a machine declared with
   * `transitions` it does not compile: `transition` is the only way to
   * move it, so every move is one the graph lists. The state and
   * its fields commit together at the next `applyStateTransitions(...)`.
   * For a sub-state it returns a `Result` that fails with `SubStateInactive`
   * (and queues nothing) while the parent is in another state.
   *
   * One value is queued per machine: a later `set` before the marker
   * replaces an earlier one. A `set` from a transition schedule (`onEnter`,
   * `onExit`, `onTransition`) is committed at the following marker, while a
   * value queued before the current marker still commits at it (unless
   * `cancelPending()` dropped it first: then this value takes its place). A sub-state
   * value set while its parent is still in its state but leaves it at the
   * same marker returns ok and is dropped with the sub-state.
   *
   * Setting the current state again re-runs its exit and enter schedules, so
   * its sub-states restart. Use `setIfChanged` when that is not wanted.
   */
  readonly set: UncheckedMachineWrite<M>
  /**
   * Like `set`, but committing a value equal to the current one (the same
   * state with equal fields) is skipped: no exit or enter schedules. The
   * same state with other fields re-enters, like `set`. Unchecked like
   * `set`, and like it does not compile on a machine declared with
   * `transitions`: there, `transition` to another state always changes it,
   * and `machines.x.update(...)` changes fields without re-entering.
   */
  readonly setIfChanged: UncheckedMachineWrite<M>
  /**
   * Drops the queued value, if any, so the next `applyStateTransitions(...)`
   * commits nothing for this machine. Called from a transition schedule, it
   * cancels a value queued before the current marker that the marker has not
   * applied yet, and the next value queued for this machine (`set`,
   * `setIfChanged`, or `transition`) takes its place at this marker: from
   * another machine's `onEnter`, `cancelPending()` then `set({ _tag: "Off" })`
   * commits Off at this marker, and the cancelled value never. Without the
   * cancel, that `set` waits for the following marker. Once the marker has
   * applied this machine, a value queued after a cancel waits for the
   * following marker too.
   */
  cancelPending(): void
}

/**
 * A read-only view over the transition being applied for one machine, given
 * to systems that declare `transitions: { x: Game.System.readTransition(M) }`.
 *
 * `get()` returns the transition only while one is applied: inside the
 * machine's transition schedules (`onEnter` / `onExit` / `onTransition`).
 * Anywhere else it is `undefined`. To react to transitions from a regular
 * schedule, read `Game.System.readTransitionEvent(M)` instead.
 */
export interface TransitionReadView<M extends Machine.StateMachine.Any = Machine.StateMachine.Any> {
  get(): Machine.TransitionSnapshot<M> | undefined
}

/**
 * A read-only event stream of committed machine transitions, published by
 * `applyStateTransitions(...)`. Like events, each reader sees the
 * transitions published since its own previous run.
 */
export interface TransitionEventReadView<M extends Machine.StateMachine.Any = Machine.StateMachine.Any> {
  all(): ReadonlyArray<Machine.TransitionSnapshot<M>>
  /**
   * Whether entries published since this system's previous run were dropped
   * before it read them. Entries wait for every reading system, so this only
   * happens when a reader has not run for so long that the stream exceeded
   * its capacity (see `Runtime.streamCapacity`), or for inspectors, which do
   * not hold entries.
   */
  lagged(): boolean
}

/**
 * Declares read access to removed-component lifecycle records.
 */
export interface RemovedRead<D extends Descriptor<"component", string, any>> {
  readonly descriptor: D
}

/**
 * Declares read access to despawned-entity lifecycle records.
 */
export interface DespawnedRead {
  readonly kind: "despawned"
}

/**
 * Declares read access to relation-mutation failure records.
 *
 * Failures are recorded when deferred relation commands are applied; each run
 * sees the failures recorded since the system's previous run.
 */
export interface RelationFailureRead<R extends Relation.Relation.Any> {
  readonly relation: R
}

/**
 * Declares read access to the edges of a relation the runtime dropped
 * because their target despawned.
 */
export interface DroppedRelationRead<R extends Relation.Relation.Any> {
  readonly relation: R
}

/**
 * Declares read access to removed-component lifecycle records.
 *
 * Each run returns the entities whose component was removed since the
 * system's previous run (removals are applied when commands are). Records are
 * kept until every system that reads them has run, so a reader in a schedule
 * ticked less often than the one that removes (rendering after several fixed
 * updates) still sees every removal. A system skipped by its run conditions
 * keeps its position, like `added`/`changed`, and sees the removals when it
 * runs again. Each log is capped at `Runtime.streamCapacity` entries; a
 * reader that missed dropped ones sees `lagged() === true` (and a `missed`
 * read in the debug trace). Systems usually pair this
 * with host cleanup such as removing renderer-owned nodes. {@link readDespawned}
 * complements this for whole-entity teardown.
 *
 * @example
 * ```ts
 * const DestroyRenderNodesSystem = Game.System("Game/DestroyRenderNodes", {
 *   removed: {
 *     renderables: Game.System.readRemoved(Renderable)
 *   }
 * }, ({ removed }) => {
 *   for (const entityId of removed.renderables.all()) {
 *     // destroy host-owned node here
 *   }
 * })
 * ```
 */
export const readRemoved = <D extends Descriptor<"component", string, any>>(
  descriptor: D
): RemovedRead<D> => ({
  descriptor
})

/**
 * Declares read access to relation-mutation failure records: the `relate` and
 * `reorderChildren` commands of one relation that failed when applied, since
 * this system's previous run. To react to an edge the runtime removed because
 * its target despawned, read {@link readDroppedRelations} instead.
 */
export const readRelationFailures = <R extends Relation.Relation.Any>(
  relation: R
): RelationFailureRead<R> => ({
  relation
})

/**
 * Declares read access to the edges of a relation that the runtime dropped
 * because their target despawned, for the spec's `droppedRelations`.
 *
 * A relation stores a handle to another entity, and a handle is not proof
 * the entity is alive: when the target despawns, every edge to it is
 * removed at that `applyDeferred()`, and nothing else tells the sources.
 * Each run returns, once, the `{ source, target }` of the edges dropped
 * since this system's previous run, so a chaser whose target died can
 * pick another one or go idle. Like events, two readers each see every
 * record; a system skipped by `when` drops the records published meanwhile,
 * one paused by `pauseWhile` reads them when it runs again, and a reader that
 * fell behind by more than `Runtime.streamCapacity` records sees
 * `lagged() === true`.
 *
 * Only a target's despawn records an edge. Removing an edge with
 * `commands.unrelate`, or relating the source to another target, records
 * nothing (the system that queued it already knows), and neither does a
 * source's own despawn (read {@link readDespawned} for that). A
 * `Descriptor.Hierarchy` never records: its children despawn with their
 * parent. To react to a relate or reorder that failed instead, read
 * {@link readRelationFailures}.
 *
 * @example
 * ```ts
 * const DropTargets = Game.System("Game/DropTargets", {
 *   droppedRelations: { lost: Game.System.readDroppedRelations(Targeting) },
 *   commands: Game.System.commands(Game.System.inserts(Idle))
 * }, ({ droppedRelations, commands }) => {
 *   for (const { source } of droppedRelations.lost.all()) commands.insert(source, [Idle, {}])
 * })
 * ```
 */
export const readDroppedRelations = <R extends Relation.Relation.Any>(
  relation: R
): DroppedRelationRead<R> => ({
  relation
})

/**
 * Declares read access to despawned-entity lifecycle records.
 *
 * Each run returns the entities despawned since the system's previous run.
 * Records are retained like {@link readRemoved} records. Use it when host-owned state must be destroyed even if no single removed
 * component is the canonical trigger. {@link readRemoved} is often used
 * alongside this in authoritative host mirrors.
 *
 * @example
 * ```ts
 * const DestroyNodesSystem = Game.System("Game/DestroyNodes", {
 *   despawned: {
 *     entities: Game.System.readDespawned()
 *   }
 * }, ({ despawned }) => {
 *   for (const entityId of despawned.entities.all()) {
 *     // destroy host-owned node here
 *   }
 * })
 * ```
 */
export const readDespawned = (): DespawnedRead => ({
  kind: "despawned"
})

/**
 * A read-only lifecycle stream of entity ids for one removed component.
 */
export interface RemovedReadView<S extends Schema.Any, Root = unknown> {
  all(): ReadonlyArray<import("./Entity.ts").EntityId<S, Root>>
  /**
   * Whether records published since this system's previous run were dropped
   * before it read them. Records wait for every reading system, so this only
   * happens when a reader has not run for so long that the log exceeded its
   * capacity (see `Runtime.streamCapacity`). Check it where a missed record
   * would leak host state (a renderer node never destroyed).
   */
  lagged(): boolean
}

/**
 * A read-only lifecycle stream of despawned entity ids.
 */
export interface DespawnedReadView<S extends Schema.Any, Root = unknown> {
  all(): ReadonlyArray<import("./Entity.ts").EntityId<S, Root>>
  /**
   * Whether records published since this system's previous run were dropped
   * before it read them. Records wait for every reading system, so this only
   * happens when a reader has not run for so long that the log exceeded its
   * capacity (see `Runtime.streamCapacity`). Check it where a missed record
   * would leak host state (a renderer node never destroyed).
   */
  lagged(): boolean
}

/**
 * A read-only stream of deferred relation-mutation failures.
 */
export interface RelationFailureReadView<
  R extends Relation.Relation.Any = Relation.Relation.Any,
  S extends Schema.Any = Schema.Any,
  Root = unknown
> {
  all(): ReadonlyArray<Relation.Relation.MutationFailure<R, S, Root>>
  /**
   * Whether entries published since this system's previous run were dropped
   * before it read them. Entries wait for every reading system, so this only
   * happens when a reader has not run for so long that the stream exceeded
   * its capacity (see `Runtime.streamCapacity`), or for inspectors, which do
   * not hold entries.
   */
  lagged(): boolean
}

/**
 * A read-only stream of the edges of one relation dropped because their
 * target despawned (see {@link readDroppedRelations}).
 */
export interface DroppedRelationReadView<
  R extends Relation.Relation.Any = Relation.Relation.Any,
  S extends Schema.Any = Schema.Any,
  Root = unknown
> {
  /** The edges dropped since this system's previous run, oldest first. */
  all(): ReadonlyArray<Relation.Relation.Dropped<R, S, Root>>
  /**
   * Whether entries published since this system's previous run were dropped
   * before it read them. Entries wait for every reading system, so this only
   * happens when a reader has not run for so long that the stream exceeded
   * its capacity (see `Runtime.streamCapacity`), or for inspectors, which do
   * not hold entries.
   */
  lagged(): boolean
}

/**
 * A runtime query handle exposed to system implementations.
 *
 * The handle is already typed from the query spec, so iterating it returns
 * strongly typed entities and slots. A query with `added` / `changed`
 * filters only iterates (`each`, `singleOptional`): its lookups would fail
 * for every entity that did not change since this system's previous run, so
 * declare a second query without filters to resolve entities.
 */
export type QueryHandle<S extends Schema.Any, Q extends Query.Any> =
  [Query.Root<Q>] extends [RootToken]
    ? Q["filters"] extends readonly []
      ? BoundQueryHandle<Q, SchemaHierarchies<S>>
      : FilteredBoundQueryHandle<Q>
    : & UnboundQueryIteration<S, Q>
      & (Q["filters"] extends readonly [] ? QueryLookups<S, Q> : FilteredQueryLookups)

/**
 * What every query handle has: contiguous columnar batch iteration (`each()`),
 * ascending-id visit (`eachById(...)`), total match count (`count()`), optional
 * single match (`singleOptional()`), and detached plain rows (`rows()`).
 */
export type QueryIteration<S extends Schema.Any, Q extends Query.Any> =
  [Query.Root<Q>] extends [RootToken]
    ? BoundQueryIteration<Q>
    : UnboundQueryIteration<S, Q>

/** Unbound fallback for {@link QueryIteration} when `Q` carries no `RootToken`. */
export interface UnboundQueryIteration<S extends Schema.Any, Q extends Query.Any> {
  /**
   * Returns the query's matching entities as contiguous columnar batches, one
   * per matching archetype chunk (or one per matching archetype for filtered
   * or relation queries), with any `added` / `changed` filters applied.
   *
   * **Order:** within each batch, `entities[i]` is in strictly ascending entity
   * id order. Across archetypes, batches are ordered deterministically by
   * canonical component-name key (independent of registration order, spawn
   * history, or JS engine), **not** merged by entity id: an entity with an
   * extra component (such as an optional tag) arrives in a different batch from
   * one without it, so entities `1` and `3` can be visited before `2` and `4`.
   * Use {@link eachById} whenever a system's outcome depends on visiting
   * entities in ascending entity id order across archetypes (shared budgets,
   * `Random` draws, spawns, tie-breaking, or floating-point accumulation).
   *
   * Iterate `for (let i = 0; i < count; i++)` over each batch: `entities[i]`
   * is the entity's proven id, and each selected component exposes its
   * contiguous column (or Structure-of-Arrays field columns for struct
   * components). Valid only during the run that handed it out.
   *
   * A batch of a query with an `added` / `changed` filter or a relation can
   * be a copy of its rows, so two batches that hold the same entity may not
   * share writes: in one run write a component of an entity through one
   * batch, and read what another batch wrote from a batch a later `each()`
   * returns or with `queries.x.read(...)`. A read column of such a batch
   * does not follow `queries.x.write(...)` or `update(...)` either: after
   * one, call `each()` again or read the value with `queries.x.read(...)`.
   * A column kept from before a later `each()` on the same query may still
   * show the older values, whatever its slot: take the columns again from
   * the batches that call returns. What is assigned to a write column kept
   * from before is still saved.
   *
   * @example
   * ```ts
   * const Position = Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("Move/Position")
   * const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("Move/Velocity")
   * const Game = Schema.bind(Schema.fragment({ components: { Position, Velocity } }), Schema.defineRoot("Move"))
   * // ---cut---
   * const Movers = Game.Query({ selection: { position: Game.Query.write(Position), velocity: Game.Query.read(Velocity) } })
   *
   * Game.System("Move/Step", { queries: { movers: Movers } }, ({ queries }) => {
   *   for (const { count, position, velocity } of queries.movers.each()) {
   *     const { x: px, y: py } = position
   *     const { x: vx, y: vy } = velocity
   *     for (let i = 0; i < count; i++) {
   *       px[i]! += vx[i]!
   *       py[i]! += vy[i]!
   *     }
   *   }
   * })
   * ```
   */
  each(): ReadonlyArray<QueryBatch<S, Q>>
  /**
   * Visits every matching entity in strictly ascending entity id order across
   * all matching archetypes, with any `added` / `changed` filters applied.
   *
   * Each call receives the entity's {@link QueryBatch} (the same batch
   * {@link each} yields, with identical read, write, optional, struct,
   * relation, and entity-state column semantics), its row `index`
   * (`0 <= index < batch.count`), and a `stop` callback that ends iteration
   * immediately when called.
   *
   * Merges the already-sorted batches in O(n log k) using reused buffers (zero
   * per-entity allocation in steady state). Use this instead of {@link each}
   * whenever a system's outcome depends on entity visit order across archetypes
   * (shared budgets, `Random` draws, spawns, tie-breaking, or floating-point
   * accumulation). Use {@link each} when batch order does not affect the
   * outcome, and {@link rows} when you need detached read-only plain values
   * that outlive the run.
   *
   * @example
   * ```ts
   * const Budget = Descriptor.ConstructedResource(z.object({ coins: z.number() }))("Order/Budget")
   * const House = Descriptor.ConstructedComponent(z.object({ tier: z.number() }))("Order/House")
   * const Paused = Descriptor.Tag("Order/Paused")
   * const Game = Schema.bind(Schema.fragment({ components: { House, Paused }, resources: { Budget } }), Schema.defineRoot("Order"))
   * // ---cut---
   * const Homes = Game.Query({ selection: { house: Game.Query.write(House), paused: Game.Query.optional(Paused) } })
   *
   * Game.System("Order/UpgradeHomes", {
   *   queries: { homes: Homes },
   *   resources: { budget: Game.System.writeResource(Budget) }
   * }, ({ queries, resources }) => {
   *   queries.homes.eachById((batch, i, stop) => {
   *     if (batch.paused !== undefined) return
   *     const { coins } = resources.budget.get()
   *     if (coins < 10) { stop(); return }
   *     resources.budget.set({ coins: coins - 10 })
   *     batch.house[i] = { tier: batch.house[i]!.tier + 1 }
   *   })
   * })
   * ```
   */
  eachById(visit: (batch: QueryBatch<S, Q>, index: number, stop: () => void) => void): void
  /** Total number of entities currently matching this query. */
  count(): number
  /**
   * Reads one selected slot of an entity this query resolved with `get(id)`,
   * `single()`, `singleOptional()`, `children(...)`, or `descendants(...)`.
   * A match of another query is not accepted: resolve it here first, with
   * `get(match)`.
   *
   * Zero-allocation single-entity read. Inside `each()`, read the batch's
   * columns directly instead.
   */
  read<const K extends keyof Q["selection"] & string, const Match>(
    entity: MatchOf<S, Q, Match>,
    slot: K
  ): QueryValues<Q>[K]
  /**
   * Replaces a writable slot on one match this query resolved (`get(id)`,
   * `single()`, `singleOptional()`, `children(...)`, or `descendants(...)`).
   *
   * Rejects `Descriptor.EntityState` components that declare `transitions`
   * (use `transition(...)` or `setRaw(...)`).
   */
  write<const K extends WriteSlotName<Q>, const Match>(
    entity: MatchOf<S, Q, Match>,
    slot: K,
    value: WriteSlotInput<Q, K>
  ): void
  /**
   * Updates a writable slot on one resolved match from its current value.
   * Rejects callbacks returning fields the value does not have (`ExactUpdate`).
   */
  update<const K extends RegularWriteSlotName<Q>, const Next extends ReadonlyValue<WriteSlotValue<Q, K>>, const Match>(
    entity: MatchOf<S, Q, Match>,
    slot: K,
    f: ((current: ReadonlyValue<WriteSlotValue<Q, K>>) => Next) & ExactUpdate<WriteSlotValue<Q, K>, Next, WriteSlotDescriptorName<Q, K>>
  ): void
  /**
   * Updates the fields of the current state on a writable `EntityState` slot
   * without leaving that state; returns `EntityStateMismatch` if the entity is
   * in a different state.
   */
  update<
    const K extends EntityStateWriteSlotName<Q>,
    const State extends keyof EntityStateSlotStates<Q, K> & string,
    const Next extends StateUpdateResult<EntityStateSlotStates<Q, K>, State>,
    const Match
  >(
    entity: MatchOf<S, Q, Match>,
    slot: K,
    change: {
      readonly state: State
      readonly data: (current: ReadonlyValue<StateValueOf<EntityStateSlotStates<Q, K>, State>>) => Next
    } & StateExactFields<EntityStateSlotStates<Q, K>, State, Next, "transition">
  ): Result.Result<void, EntityStateMismatchError<StateName<EntityStateSlotStates<Q, K>>>>
  /**
   * Moves a writable `EntityState` slot from `move.from` to `move.to` along its
   * declared transition graph, returning `EntityStateMismatch` if the entity is
   * in another state.
   */
  transition<
    const K extends EntityStateWriteSlotName<Q>,
    const From extends keyof EntityStateSlotStates<Q, K> & keyof EntityStateSlotTransitions<Q, K> & string,
    const To extends StateTargets<EntityStateSlotTransitions<Q, K>, From> & keyof EntityStateSlotStates<Q, K> & string,
    const Match
  >(
    entity: MatchOf<S, Q, Match>,
    slot: K,
    move: { readonly from: From; readonly to: To } & StateMoveData<EntityStateSlotStates<Q, K>, To>
  ): Result.Result<void, EntityStateMismatchError<StateName<EntityStateSlotStates<Q, K>>>>
  /**
   * Validates raw input for a writable constructed component slot on one
   * matching entity and writes it only on success. Takes any entity this
   * query proves: `entities[i]` of a batch, or a match.
   */
  setRaw<const K extends ConstructedWriteSlotName<Q>, const Entity>(
    entity: ProvenEntityOf<S, Q, Entity>,
    slot: K,
    raw: ConstructedWriteRaw<Q, K>
  ): Result.Result<void, ConstructedWriteError<Q, K>>
  /**
   * Derives raw input for a writable constructed component slot from its
   * current value on one resolved match, validates it, and writes only on success.
   */
  updateRaw<const K extends ConstructedRegularWriteSlotName<Q>, const Next extends ConstructedWriteRaw<Q, K>, const Match>(
    entity: MatchOf<S, Q, Match>,
    slot: K,
    f: ((current: ReadonlyValue<WriteSlotValue<Q, K>>) => Next) & ExactUpdate<ConstructedWriteRaw<Q, K>, Next, WriteSlotDescriptorName<Q, K>>
  ): Result.Result<void, ConstructedWriteError<Q, K>>
  /**
   * Returns the one match when zero or one entity satisfies the query.
   * Zero entities return `ok: true` with `value: undefined`; several remain
   * an explicit `MultipleEntities` failure.
   */
  singleOptional(): Result.Result<QueryMatch<S, Q> | undefined, Query.MultipleEntitiesError>
  /**
   * Reads every entity of the query into detached, read-only plain
   * `{ id, values }` rows in strictly ascending entity id order across all
   * matching archetypes. Use it for views, inspector outputs, or tests that
   * keep values past the run. Inside a per-tick system, use {@link each} (or
   * {@link eachById} when ascending entity id order matters) instead.
   */
  rows(): ReadonlyArray<QueryRow<S, Q>>
}

type FilteredLookupMessage = "lookups need a query without added/changed filters: declare a second query for resolving entities"

/** The lookups of a query with filters, each replaced by the message naming the fix. */
export type FilteredQueryLookups = {
  readonly [K in keyof QueryLookups<Schema.Any, Query.Any>]: (this: FilteredLookupMessage, ...args: ReadonlyArray<unknown>) => never
}

type LookupTargetSlow<Q extends Query.Any, Target, S extends Schema.Any> =
  0 extends 1 & Target ? Entity.EntityId<S, Query.Root<Q>> | Entity.Handle<Query.Root<Q>, any>
  : Target extends unknown
    ? [Target] extends [Entity.Handle<Query.Root<Q>, any>]
      ? [Entity.Handle.Intent<Target>] extends [undefined]
        ? Target
        : Query.ProvesComponent<Q, Entity.Handle.Intent<Target> & Descriptor<"component", string, any>> extends true
          ? Target
          : "this query does not prove the handle's intent component: select it, or add it to with"
    : [Target] extends [Entity.EntityId<S, Query.Root<Q>>] ? Target
    : [Target] extends [Entity.Handle<any, any>] ? Entity.Handle<Query.Root<Q>, any>
    : [Target] extends [Entity.EntityId<any, any>] ? Entity.EntityId<S, Query.Root<Q>>
    : [Target] extends [number] ? "a plain number is not an entity id or handle: pass entities[i] from a query, a Game.Entity.handle(...), or check a stored number with Entity.isHandle(Root) first"
    : Entity.EntityId<S, Query.Root<Q>> | Entity.Handle<Query.Root<Q>, any>
  : never

type LookupTargetCheck<Q extends Query.Any, Target, S extends Schema.Any> =
  [Target] extends [Entity.EntityId<S, Query.Root<Q>>] ? unknown
  : [Target] extends [Entity.Handle<Query.Root<Q>>] ? unknown
  : LookupTargetSlow<Q, Target, S>

/**
 * The argument `queries.x.get(...)` takes: an entity id as it is, or a handle
 * whose intent component (if it has one) the query proves; otherwise the
 * message naming the fix (including `Entity.isHandle(Root)` for a plain number).
 */
export type LookupTarget<Q extends Query.Any, Target, S extends Schema.Any = Schema.Any> =
  unknown extends LookupTargetCheck<Q, Target, S> ? Target : LookupTargetCheck<Q, Target, S>

type BoundLookupTargetSlow<Q extends Query.Any, Target> =
  0 extends 1 & Target ? Entity.RootEntityId<Query.Root<Q>> | Entity.Handle<Query.Root<Q>, any>
  : Target extends unknown
    ? [Target] extends [Entity.Handle<Query.Root<Q>, any>]
      ? [Entity.Handle.Intent<Target>] extends [undefined]
        ? Target
        : Query.ProvesComponent<Q, Entity.Handle.Intent<Target> & Descriptor<"component", string, any>> extends true
          ? Target
          : "this query does not prove the handle's intent component: select it, or add it to with"
    : [Target] extends [Entity.RootEntityId<Query.Root<Q>>] ? Target
    : [Target] extends [Entity.Handle<any, any>] ? Entity.Handle<Query.Root<Q>, any>
    : [Target] extends [Entity.EntityId<any, any>] ? Entity.RootEntityId<Query.Root<Q>>
    : [Target] extends [number] ? "a plain number is not an entity id or handle: pass entities[i] from a query, a Game.Entity.handle(...), or check a stored number with Entity.isHandle(Root) first"
    : Entity.RootEntityId<Query.Root<Q>> | Entity.Handle<Query.Root<Q>, any>
  : never

type BoundLookupTargetCheck<Q extends Query.Any, Target> =
  [Target] extends [Entity.RootEntityId<Query.Root<Q>>] ? unknown
  : [Target] extends [Entity.Handle<Query.Root<Q>>] ? unknown
  : BoundLookupTargetSlow<Q, Target>

/** Bound form of {@link LookupTarget} for a game with a `RootToken`. */
export type BoundLookupTarget<Q extends Query.Any, Target> =
  unknown extends BoundLookupTargetCheck<Q, Target> ? Target : BoundLookupTargetCheck<Q, Target>

/** Lookups of one entity or one hierarchy through a query without `added` / `changed` filters. */
export interface QueryLookups<S extends Schema.Any, Q extends Query.Any> {
  /**
   * Retrieves one match when the entity satisfies the query: by entity id or
   * durable handle (`Game.Entity.handle(...)`).
   */
  get<const Target>(
    target: LookupTarget<Q, Target, S>
  ): Result.Result<QueryMatch<S, Q>, Query.LookupError>
  /**
   * The direct children of one hierarchy parent that match this query, in the
   * stored child order.
   */
  children<R extends Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.IdArg<S, Query.Root<Q>, E>,
    relation: R
  ): Result.Result<ReadonlyArray<QueryMatch<S, Q>>, Relation.Relation.MissingEntityError>
  /**
   * The hierarchy descendants of one entity that match this query, in
   * `options.order` (depth-first by default).
   */
  descendants<R extends Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.IdArg<S, Query.Root<Q>, E>,
    relation: R,
    options?: { readonly order?: "breadth" | "depth" }
  ): Result.Result<ReadonlyArray<QueryMatch<S, Q>>, Relation.Relation.MissingEntityError>
  /**
   * Returns the one match when exactly one entity satisfies the query.
   */
  single(): Result.Result<QueryMatch<S, Q>, Query.SingleError>
}

/**
 * Bound iteration surface of a query handle for a game with a `RootToken`:
 * structurally identical to {@link QueryIteration} without carrying `S`
 * (`SchemaDefinition`) in printed types.
 */
export interface BoundQueryIteration<Q extends Query.Any> {
  each(): ReadonlyArray<BoundQueryBatch<Q>>
  count(): number
  read<const K extends keyof Q["selection"] & string, const Match>(
    entity: BoundMatchOf<Q, Match>,
    slot: K
  ): QueryValues<Q>[K]
  write<const K extends WriteSlotName<Q>, const Match>(
    entity: BoundMatchOf<Q, Match>,
    slot: K,
    value: WriteSlotInput<Q, K>
  ): void
  update<const K extends RegularWriteSlotName<Q>, const Next extends ReadonlyValue<WriteSlotValue<Q, K>>, const Match>(
    entity: BoundMatchOf<Q, Match>,
    slot: K,
    f: ((current: ReadonlyValue<WriteSlotValue<Q, K>>) => Next) & ExactUpdate<WriteSlotValue<Q, K>, Next, WriteSlotDescriptorName<Q, K>>
  ): void
  update<
    const K extends EntityStateWriteSlotName<Q>,
    const State extends keyof EntityStateSlotStates<Q, K> & string,
    const Next extends StateUpdateResult<EntityStateSlotStates<Q, K>, State>,
    const Match
  >(
    entity: BoundMatchOf<Q, Match>,
    slot: K,
    change: {
      readonly state: State
      readonly data: (current: ReadonlyValue<StateValueOf<EntityStateSlotStates<Q, K>, State>>) => Next
    } & StateExactFields<EntityStateSlotStates<Q, K>, State, Next, "transition">
  ): Result.Result<void, EntityStateMismatchError<StateName<EntityStateSlotStates<Q, K>>>>
  transition<
    const K extends EntityStateWriteSlotName<Q>,
    const From extends keyof EntityStateSlotStates<Q, K> & keyof EntityStateSlotTransitions<Q, K> & string,
    const To extends StateTargets<EntityStateSlotTransitions<Q, K>, From> & keyof EntityStateSlotStates<Q, K> & string,
    const Match
  >(
    entity: BoundMatchOf<Q, Match>,
    slot: K,
    move: { readonly from: From; readonly to: To } & StateMoveData<EntityStateSlotStates<Q, K>, To>
  ): Result.Result<void, EntityStateMismatchError<StateName<EntityStateSlotStates<Q, K>>>>
  setRaw<const K extends ConstructedWriteSlotName<Q>, const Entity>(
    entity: BoundProvenEntityOf<Q, Entity>,
    slot: K,
    raw: ConstructedWriteRaw<Q, K>
  ): Result.Result<void, ConstructedWriteError<Q, K>>
  updateRaw<const K extends ConstructedRegularWriteSlotName<Q>, const Next extends ConstructedWriteRaw<Q, K>, const Match>(
    entity: BoundMatchOf<Q, Match>,
    slot: K,
    f: ((current: ReadonlyValue<WriteSlotValue<Q, K>>) => Next) & ExactUpdate<ConstructedWriteRaw<Q, K>, Next, WriteSlotDescriptorName<Q, K>>
  ): Result.Result<void, ConstructedWriteError<Q, K>>
  singleOptional(): Result.Result<BoundQueryMatch<Q> | undefined, Query.MultipleEntitiesError>
  rows(): ReadonlyArray<BoundQueryRow<Q>>
}

/** Bound lookup surface of a query handle without `SchemaDefinition`. */
export interface BoundQueryLookups<Q extends Query.Any, Hierarchies extends Relation.Relation.Hierarchy = never> {
  get<const Target>(
    target: BoundLookupTarget<Q, Target>
  ): Result.Result<BoundQueryMatch<Q>, Query.LookupError>
  children<R extends Hierarchies, const E>(
    entityId: Entity.RootIdArg<Query.Root<Q>, E>,
    relation: R
  ): Result.Result<ReadonlyArray<BoundQueryMatch<Q>>, Relation.Relation.MissingEntityError>
  descendants<R extends Hierarchies, const E>(
    entityId: Entity.RootIdArg<Query.Root<Q>, E>,
    relation: R,
    options?: { readonly order?: "breadth" | "depth" }
  ): Result.Result<ReadonlyArray<BoundQueryMatch<Q>>, Relation.Relation.MissingEntityError>
  single(): Result.Result<BoundQueryMatch<Q>, Query.SingleError>
}

/** Named interface for an unfiltered bound query handle (omits `SchemaDefinition` from errors). */
export interface BoundQueryHandle<Q extends Query.Any, Hierarchies extends Relation.Relation.Hierarchy = never>
  extends BoundQueryIteration<Q>, BoundQueryLookups<Q, Hierarchies> {}

/** Named interface for a filtered bound query handle (omits `SchemaDefinition` from errors). */
export interface FilteredBoundQueryHandle<Q extends Query.Any>
  extends BoundQueryIteration<Q>, FilteredQueryLookups {}

/**
 * Relation lookups exposed to systems: entity ids along relation edges.
 *
 * Lookups return ids only. To read or write the entities they lead to, pass
 * the ids to a declared query (`queries.x.get(id)`), or use the query
 * handle's `children` / `descendants`, so every access stays in the spec.
 *
 * All lookup methods are total and explicit:
 *
 * - no hidden exceptions
 * - missing entities are normal typed failures
 * - hierarchy traversal is available only for hierarchy relations
 */
export interface LookupApi<S extends Schema.Any, Root = unknown> {
  /**
   * The entity's target in `relation`: its parent for a hierarchy
   * (`lookup.related(id, ChildOf)`), the one it points at otherwise. Fails
   * with `MissingEntity` when the entity is gone and `MissingRelation` when it
   * has no target. For every entity of a query, select
   * `Game.Query.readRelation(R)` instead.
   */
  related<R extends Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Any>, const E>(
    entityId: Entity.IdArg<S, Root, E>,
    relation: R
  ): Result.Result<Entity.EntityId<S, Root>, Relation.Relation.LookupError>
  /**
   * The entities whose target in `relation` is this one: a hierarchy parent's
   * children in stored order, everyone targeting it otherwise. An entity with
   * none gives an empty list. To read the children through a query, use the
   * query handle's `children`; for every entity of a query, select
   * `Game.Query.readRelated(R)`.
   */
  relatedSources<R extends Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Any>, const E>(
    entityId: Entity.IdArg<S, Root, E>,
    relation: R
  ): Result.Result<ReadonlyArray<Entity.EntityId<S, Root>>, Relation.Relation.MissingEntityError>
  /**
   * The entity's hierarchy ancestors, nearest first: its parent, the
   * parent's parent, up to the root. Use {@link root} for the last one alone
   * and {@link related} for the first.
   */
  ancestors<R extends Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.IdArg<S, Root, E>,
    relation: R
  ): Result.Result<ReadonlyArray<Entity.EntityId<S, Root>>, Relation.Relation.MissingEntityError>
  /**
   * Every hierarchy descendant's id, in `options.order` (depth-first by
   * default). The query handle's `descendants` returns only the ones that
   * match that query, ready to read; {@link relatedSources} gives the direct
   * children alone.
   */
  descendants<R extends Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.IdArg<S, Root, E>,
    relation: R,
    options?: {
      readonly order?: "breadth" | "depth"
    }
  ): Result.Result<ReadonlyArray<Entity.EntityId<S, Root>>, Relation.Relation.MissingEntityError>
  /**
   * The top of the entity's hierarchy: the ancestor with no parent, or the
   * entity itself when it has none. {@link ancestors} gives the whole path.
   */
  root<R extends Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.IdArg<S, Root, E>,
    relation: R
  ): Result.Result<Entity.EntityId<S, Root>, Relation.Relation.MissingEntityError>
}

/** Bound {@link LookupApi} for a game with a `RootToken` (omits `SchemaDefinition` from errors). */
export interface LookupApiFor<Root, Relations extends Relation.Relation.Any = never> {
  related<R extends Relations, const E>(
    entityId: Entity.RootIdArg<Root, E>,
    relation: R
  ): Result.Result<Entity.RootEntityId<Root>, Relation.Relation.LookupError>
  relatedSources<R extends Relations, const E>(
    entityId: Entity.RootIdArg<Root, E>,
    relation: R
  ): Result.Result<ReadonlyArray<Entity.RootEntityId<Root>>, Relation.Relation.MissingEntityError>
  ancestors<R extends Extract<Relations, Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.RootIdArg<Root, E>,
    relation: R
  ): Result.Result<ReadonlyArray<Entity.RootEntityId<Root>>, Relation.Relation.MissingEntityError>
  descendants<R extends Extract<Relations, Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.RootIdArg<Root, E>,
    relation: R,
    options?: {
      readonly order?: "breadth" | "depth"
    }
  ): Result.Result<ReadonlyArray<Entity.RootEntityId<Root>>, Relation.Relation.MissingEntityError>
  root<R extends Extract<Relations, Relation.Relation.Hierarchy>, const E>(
    entityId: Entity.RootIdArg<Root, E>,
    relation: R
  ): Result.Result<Entity.RootEntityId<Root>, Relation.Relation.MissingEntityError>
}

/**
 * Compact ordering metadata carried by each system for schedule validation.
 *
 * This keeps schedule-level type computation focused on the small ordering
 * surface instead of repeatedly expanding the full system spec.
 */
export interface SystemOrderingSpec {
  /**
   * Identity of this system value. Every `Game.System(...)` call gets its own
   * key, so two systems may share a display name without colliding.
   */
  readonly key: symbol
  readonly name: string
}

/**
 * An explicit system specification.
 *
 * This is the central user-facing abstraction: all ECS access, service
 * dependencies, and stateful capabilities are declared here up front.
 */
export interface SystemAccessInput {
  readonly queries?: Record<string, Query.Any<any>>
  readonly resources?: Record<string, ResourceAccess>
  readonly events?: Record<string, EventAccess>
  readonly services?: Record<string, ServiceRead<Descriptor<"service", string, any>>>
  readonly machines?: Record<string, Machine.MachineRead | Machine.MachineUpdate>
  readonly nextMachines?: Record<string, Machine.NextMachineWrite>
  readonly transitionEvents?: Record<string, Machine.TransitionEventRead>
  readonly removed?: Record<string, RemovedRead<Descriptor<"component", string, any>>>
  readonly despawned?: Record<string, DespawnedRead>
  readonly relationFailures?: Record<string, RelationFailureRead<Relation.Relation.Any>>
  /** Edges dropped because their target despawned: `Game.System.readDroppedRelations(R)`. */
  readonly droppedRelations?: Record<string, DroppedRelationRead<Relation.Relation.Any>>
  /**
   * The commands the system may queue: `Game.System.commands(...)` with
   * `spawns`, `inserts`, `removes`, `despawns`, `despawnsScope`, and
   * `relates` permissions. Without it the system has no `commands`.
   */
  readonly commands?: CommandAccess.Any
  /**
   * Run conditions that skip the system: it runs while all of them hold, and
   * while one fails, the system does not run and the events, transition
   * events, relation failures, and dropped relations published
   * meanwhile are dropped for it. Use it for a mode change after which those
   * messages are stale (menu, game over); use `pauseWhile` instead for a freeze
   * whose messages stay valid. `Schedule.when(...)` adds conditions to a whole
   * group.
   *
   * Four gating forms, one rule: `when` drops the events published while
   * gated (the system resumes on fresh messages), `pauseWhile` keeps them (the
   * system resumes and reads the backlog). `when` names the conditions under
   * which the system runs, `pauseWhile` the ones under which it pauses:
   * `{ when: [playing], pauseWhile: [frozen] }` runs when playing and pauses
   * while frozen. Put them on one system's spec, or on a group with
   * `Schedule.when(...)` / `Schedule.pauseWhile(...)`.
   */
  readonly when?: ReadonlyArray<Machine.Condition>
  /**
   * Conditions that pause the system instead of skipping it: while any one
   * holds, the system does not run but keeps its place in every event stream
   * it reads, so it sees what was published meanwhile once it runs again.
   * `pauseWhile: [frozen, cutscene]` pauses during either; this is the
   * opposite polarity of `when`, which lists the conditions to run under.
   * Use it for a freeze whose events stay valid (hit-stop, a pause menu);
   * use `when` for a mode change, after which they are stale. Checked after
   * `when`. `Schedule.pauseWhile(...)` adds them to a whole group.
   */
  readonly pauseWhile?: ReadonlyArray<Machine.Condition>
  readonly transitions?: Record<string, Machine.TransitionRead>
  /**
   * Scratch state owned by the system: a broad-phase grid, a path cache, a
   * reused buffer. The factory runs on first encounter in each runtime,
   * even if a gate skips that run, and again before a successful `restore`.
   * Return fresh state using synchronous allocation without side effects.
   * The value is passed to every run as `local`. It is not
   * world data: it is not rolled back when the system fails, not saved in
   * snapshots, and not visible to other systems. A system and its gated
   * copies (`Schedule.when`, `Schedule.pauseWhile`) share one value. Mode
   * changes do not reset it. Rebuild scratch buffers from current world
   * data each run; keep timers, RNG state, and gameplay progress in resources.
   * Values needing cleanup belong in host-managed services.
   */
  readonly local?: () => unknown
}

/**
 * Reusable access fragment. Use `satisfies System.SystemAccessSpec` to check
 * shared `queries`, `resources`, `services`, and other slices before spreading
 * them into `Game.System(...)`.
 */
export type SystemAccessSpec = SystemAccessInput

/** Rejects unknown system access categories, and redundant resource and event slots, at a bound constructor. */
export type ExactAccess<Access extends SystemAccessInput> = Access & {
  readonly [Key in Exclude<keyof Access, keyof SystemAccessInput>]: UnknownCategory<Key>
} & RedundantSlotsFix<Access, "resources", "read"> & RedundantSlotsFix<Access, "events", never> & RedundantSlotsFix<Access, "machines", "read">

/**
 * The message for a spec key that is not an access category. Kept in step with `SystemAccessInput` by a type test.
 * `pauseWhen` gets its own: `pauseWhile` lists the conditions that pause, so a condition written for `when` is inverted.
 */
type UnknownCategory<Key extends PropertyKey> = Key extends "pauseWhen"
  ? "pauseWhen is not a system spec key: use pauseWhile, which takes the conditions that pause the system, not the ones it runs under: pauseWhile: [frozen], or pauseWhile: [Game.Condition.not(playing)]"
  : `${Key & string} is not a system spec key: use queries, resources, events, services, machines, nextMachines, transitionEvents, removed, despawned, relationFailures, droppedRelations, commands, when, pauseWhile, transitions, or local`

type SlotOf<A> =
  A extends { readonly mode: string; readonly descriptor: { readonly name: string } } ? readonly [A["mode"], A["descriptor"]["name"]]
  : A extends { readonly mode: string; readonly machine: { readonly name: string } } ? readonly [A["mode"], A["machine"]["name"]]
  : never

/**
 * Slots of `Record` that repeat another slot: the same descriptor in the same
 * mode, or in `ReadMode` next to any other slot of it (a write or changed
 * view already reads).
 */
type RedundantSlots<Record, ReadMode extends string> = {
  readonly [K in keyof Record]: [Exclude<keyof Record, K>] extends [never]
    ? never
    : SlotOf<Record[K]> extends readonly [infer Mode, infer Name]
      ? [Extract<SlotOf<Record[Exclude<keyof Record, K>]>, readonly [Mode extends ReadMode ? string : Mode, Name]>] extends [never] ? never : K
      : never
}[keyof Record]

type RedundantSlotsFix<Access, Category extends "resources" | "events" | "machines", ReadMode extends string> =
  Category extends keyof Access
    ? RedundantSlots<NonNullable<Access[Category]>, ReadMode> extends infer Redundant extends PropertyKey
      ? [Redundant] extends [never]
        ? unknown
        : {
          readonly [C in Category]: {
            readonly [K in Redundant]: {
              readonly __fixSystem__: Category extends "machines"
                ? `${K & string} repeats a machine another slot of this system declares: keep one slot (an update view reads too)`
                : `${K & string} repeats ${Category extends "resources" ? "a resource" : "an event"} another slot of this system declares: keep one slot (a write or changed view reads too)`
            }
          }
        }
      : unknown
    : unknown

type AccessField<
  Access,
  Key extends PropertyKey,
  Fallback
> = Key extends keyof Access ? NonNullable<Access[Key]> : Fallback

// Unlike access maps, an absent factory produces an absent callback value.
// Preserve optional factories and distribute over conditional access fragments.
type LocalFactory<Access> = Access extends unknown
  ? "local" extends keyof Access ? Access["local"] : undefined
  : never

/**
 * The exact access declaration normalized once at the system boundary.
 *
 * `Access` is the only inferred structure. Schedules and runtimes never
 * reconstruct it; they consume the small requirement union cached on the
 * resulting system value.
 */
export type SystemSpec<
  S extends Schema.Any,
  Access extends SystemAccessInput = SystemAccessInput,
  Root = unknown
> = {
  readonly queries: AccessField<Access, "queries", {}>
  readonly resources: AccessField<Access, "resources", {}>
  readonly events: AccessField<Access, "events", {}>
  readonly services: AccessField<Access, "services", {}>
  readonly machines: AccessField<Access, "machines", {}>
  readonly nextMachines: AccessField<Access, "nextMachines", {}>
  readonly transitionEvents: AccessField<Access, "transitionEvents", {}>
  readonly removed: AccessField<Access, "removed", {}>
  readonly despawned: AccessField<Access, "despawned", {}>
  readonly relationFailures: AccessField<Access, "relationFailures", {}>
  readonly droppedRelations: AccessField<Access, "droppedRelations", {}>
  readonly when: AccessField<Access, "when", readonly []>
  readonly pauseWhile: AccessField<Access, "pauseWhile", readonly []>
  readonly transitions: AccessField<Access, "transitions", {}>
  readonly local: LocalFactory<Access>
  readonly commands: "commands" extends keyof Access ? NonNullable<Access["commands"]> : undefined
  readonly schema: S
  readonly __schemaRoot: Root
}

/**
 * Internal helper representing any fully-defined system spec shape.
 */
export type AnySystemSpec = SystemSpec<any, any, any>

type ResourceContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["resources"]]:
    Spec["resources"][K] extends ResourceRead<infer D> ? ResourceReadView<Descriptor.Value<D>>
    : Spec["resources"][K] extends ResourceChanged<infer D> ? ResourceChangedView<Descriptor.Value<D>>
    : Spec["resources"][K] extends ResourceWrite<infer D> ? ResourceWriteView<D>
    : never
}

/**
 * Derives the event view context from a system spec.
 */
type EventContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["events"]]:
    Spec["events"][K] extends EventRead<infer D> ? EventReadView<Descriptor.Value<D>>
    : Spec["events"][K] extends EventWrite<infer D> ? EventWriteView<Descriptor.Value<D>>
    : never
}

/**
 * Derives the service environment from a system spec.
 */
type ServiceContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["services"]]:
    Spec["services"][K] extends ServiceRead<infer D, infer Consumed>
      ? ServiceView<Descriptor.Value<D>, Descriptor.Name<D>, Consumed>
      : never
}

/**
 * Derives the committed-machine view context from a system spec.
 */
type MachineContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["machines"]]:
    Spec["machines"][K] extends Machine.MachineUpdate<infer M> ? MachineUpdateView<M>
    : Spec["machines"][K] extends Machine.MachineRead<infer M> ? MachineReadView<M>
    : never
}

/**
 * Derives the next-machine write context from a system spec.
 */
type NextMachineContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["nextMachines"]]:
    Spec["nextMachines"][K] extends Machine.NextMachineWrite<infer M> ? NextMachineWriteView<M> : never
}

/**
 * Derives the transition-event view context from a system spec.
 */
type TransitionEventContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["transitionEvents"]]:
    Spec["transitionEvents"][K] extends Machine.TransitionEventRead<infer M> ? TransitionEventReadView<M> : never
}

type RemovedContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["removed"]]:
    Spec["removed"][K] extends RemovedRead<any>
      ? RemovedReadView<[Spec["__schemaRoot"]] extends [RootToken] ? Schema.Any : Spec["schema"], Spec["__schemaRoot"]>
      : never
}

type DespawnedContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["despawned"]]:
    Spec["despawned"][K] extends DespawnedRead
      ? DespawnedReadView<[Spec["__schemaRoot"]] extends [RootToken] ? Schema.Any : Spec["schema"], Spec["__schemaRoot"]>
      : never
}

type RelationFailureContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["relationFailures"]]:
    Spec["relationFailures"][K] extends RelationFailureRead<infer R>
      ? RelationFailureReadView<R, Spec["schema"], Spec["__schemaRoot"]>
      : never
}

type DroppedRelationContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["droppedRelations"]]:
    Spec["droppedRelations"][K] extends DroppedRelationRead<infer R>
      ? DroppedRelationReadView<R, Spec["schema"], Spec["__schemaRoot"]>
      : never
}

/**
 * Derives the transition view context from a system spec.
 */
type TransitionContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["transitions"]]:
    Spec["transitions"][K] extends Machine.TransitionRead<infer M> ? TransitionReadView<M> : never
}

type SchemaRelations<S extends Schema.Any> = Extract<Schema.Relations<S>[keyof Schema.Relations<S>], Relation.Relation.Any>
type SchemaHierarchies<S extends Schema.Any> = Extract<SchemaRelations<S>, Relation.Relation.Hierarchy>

/**
 * Derives the query handle context from a system spec.
 */
type QueryContext<Spec extends AnySystemSpec> = {
  readonly [K in keyof Spec["queries"]]: QueryHandle<Spec["schema"], Spec["queries"][K]>
}

/** The value of the system's `local` factory, or `undefined` when it declares none. */
type LocalValue<Factory> = Factory extends () => infer Local ? Local : undefined
type LocalContext<Spec extends AnySystemSpec> = LocalValue<Spec["local"]>

type CommandsContext<Spec extends AnySystemSpec> =
  Spec["commands"] extends CommandAccess<infer Spawns, infer Inserts, infer Removes, infer Despawns, infer Scopes, infer Relates>
    ? CommandsApi<Spec["schema"], Spec["__schemaRoot"], Spawns, Inserts, Removes, Despawns, Scopes, Relates>
    : NotDeclared

/**
 * The implementation context derived from a system spec.
 *
 * Instead of inferring from callback parameters, the library computes this
 * context from the declared spec so the runtime and types stay in sync.
 */
export interface SystemContext<Spec extends AnySystemSpec> {
  readonly queries: QueryContext<Spec>
  readonly lookup: [Spec["__schemaRoot"]] extends [RootToken]
    ? LookupApiFor<Spec["__schemaRoot"], SchemaRelations<Spec["schema"]>>
    : LookupApi<Spec["schema"], Spec["__schemaRoot"]>
  readonly resources: ResourceContext<Spec>
  readonly events: EventContext<Spec>
  readonly machines: MachineContext<Spec>
  readonly nextMachines: NextMachineContext<Spec>
  readonly transitionEvents: TransitionEventContext<Spec>
  readonly removed: RemovedContext<Spec>
  readonly despawned: DespawnedContext<Spec>
  readonly relationFailures: RelationFailureContext<Spec>
  readonly droppedRelations: DroppedRelationContext<Spec>
  readonly transitions: TransitionContext<Spec>
  readonly services: ServiceContext<Spec>
  /** The commands the spec declares (`commands: Game.System.commands(...)`). */
  readonly commands: CommandsContext<Spec>
  /** The system's own scratch state (see `local` in the spec); `undefined` when it declares none. */
  readonly local: LocalContext<Spec>
}

type DescriptorFromAccess<Access> =
  Access extends { readonly descriptor: infer D extends Requirement.Requirement } ? D : never

type DescriptorNeedsFromRecord<RecordValue> =
  RecordValue extends Record<string, unknown>
    ? DescriptorFromAccess<RecordValue[keyof RecordValue]>
    : never

/** The flat nominal requirement union derived from one exact system spec. */
export type SystemNeeds<Spec extends AnySystemSpec> =
  | DescriptorNeedsFromRecord<Spec["services"]>
  | DescriptorNeedsFromRecord<Spec["resources"]>
  | Machine.MachineNeedsFromRecord<Spec["machines"]>
  | Machine.MachineNeedsFromRecord<Spec["nextMachines"]>
  | Machine.MachineNeedsFromRecord<Spec["transitionEvents"]>
  | Machine.MachineNeedsFromRecord<Spec["transitions"]>
  | Machine.ConditionNeedsFromConditions<Spec["when"]>
  | Machine.ConditionNeedsFromConditions<Spec["pauseWhile"]>

type AccessRecordValue<Access, Key extends PropertyKey> =
  Key extends keyof Access
    ? NonNullable<Access[Key]> extends infer RecordValue extends Record<string, unknown>
      ? RecordValue[keyof RecordValue]
      : never
    : never

type RequirementFromAccessValue<Value> =
  Value extends { readonly descriptor: infer D extends Requirement.Requirement } ? D
  : Value extends { readonly machine: infer M extends Machine.StateMachine.Any } ? M
  : never

/** Derives requirements directly from the constructor's inferred access object. */
export type SystemAccessNeeds<Access extends SystemAccessInput> =
  | RequirementFromAccessValue<AccessRecordValue<Access,
      | "services"
      | "resources"
      | "machines"
      | "nextMachines"
      | "transitionEvents"
      | "transitions">>
  | ("when" extends keyof Access
      ? NonNullable<Access["when"]> extends ReadonlyArray<Machine.Condition>
        ? Machine.ConditionNeedsFromConditions<NonNullable<Access["when"]>>
        : never
      : never)
  | ("pauseWhile" extends keyof Access
      ? NonNullable<Access["pauseWhile"]> extends ReadonlyArray<Machine.Condition>
        ? Machine.ConditionNeedsFromConditions<NonNullable<Access["pauseWhile"]>>
        : never
      : never)

/** One expected failure returned by a named system. */
export interface SystemFailure<
  out Name extends string = string,
  out Error = unknown
> {
  readonly kind: "SystemFailure"
  readonly system: Name
  readonly error: Error
}

/** A system with spawn permission ran out of exact entity identifiers. */
export interface EntityIdExhausted {
  readonly _tag: "EntityIdExhausted"
}

/** Extracts the normalized failure carried by one system definition. */
export type FailureOf<Value> =
  Value extends SystemDefinition<any, infer Error, any, infer Name, any>
    ? [Error] extends [never] ? never : SystemFailure<Name, Error>
    : never

/**
 * A fully defined system value ready to be placed into a schedule.
 */
export interface SystemDefinition<
  Spec extends AnySystemSpec,
  out E = never,
  out Root = unknown,
  out Name extends string = string,
  out Needs extends Requirement.Requirement = Requirement.Requirement
> {
  /**
   * Human-readable declaration name used to derive the internal typed label.
   */
  readonly name: Name
  /**
   * The explicit static description of the system.
   */
  readonly spec: Spec
  /**
   * Cached static runtime requirements for this system.
   *
   * Carrying this directly on the value avoids having later schedule-level
   * type folds re-infer the full spec repeatedly, which keeps the bound API
   * both stricter and cheaper for the compiler.
   */
  readonly requirements: ReadonlyArray<Needs>
  /**
   * Hidden schema-root brand used by schema-bound APIs.
   */
  readonly __schemaRoot: Root
  /**
   * Compact schedule-ordering view derived from the system spec once.
   */
  readonly ordering: SystemOrderingSpec
  /**
   * The executable implementation of the system.
   */
  readonly run: SystemRun<Spec, E>
  /**
   * The system this one is a gated copy of, made by `Schedule.when(...)`:
   * the same system with extra run conditions. The runtime keys per-system
   * state (change detection, event cursors) by the original, so a system and
   * its gated copies are one reader.
   */
  readonly base?: SystemDefinition<any, any, any, any, any> | undefined
}

/**
 * A system implementation.
 *
 * Return nothing for a system that cannot fail. Return
 * `Result.failure(error)` for an expected failure: the system's ECS writes
 * are rolled back, its commands and events are dropped, and the tick stops
 * with a typed `SystemFailure` whose `error` is inferred from every
 * `Result.failure(...)` the body returns. A returned success
 * (`Result.success(...)`) behaves like returning nothing. Exceptions are
 * defects, not failures: they roll back the same way and are rethrown.
 *
 * @example
 * ```ts
 * const Spend = Game.System("Game/Spend", {
 *   resources: { gold: Game.System.writeResource(Gold) }
 * }, ({ resources }) => {
 *   if (resources.gold.get() < 10) return Result.failure("NotEnoughGold" as const)
 *   resources.gold.update((gold) => gold - 10)
 * })
 * ```
 */
export type SystemRun<Spec extends AnySystemSpec, E = never> =
  (context: SystemContext<Spec>) => Result.Result<unknown, E> | void

/**
 * The fix a system body's return type names when it is neither nothing nor
 * a `Result`: an expression body (`({ commands }) => commands.spawn(draft)`)
 * or an `async` body. `Game.System` checks the body's return type against
 * `Result.Result<unknown, unknown> | void | { readonly __fixSystem__: SystemReturnFix }`.
 */
export type SystemReturnFix = "a system returns nothing or Result.failure(...), and runs synchronously: wrap an expression body in braces, and drop async"

/** The failure type of a system body that returns `R`: the union of the errors of every `Result.failure(...)` it returns. */
export type BodyFailure<R> = R extends Result.Failure<infer E> ? E : never

/** The failures carried by a declaration, including its command permissions. */
export type DeclaredFailure<Access, R> = BodyFailure<R> | (
  Access extends { readonly commands: CommandAccess<infer Spawns, any, any, any, any, any> }
    ? [Spawns] extends [never] ? never : EntityIdExhausted
    : never
)

/**
 * The body `Game.System(...)` takes: a {@link SystemRun} whose whole return
 * type `R` is inferred, so a body returning failures of different shapes
 * (`"NotEnoughGold"` in one branch, `{ _tag: "OutOfStock" }` in another)
 * fails with their union ({@link BodyFailure}).
 */
export type SystemBody<Spec extends AnySystemSpec, R = void> =
  (context: SystemContext<Spec>) => R

const requirementValuesFromRecord = (
  record: Record<string, unknown> | undefined
): ReadonlyArray<Requirement.RequirementValue> => {
  if (!record) return []
  const requirements: Array<Requirement.RequirementValue> = []
  for (const access of Object.values(record)) {
    if (typeof access !== "object" || access === null) continue
    if ("descriptor" in access) {
      requirements.push(access.descriptor as Requirement.RequirementValue)
    } else if ("machine" in access) {
      requirements.push(access.machine as Requirement.RequirementValue)
    }
  }
  return requirements
}

const requirementValuesFromCondition = (
  condition: Machine.Condition
): ReadonlyArray<Requirement.RequirementValue> => condition.requirements

const collectSystemRequirements = (
  spec: Omit<SystemAccessInput, "local">
): ReadonlyArray<Requirement.RequirementValue> => Requirement.collect([
  ...requirementValuesFromRecord(spec.services),
  ...requirementValuesFromRecord(spec.resources),
  ...requirementValuesFromRecord(spec.machines),
  ...requirementValuesFromRecord(spec.nextMachines),
  ...requirementValuesFromRecord(spec.transitionEvents),
  ...requirementValuesFromRecord(spec.transitions),
  ...(spec.when ?? []).flatMap(requirementValuesFromCondition),
  ...(spec.pauseWhile ?? []).flatMap(requirementValuesFromCondition)
])

/**
 * Defines a system from an explicit spec and a typed implementation.
 *
 * This is the public entrypoint for authoring systems. The implementation only
 * receives the capabilities declared in the spec; return
 * `Result.failure(error)` for an expected failure (see {@link SystemRun}).
 *
 * Game code uses `Game.System(name, spec, run)`, which takes the schema
 * from the bound game; this unbound form reads it from `spec.schema`.
 *
 * @example
 * ```ts
 * const CountEnemies = Game.System("Game/CountEnemies", {
 *   queries: {
 *     enemies: Game.Query({
 *       selection: {
 *         enemy: Game.Query.read(Enemy)
 *       }
 *     })
 *   },
 *   resources: {
 *     total: Game.System.writeResource(EnemyCount)
 *   }
 * }, ({ queries, resources }) => {
 *   resources.total.set(queries.enemies.count())
 * })
 * ```
 */
export function System<
  const Access extends SystemAccessInput & { readonly schema: Schema.Any },
  R extends Result.Result<unknown, unknown> | void | { readonly __fixSystem__: SystemReturnFix; readonly __never__: never } = void,
  Root = unknown,
  const Name extends string = string
>(
  name: Name,
  spec: Access & {
    readonly [Key in Exclude<keyof Access, keyof SystemAccessInput | "schema">]: UnknownCategory<Key>
  },
  run: SystemBody<SystemSpec<Access["schema"], Access, Root>, R>
): SystemDefinition<SystemSpec<Access["schema"], Access, Root>, DeclaredFailure<Access, R>, Root, Name, SystemAccessNeeds<Access>>

export function System(
  name: string,
  spec: { readonly schema: Schema.Any } & SystemAccessInput,
  run: SystemBody<any, unknown>
): SystemDefinition<any, any, any, any, any> {
  type Spec = SystemSpec<Schema.Any>

  const normalizedSpec = {
    schema: spec.schema,
    queries: spec.queries ?? {},
    resources: spec.resources ?? {},
    events: spec.events ?? {},
    services: spec.services ?? {},
    machines: spec.machines ?? {},
    nextMachines: spec.nextMachines ?? {},
    transitionEvents: spec.transitionEvents ?? {},
    removed: spec.removed ?? {},
    despawned: spec.despawned ?? {},
    relationFailures: spec.relationFailures ?? {},
    droppedRelations: spec.droppedRelations ?? {},
    when: spec.when ?? [],
    pauseWhile: spec.pauseWhile ?? [],
    transitions: spec.transitions ?? {},
    local: spec.local,
    commands: spec.commands,
    __schemaRoot: undefined
  } as Spec

  return {
    name,
    requirements: collectSystemRequirements(normalizedSpec),
    __schemaRoot: undefined,
    ordering: {
      key: Symbol(name),
      name
    },
    spec: normalizedSpec,
    run
  } as SystemDefinition<any, any, any, any, any>
}
