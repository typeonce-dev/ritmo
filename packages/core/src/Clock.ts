/**
 * Simulation time: a fixed step, a clock resource the schedule advances, and
 * durations in whole steps.
 *
 * - `Clock.hz(60)` is the step (`dt = 1/60`). The host loop and the clock
 *   share it: `FixedLoop.start({ step, ... })`.
 * - `Clock.resource(name, step)` is the resource holding the time
 *   (`{ step, hz, dt }`), and `Clock.start(step)` its first value.
 * - `Clock.system(Game, { name, resource, hold })` advances it every tick:
 *   `step + 1` and `dt = 1/hz`, or `dt = 0` while a `hold` condition passes.
 * - `Clock.duration(step, 0.5)` is a span in whole steps; `Clock.every(t, d)`
 *   is true on the step each period begins after the start (steps `d`,
 *   `2d`, ...); `Clock.elapsed(t)` is exact.
 * - `Clock.deadline(t, d)` is the step a duration ends on, stored in a
 *   component or resource for a cooldown or timer; `Clock.reached(t, ready)`
 *   checks it each tick.
 *
 * Time is counted in steps, never accumulated in floating point: elapsed
 * seconds are `step / hz`, and a timer is a deadline, not a float counted
 * down by `dt`.
 *
 * @example
 * ```ts
 * const step = Clock.hz(60)
 * const Time = Clock.resource("Game/Time", step)
 * const Root = Schema.defineRoot("Game")
 * const Game = Schema.bind(Schema.fragment({ resources: { Time } }), Root)
 * const Pause = Machine.make(Game, "Game/Pause", { Running: {}, Paused: {} })
 * const AdvanceTime = Clock.system(Game, { name: "Game/AdvanceTime", resource: Time, hold: [Condition.inState(Pause, "Paused")] })
 * // The clock resource is validated, so `make` returns a Result to check.
 * const runtime = Game.Runtime.make({
 *   services: Game.Runtime.services(),
 *   resources: { Time: Clock.start(step) },
 *   machines: Game.Runtime.machines(Game.Runtime.machine(Pause, { _tag: "Running" }))
 * })
 * if (runtime.ok) runtime.value.tick(Game.Schedule(AdvanceTime))
 * ```
 *
 * @module Clock
 * @docGroup runtime
 */
import * as ConditionModule from "./Condition.ts"
import type { Descriptor } from "./Descriptor.ts"
import * as DescriptorModule from "./Descriptor.ts"
import type { Condition, ConditionNeeds, NotCondition, OrCondition } from "./internal/modules/Machine.ts"
import * as Result from "./Result.ts"
import { standard } from "./internal/schema.ts"
import type * as Schedule from "./internal/modules/Schedule.ts"
import type { Schema } from "./Schema.ts"
import type * as System from "./internal/modules/System.ts"

// ── The step ────────────────────────────────────────────────────────────

declare const stepBrand: unique symbol
declare const durationBrand: unique symbol
declare const resourceBrand: unique symbol
type IsUnion<T, Whole = T> = T extends Whole ? [Whole] extends [T] ? false : true : never

/** A fixed step: `hz` steps per second, `dt = 1 / hz` seconds each. */
export interface Step<Hz extends number = number> {
  readonly [stepBrand]: Hz
  readonly kind: "ClockStep"
  readonly hz: Hz
  readonly dt: number
}

type HzMessage = "Clock.hz needs a positive whole number of steps per second"

/** `N` when it is a literal positive whole number; otherwise the message naming what is wrong. */
export type ValidHz<N extends number> =
  number extends N ? "Clock.hz needs a literal"
  : true extends IsUnion<N> ? "Clock.hz needs one literal rate"
  : `${N}` extends `-${string}` | `${string}.${string}` | `${string}e${string}` | "0" ? HzMessage
  : AtLeast<Trimmed<Reversed<`${N}`>>, Reversed<"9007199254740992">> extends true ? HzMessage
  : N

/** Why a dynamic rate given to {@link hzRaw} is not a valid fixed step. */
export interface InvalidHz {
  readonly _tag: "InvalidHz"
  readonly hz: number
}

/**
 * The step of `hz` steps per second. Accepts a positive whole literal
 * (`Clock.hz(60)`); anything else is a compile error. For a dynamic
 * rate loaded from config or a replay, use {@link hzRaw}.
 */
export const hz = <const N extends number>(hz: ValidHz<N>): Step<N> => {
  const value = hz as number
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Clock.hz needs a positive whole number of steps per second, got ${value}`)
  return { kind: "ClockStep", hz: value as N, dt: 1 / value } as Step<N>
}

/**
 * Validates a dynamic step rate at runtime, returning a `Result` instead of
 * requiring a literal type or throwing. Use {@link hz} for compile-time
 * constant rates (`Clock.hz(60)`).
 */
export const hzRaw = (value: number): Result.Result<Step, InvalidHz> => {
  if (!Number.isSafeInteger(value) || value <= 0) return Result.failure({ _tag: "InvalidHz", hz: value })
  return Result.success({ kind: "ClockStep", hz: value, dt: 1 / value } as Step)
}

// ── The time value and its resource ─────────────────────────────────────

/** The clock: steps advanced since the start, the rate, and this tick's seconds. */
export interface Time<Hz extends number = number> {
  /** Steps advanced since the start (held ticks do not count). */
  readonly step: number
  readonly hz: Hz
  /** Seconds this tick: `1 / hz` when the clock advanced, 0 while held. */
  readonly dt: number
}

/** The first value of a clock: step 0, nothing elapsed yet. */
export const start = <Hz extends number>(step: Step<Hz>): Time<Hz> => ({ step: 0, hz: step.hz, dt: 0 })

// A clock value of this game's rate, or the message naming what is wrong with it.
const timeOf = <Hz extends number>(step: Step<Hz>, raw: unknown): Result.Result<Time<Hz>, string> => {
  if (typeof raw !== "object" || raw === null) return Result.failure("a clock value is an object { step, hz, dt }")
  const value = raw as { readonly step?: unknown; readonly hz?: unknown; readonly dt?: unknown }
  if (value.hz !== step.hz) {
    return Result.failure(typeof value.hz === "number" ? `saved at ${value.hz} Hz, this game runs at ${step.hz} Hz` : `hz must be ${step.hz}`)
  }
  if (typeof value.step !== "number" || !Number.isSafeInteger(value.step) || value.step < 0) {
    return Result.failure("step must be a whole number of steps, 0 or more")
  }
  if (value.dt !== 0 && value.dt !== step.dt) return Result.failure(`dt must be 0 or 1/${step.hz}`)
  return Result.success({ step: value.step, hz: step.hz, dt: value.dt })
}

/** The descriptor `Clock.resource` returns: a validated resource holding `Time<Hz>`. */
export type ClockResource<Name extends string, Hz extends number> =
  DescriptorModule.ConstructedDescriptor<"resource", Name, Time<Hz>, Time<Hz>, DescriptorModule.SchemaIssues> & { readonly [resourceBrand]: Hz }

/**
 * A resource holding a clock that runs at `step`. Its schema rejects a
 * value of another rate, so restoring a save made at another step length
 * fails (`InvalidResource` naming it: "saved at 60 Hz, this game runs at
 * 120 Hz"). A game may hold several clocks under different names.
 *
 * It is a validated resource, so a runtime given its value
 * (`resources: { Time: Clock.start(step) }`) is made as a `Result`, like any
 * runtime given validated resources.
 */
export const resource = <const Name extends string, Hz extends number>(name: Name, step: Step<Hz>): DescriptorModule.Named<Name, ClockResource<Name, Hz>> =>
  DescriptorModule.ConstructedResource(
    standard<Time>((raw) => timeOf(step, raw), {
      type: "object",
      properties: {
        step: { type: "integer", minimum: 0 },
        hz: { const: step.hz },
        dt: { enum: [0, step.dt] }
      },
      required: ["step", "hz", "dt"],
      additionalProperties: false,
      description: "ritmo/Clock.Time"
    })
  )(name) as never

/** Seconds of simulation time since the start: `step / hz`, exact (no accumulated floats). */
export const elapsed = (time: Time): number => time.step / time.hz

// ── The system ──────────────────────────────────────────────────────────

type ClockAccess<R, When extends ReadonlyArray<Condition>> = {
  readonly resources: { readonly clock: System.ResourceWrite<R & Descriptor<"resource", string, any>> }
  readonly when: When
}

type ClockSystem<S extends Schema.Any, Root, R, Name extends string, When extends ReadonlyArray<Condition>> =
  Schema.BoundSystem<S, Root, System.SystemSpec<S, ClockAccess<R, When>, Root>, never, Name, System.SystemAccessNeeds<ClockAccess<R, When>>>

type HeldWhen<Hold extends ReadonlyArray<Condition>> = readonly [OrCondition<Hold, ConditionNeeds<Hold[number]>>]
type RunsWhen<Hold extends ReadonlyArray<Condition>> =
  readonly [NotCondition<OrCondition<Hold, ConditionNeeds<Hold[number]>>, ConditionNeeds<Hold[number]>>]

/** What `Clock.system` builds: the clock's two writers, in order. */
export type ClockSchedule<S extends Schema.Any, Root, R, Name extends string, Hold extends ReadonlyArray<Condition>> =
  Schedule.AnonymousScheduleBuildFor<S, readonly [
    ClockSystem<S, Root, R, `${Name}/Hold`, HeldWhen<Hold>>,
    ClockSystem<S, Root, R, Name, RunsWhen<Hold>>
  ], Root>

/**
 * Advances a clock resource every tick: while any `hold` condition passes
 * (a pause, a menu), time stands still (`dt = 0`, `every` false); otherwise
 * `step + 1` and `dt = 1 / hz`. A plugin: list it in the schedule like any
 * system, before every system that reads the time this tick.
 *
 * For time that stops while the world keeps running (gameplay frozen in
 * hit-stop while effects play on), give the game a second clock resource
 * with its own `Clock.system` and `hold`, and measure those deadlines
 * against it.
 *
 * It is two systems: `<name>/Hold` sets `dt` to 0 while held, and `<name>`
 * advances otherwise. Gating one system with `when` instead would leave the
 * last advancing tick's `dt` (and `every`) in place for the whole pause.
 */
export const system = <
  S extends Schema.Any,
  Root,
  const Name extends string,
  R extends Schema.ResourceDescriptor<S> & ClockResource<any, any>,
  const Hold extends ReadonlyArray<Condition<Root>> = readonly []
>(
  Game: Schema.Game<S, Root>,
  options: { readonly name: Name; readonly resource: R; readonly hold?: Hold }
): ClockSchedule<S, Root, R, Name, Hold> => {
  // Internally the descriptors are erased; the result type above carries the exact access.
  const Sys = Game.System as unknown as (name: string, spec: object, run: (context: { readonly resources: { readonly clock: { get: () => Time; set: (time: Time) => void } } }) => void) => unknown
  const Build = Game.Schedule as unknown as (...entries: ReadonlyArray<unknown>) => unknown
  const held = ConditionModule.or(...(options.hold ?? []))
  const write = { clock: Game.System.writeResource(options.resource) }
  const Hold = Sys(`${options.name}/Hold`, { resources: write, when: [held] }, ({ resources }) => {
    const time = resources.clock.get()
    if (time.dt !== 0) resources.clock.set({ step: time.step, hz: time.hz, dt: 0 })
  })
  const Advance = Sys(options.name, { resources: write, when: [ConditionModule.not(held)] }, ({ resources }) => {
    const time = resources.clock.get()
    resources.clock.set({ step: time.step + 1, hz: time.hz, dt: 1 / time.hz })
  })
  return Build(Hold, Advance) as ClockSchedule<S, Root, R, Name, Hold>
}

// ── Durations ───────────────────────────────────────────────────────────

/** A span of simulation time in whole steps of one clock rate. */
export interface Duration<Hz extends number = number> {
  readonly [durationBrand]: Hz
  readonly kind: "ClockDuration"
  /** The whole steps the duration spans (`cooldown.steps`), read as a field like `step.hz` and `time.step`. */
  readonly steps: number
  readonly hz: Hz
}

/** Why `durationRaw` refused a number of seconds, or `durationOfStepsRaw` a count of steps. */
export interface InvalidDuration {
  readonly _tag: "InvalidDuration"
  /** The seconds asked for (for `durationOfStepsRaw`, the count divided by the rate). */
  readonly seconds: number
  readonly message: string
}

// Type-level decimal arithmetic for literal seconds: digits as reversed tuples.
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
type Units<D extends Digit> = {
  "0": []; "1": [0]; "2": [0, 0]; "3": [0, 0, 0]; "4": [0, 0, 0, 0]; "5": [0, 0, 0, 0, 0]
  "6": [0, 0, 0, 0, 0, 0]; "7": [0, 0, 0, 0, 0, 0, 0]; "8": [0, 0, 0, 0, 0, 0, 0, 0]; "9": [0, 0, 0, 0, 0, 0, 0, 0, 0]
}[D]
type Reversed<S extends string, Out extends Array<Digit> = []> =
  S extends `${infer Head extends Digit}${infer Tail}` ? Reversed<Tail, [Head, ...Out]> : Out
type SumDigit<A extends Digit, B extends Digit, Carry extends 0 | 1> =
  `${[...Units<A>, ...Units<B>, ...(Carry extends 1 ? [0] : [])]["length"] & number}` extends infer Sum extends string
    ? Sum extends `1${infer Low extends Digit}` ? [Low, 1] : Sum extends Digit ? [Sum, 0] : never
    : never
type Add<A extends Array<Digit>, B extends Array<Digit>, Carry extends 0 | 1 = 0, Out extends Array<Digit> = []> =
  [A, B] extends [[], []] ? Carry extends 1 ? [...Out, "1"] : Out
  : SumDigit<A extends [infer X extends Digit, ...Array<Digit>] ? X : "0", B extends [infer Y extends Digit, ...Array<Digit>] ? Y : "0", Carry> extends [infer D extends Digit, infer C extends 0 | 1]
    ? Add<A extends [Digit, ...infer RA extends Array<Digit>] ? RA : [], B extends [Digit, ...infer RB extends Array<Digit>] ? RB : [], C, [...Out, D]>
    : never
type Times<A extends Array<Digit>, Count extends Array<0>, Out extends Array<Digit> = []> =
  Count extends [0, ...infer Rest extends Array<0>]
    ? Add<Out, A> extends infer Sum extends Array<Digit> ? Times<A, Rest, Sum> : never
    : Out
type Multiply<A extends Array<Digit>, B extends Array<Digit>, Shift extends Array<Digit> = [], Out extends Array<Digit> = []> =
  B extends [infer D extends Digit, ...infer Rest extends Array<Digit>]
    ? Times<A, Units<D>> extends infer Partial extends Array<Digit>
      ? Add<Out, [...Shift, ...Partial]> extends infer Sum extends Array<Digit>
        ? Multiply<A, Rest, ["0", ...Shift], Sum>
        : never
      : never
    : Out
type Trimmed<A extends Array<Digit>> = A extends [...infer Rest extends Array<Digit>, "0"] ? Trimmed<Rest> : A
/** Whether reversed `A` >= reversed `B` (both trimmed of leading zeros). */
type AtLeast<A extends Array<Digit>, B extends Array<Digit>> =
  A["length"] extends B["length"] ? MostSignificantAtLeast<A, B> : LongerThan<A, B>
/** Whether `A` has more elements than `B`. */
type LongerThan<A extends Array<unknown>, B extends Array<unknown>> =
  B extends [unknown, ...infer RB] ? A extends [unknown, ...infer RA] ? LongerThan<RA, RB> : false : A extends [] ? false : true
/** Equal lengths: compare from the most significant digit (the end of a reversed tuple). */
type MostSignificantAtLeast<A extends Array<Digit>, B extends Array<Digit>> =
  [A, B] extends [[...infer RA extends Array<Digit>, infer X extends Digit], [...infer RB extends Array<Digit>, infer Y extends Digit]]
    ? X extends Y ? MostSignificantAtLeast<RA, RB> : LongerThan<Units<X>, Units<Y>>
    : true
type ZerosAfterOne<Fraction extends string, Out extends Array<Digit> = []> =
  Fraction extends `${Digit}${infer Rest}` ? ZerosAfterOne<Rest, ["0", ...Out]> : [...Out, "1"]

/** Whether `0.Fraction` seconds at `Hz` steps per second is at least one step: `Fraction * Hz >= 10^digits`. */
type FractionReachesStep<Fraction extends string, Hz extends number> =
  AtLeast<Trimmed<Multiply<Reversed<Fraction>, Reversed<`${Hz}`>>>, ZerosAfterOne<Fraction>>

type MantissaDigits<S extends string> = S extends `${infer Whole}.${infer Fraction}` ? `${Whole}${Fraction}` : S
type ScientificFraction<Mantissa extends string, Exponent extends string, Count extends Array<0> = [0], Zeros extends string = ""> =
  `${Count["length"]}` extends Exponent ? `${Zeros}${MantissaDigits<Mantissa>}`
  : ScientificFraction<Mantissa, Exponent, [...Count, 0], `${Zeros}0`>

/** `Seconds` when it is a literal, non-negative, and at least one step at `Hz`; otherwise the message. */
export type ValidDuration<Hz extends number, Seconds extends number> =
  number extends Seconds ? "Clock.duration needs a literal number of seconds: use Clock.durationRaw for data"
  : true extends IsUnion<Seconds> ? "Clock.duration needs one literal duration: use Clock.durationRaw for data"
  : number extends Hz ? "Clock.duration needs a step built with Clock.hz(literal)"
  : `${Seconds}` extends `-${string}` ? "Clock.duration needs a non-negative number of seconds"
  : `${Seconds}` extends "0" ? `${Seconds}s is shorter than one step (1/${Hz}s)`
  : `${Seconds}` extends `${string}e+${string}` ? "a duration must fit in a safe whole number of steps"
  : `${Seconds}` extends `${infer Mantissa}e-${infer Exponent}`
    ? FractionReachesStep<ScientificFraction<Mantissa, Exponent>, Hz> extends true ? Seconds : `${Seconds}s is shorter than one step (1/${Hz}s)`
  : `${Seconds}` extends `0.${infer Fraction}`
    ? FractionReachesStep<Fraction, Hz> extends true ? Seconds : `${Seconds}s is shorter than one step (1/${Hz}s)`
    : Seconds

// The nearest whole step, half up. A product that is exactly k + 0.5 in decimals often lands just
// below it in floating point (1.025 * 60 is 61.49999...), so the half step is checked by division
// instead: `(k + 0.5) / hz` is correctly rounded, so it equals `seconds` exactly when the decimal
// `seconds` is that half step.
const nearestStep = (seconds: number, hz: number): number => {
  const below = Math.floor(seconds * hz)
  return (below + 0.5) / hz === seconds ? below + 1 : Math.round(seconds * hz)
}

const stepsOf = (hz: number, seconds: number): Result.Result<number, InvalidDuration> => {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return Result.failure({ _tag: "InvalidDuration", seconds, message: "a duration needs a finite, non-negative number of seconds" })
  }
  // Exact check first (at least one whole step), then round to the nearest whole step, half up.
  if (seconds * hz < 1 - 1e-9) {
    return Result.failure({ _tag: "InvalidDuration", seconds, message: `${seconds}s is shorter than one step (1/${hz}s)` })
  }
  const steps = Math.max(1, nearestStep(seconds, hz))
  if (!Number.isSafeInteger(steps)) return Result.failure({ _tag: "InvalidDuration", seconds, message: "a duration must fit in a safe whole number of steps" })
  return Result.success(steps)
}

/**
 * A literal number of seconds as whole steps of `step`: at least one step,
 * rounded to the nearest whole step (half up), so `Clock.duration(Clock.hz(60), 0.025)`
 * is 2 steps (1.5 rounds up). Shorter than one step is a compile error
 * ("0.001s is shorter than one step (1/60s)"). For seconds read from data,
 * use `durationRaw`; for a count of steps, `durationOfSteps`.
 */
export const duration = <Hz extends number, const Seconds extends number>(step: Step<Hz>, seconds: ValidDuration<Hz, Seconds>): Duration<Hz> => {
  const steps = stepsOf(step.hz, seconds as number)
  if (!steps.ok) throw new Error(steps.error.message)
  return { kind: "ClockDuration", steps: steps.value, hz: step.hz } as Duration<Hz>
}

/**
 * Seconds from data as whole steps of `step`, the same rules as `duration`, as a `Result`.
 * For a count of steps from data, use `durationOfStepsRaw`.
 */
export const durationRaw = <Hz extends number>(step: Step<Hz>, seconds: number): Result.Result<Duration<Hz>, InvalidDuration> => {
  const steps = stepsOf(step.hz, seconds)
  return steps.ok ? Result.success({ kind: "ClockDuration", steps: steps.value, hz: step.hz } as Duration<Hz>) : steps
}

type StepsMessage = "Clock.durationOfSteps needs a positive whole number of steps"

/** `N` when it is a literal positive whole number of steps; otherwise the message. */
export type ValidSteps<N extends number> =
  number extends N ? "Clock.durationOfSteps needs a literal count of steps: use Clock.durationOfStepsRaw for data"
  : true extends IsUnion<N> ? "Clock.durationOfSteps needs one literal count of steps: use Clock.durationOfStepsRaw for data"
  : `${N}` extends `-${string}` | `${string}.${string}` | `${string}e${string}` | "0" ? StepsMessage
  : AtLeast<Trimmed<Reversed<`${N}`>>, Reversed<"9007199254740992">> extends true ? StepsMessage
  : N

const countOf = (hz: number, steps: number): Result.Result<number, InvalidDuration> =>
  Number.isSafeInteger(steps) && steps > 0
    ? Result.success(steps)
    : Result.failure({ _tag: "InvalidDuration", seconds: steps / hz, message: `a duration needs a positive whole number of steps, got ${steps}` })

/**
 * A literal whole number of steps of `step` as a duration: `Clock.durationOfSteps(Clock.hz(60), 3)`.
 * Use it when the length is counted in steps (an animation of 3 frames, a
 * cooldown of 8 steps); use `duration` for literal seconds. A count cannot
 * round, so a literal zero, negative, or fraction is a compile error, and so
 * is a computed `number` ("Clock.durationOfSteps needs a literal count of
 * steps"): for a count read from data, use `durationOfStepsRaw`.
 */
export const durationOfSteps = <Hz extends number, const N extends number>(step: Step<Hz>, steps: ValidSteps<N>): Duration<Hz> => {
  const count = countOf(step.hz, steps as number)
  if (!count.ok) throw new Error(`Clock.durationOfSteps needs a positive whole number of steps, got ${steps}`)
  return { kind: "ClockDuration", steps: count.value, hz: step.hz } as Duration<Hz>
}

/**
 * A count of steps from data as a duration of `step`, the same rules as
 * `durationOfSteps`, as a `Result`: it fails with `InvalidDuration` for 0, a
 * negative, a fraction, or a count past `Number.MAX_SAFE_INTEGER`. For
 * seconds from data, use `durationRaw`.
 */
export const durationOfStepsRaw = <Hz extends number>(step: Step<Hz>, steps: number): Result.Result<Duration<Hz>, InvalidDuration> => {
  const count = countOf(step.hz, steps)
  return count.ok ? Result.success({ kind: "ClockDuration", steps: count.value, hz: step.hz } as Duration<Hz>) : count
}

/**
 * Whether a period of `duration` begins on this tick: the clock advanced
 * (not held) to a step that is a multiple of the period. False while held,
 * and on the first step (0), which no advance reached: the first period
 * begins at step `duration`.
 */
export const every = <Hz extends number>(time: Time<Hz>, duration: Duration<NoInfer<Hz>>): boolean =>
  time.dt > 0 && time.step % duration.steps === 0

// ── Deadlines ───────────────────────────────────────────────────────────

declare const deadlineBrand: unique symbol

/**
 * The step a duration ends on: an absolute step of one clock rate, stored as
 * a plain number. A cooldown, a respawn timer, or a buff's end is a deadline
 * kept in a component or resource and checked with `reached` (unlike a float
 * counted down by `dt` each tick, which drifts and loses meaning when the
 * step length changes).
 *
 * It is absolute rather than a count of steps left: it is written once, when
 * it is set, and stays valid through a save, a restore, and a rollback
 * without being recomputed, because the clock resource it is measured
 * against is saved and rewound with it. A held clock (`hold`) does not
 * advance, so a deadline waits through a pause.
 *
 * `Hz` exists only at the type level: a deadline of a 60 Hz clock does not
 * type-check against a 30 Hz `Time`. Make one with `deadline`, and validate a
 * saved one with `isDeadline`. An entity with nothing pending holds `null`
 * (`ready: Clock.Deadline<60> | null`), not a made-up step.
 */
export type Deadline<Hz extends number = number> = number & DeadlineBrand<Hz>

/** The type-level part of a `Deadline`: the clock rate it was made at. */
export interface DeadlineBrand<Hz extends number> {
  readonly [deadlineBrand]: Hz
}

/**
 * The step `duration` from now ends on: `time.step + duration.steps`. Store
 * it, and check it each tick with `reached`. Accepts a duration of the
 * clock's own rate.
 *
 * @example
 * ```ts
 * const cooldown = Clock.duration(step, 0.5)
 * const Fire = Game.System("Game/Fire", {
 *   queries: { armed: Game.Query({ selection: { weapon: Game.Query.write(Weapon) } }) },
 *   resources: { time: Game.System.readResource(Time) },
 *   events: { hit: Game.System.writeEvent(Hit) }
 * }, ({ queries, resources, events }) => {
 *   const time = resources.time.get()
 *   for (const { count, weapon } of queries.armed.each()) {
 *     for (let i = 0; i < count; i++) {
 *       const { ready } = weapon[i]!
 *       if (ready === null || Clock.reached(time, ready)) {
 *         events.hit.emit({ amount: 1 })
 *         weapon[i] = { ready: Clock.deadline(time, cooldown) }
 *       }
 *     }
 *   }
 * })
 * ```
 */
export const deadline = <Hz extends number>(time: Time<Hz>, duration: Duration<NoInfer<Hz>>): Deadline<Hz> =>
  (time.step + duration.steps) as Deadline<Hz>

/**
 * Whether the clock has reached `deadline`: true on its step and every step
 * after, so a deadline that passed while a system did not run (gated by
 * `when`) is still reached. Use `every` for something that repeats.
 */
export const reached = <Hz extends number>(time: Time<Hz>, deadline: Deadline<NoInfer<Hz>>): boolean =>
  time.step >= deadline

/**
 * The whole steps left until `deadline`, 0 once it is reached. For a readout
 * (a cooldown bar is `remaining(time, ready) / cooldown.steps`, seconds are
 * `remaining(time, ready) / time.hz`); to decide, use `reached`.
 */
export const remaining = <Hz extends number>(time: Time<Hz>, deadline: Deadline<NoInfer<Hz>>): number =>
  Math.max(0, deadline - time.step)

/**
 * Checks that untrusted data is a deadline of `step`'s clock: a guard to
 * build a deadline schema with the game's schema library, so a component or
 * resource that stores one validates it on restore, as `Entity.isHandle`
 * does for handles. Any whole number of steps, 0 or more, passes; the rate
 * cannot be checked at runtime, it is the type's (a save of another rate is
 * already refused by the clock resource). A deadline is a number, so it
 * needs no `"~encode"`.
 *
 * @example
 * ```ts
 * // Zod (narrow from z.int().min(0) so JSON Schema describes an integer, not `{}`)
 * const Weapon = Descriptor.ConstructedComponent(z.object({
 *   ready: z.int().min(0).refine(Clock.isDeadline(step)).meta({ description: "ritmo/Clock.Deadline" }).nullable()
 * }))("Game/Weapon")
 * ```
 *
 * ```ts
 * // Effect, through the playbook's `codec`
 * import { Schema } from "effect"
 *
 * const Deadline = Schema.Int.pipe(
 *   Schema.check(Schema.isGreaterThanOrEqualTo(0)),
 *   Schema.annotate({ description: "ritmo/Clock.Deadline" }),
 *   Schema.refine(Clock.isDeadline(step))
 * )
 * const Weapon = Descriptor.ConstructedComponent(codec(Schema.Struct({ ready: Schema.NullOr(Deadline) })))("Game/Weapon")
 * ```
 */
export const isDeadline = <Hz extends number>(_step: Step<Hz>): (raw: unknown) => raw is Deadline<Hz> =>
  (raw: unknown): raw is Deadline<Hz> => typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0
