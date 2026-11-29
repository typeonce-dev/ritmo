/**
 * Replays: the last seconds of a play session, saved as a file an agent can
 * open headless, explain with a session, and turn into an ordinary test.
 *
 * A replay is a debug artifact, not a long-term test: open it, find the bug
 * with `why` / `journal`, `extract` the few ticks that show it into a test,
 * then delete the replay. `Fuzz.run` writes one too: the shrunk input that
 * breaks an invariant, ready to become that test.
 *
 * - `recorder(runtime, options)` keeps a rolling window of one schedule's
 *   ticks: periodic world snapshots (so the window has a start), what each
 *   of the schedule's input services returned from `snapshot()` each tick
 *   (stored as changes from the previous tick), and every `runtime.send`.
 *   Time and randomness live in the world, so that is everything the
 *   simulation reads. `save(reason)` hands the file to a `Sink`. For a
 *   playtester's "save replay" button, call `recorder.save(reason)` from a
 *   key or button handler in the host.
 * - `session(make, file, { invariants })` restores the start and replays
 *   the ticks in a normal devtools `Session`; `extract` cuts a range of
 *   ticks into a small replay with its own start, for a test.
 *   `Verify.acrossEngines` replays twice and compares the checksums to find
 *   nondeterminism.
 *
 * A window that starts at tick 0, the world when the recorder started, is
 * compared with the recording's checksums. Once it rolls past tick 0 it
 * starts from a save, which does not hold what the game still had in flight
 * (events not yet read, what each `added()` / `changed()` reader had already
 * seen), so its checksums are not compared: such a replay is for reproducing
 * and inspecting a bug. `Determinism.check` verifies determinism.
 *
 * `recorder` accepts only `snapshot()` sources of plain data (input) or plain
 * data itself (rules, config) as services of the recorded schedule; anything
 * else is a compile error naming the service, because it could not be replayed.
 * Effects the simulation has on the host go out through the world (events,
 * resources) instead.
 *
 * This module calls no platform API: sinks deliver files (`memorySink`
 * here; `ReplayNodeSink` writes files in Node; `ReplayViteSink` and
 * `ReplayVitePlugin` deliver to a Vite dev server), and wall time comes
 * from the injected `hostClock`.
 *
 * @module Replay
 * @docGroup devtools
 *
 * @example
 * ```ts
 * declare const DeadAreGone: Invariant.Invariant
 * declare const makeReplaySimulation: (playback: Replay.Playback) => Replay.Target<typeof Game.schema, typeof Root>
 * declare const text: string
 * // ---cut---
 * const recorder = Replay.recorder(runtime, {
 *   schedule: simulate, name: "simulate", keep: 30, step: Clock.hz(30),
 *   sink: ReplayViteSink.make({ fetch }), hostClock: HostClock.standard,
 *   saveOn: { failure: true, invariants: [DeadAreGone] }
 * })
 *
 * // later, in Node:
 * const file = Replay.parse(JSON.parse(text))
 * const replay = file.ok ? Replay.session(makeReplaySimulation, file.value) : file
 * if (replay.ok) console.log(replay.value.play().text)
 * ```
 */
import type { Clock, HostClock } from "@typeonce/ritmo"
import type * as Debug from "@typeonce/ritmo/Debug"
import type { Descriptor } from "@typeonce/ritmo/Descriptor"
import type * as Inspector from "@typeonce/ritmo/Inspector"
import type * as Requirement from "@typeonce/ritmo/Requirement"
import * as Result from "@typeonce/ritmo/Result"
import type { ExecutableScheduleDefinition, IsPlain, Source } from "@typeonce/ritmo/Schedule"
import type { Schema } from "@typeonce/ritmo/Schema"
import type * as Snapshot from "@typeonce/ritmo/Snapshot"

import * as Format from "./Format.ts"
import type { Invariant } from "./Invariant.ts"
import { savedStart } from "./internal/replayStart.ts"
import { libraryVersion } from "./internal/version.ts"
import * as Rendered from "./Rendered.ts"
import * as Session from "./Session.ts"

type AnySchedule<S extends Schema.Any, Root> = ExecutableScheduleDefinition<S, any, Root, any, any>

/** The `@typeonce/ritmo-devtools` version written into replay files. */
export const version = libraryVersion

type ServiceNeeds<Schedule> = Extract<Requirement.Of<Schedule>, Descriptor<"service", string, any>>

type UnrecordableService<Need> =
  Need extends Descriptor<"service", infer Name, infer Value>
    ? Value extends Source<infer Data>
      ? IsPlain<Data> extends true ? never
        : `${Name}: its snapshot() returns data that is not plain (no functions, maps, or class instances), so it cannot be saved`
      : IsPlain<Value> extends true ? never
        : `${Name} is neither a snapshot() source of plain data nor plain data: give the simulation its input through a source, and its effects on the host through events or resources`
    : never

/**
 * Rejects a schedule whose services could not be replayed, naming each one.
 * Resolves to `unknown` when every service is a plain-data source or plain data.
 */
export type ValidateRecordable<Schedule> =
  [UnrecordableService<ServiceNeeds<Schedule>>] extends [never]
    ? unknown
    : { readonly __fixReplayServices__: UnrecordableService<ServiceNeeds<Schedule>> }

/** What happened in one recorded tick, beyond what the world already holds. */
export interface TickRecord {
  /** The recorder's tick number, counting the recorded schedule's ticks from 1. */
  readonly tick: number
  /** Per source service: what `snapshot()` returned this tick, in call order. Absent when it repeats the previous tick; the first tick of a saved window carries every value. */
  readonly services?: Readonly<Record<string, ReadonlyArray<unknown>>>
  /** Events the host sent since the previous recorded tick, in order. */
  readonly sent?: ReadonlyArray<{ readonly event: string; readonly value: unknown }>
}

/** A replay file (JSON). */
export interface ReplayFile {
  readonly format: "ritmo-replay"
  readonly version: 1
  /** The `@typeonce/ritmo-devtools` version that recorded it. */
  readonly library: string
  /** Hash of the schema (components, resources, events, relations, machines) from `describe()`. */
  readonly schema: string
  /** The recorded schedule's name. */
  readonly schedule: string
  /** Why it was saved, e.g. "invariant DeadAreGone broke at tick 1412". */
  readonly reason: string
  /** `hostClock.now()` when it was saved. */
  readonly savedAt: number
  /** Services that are plain data, as they were (rules, config). */
  readonly constants: Readonly<Record<string, unknown>>
  /**
   * The world at the end of tick `start.tick`; replay starts with the tick after it.
   * Tick 0 is the world when the recorder started; a later tick is a save the
   * rolling window moved to, and a replay from it does not compare checksums.
   */
  readonly start: {
    readonly tick: number
    readonly snapshot: Snapshot.WorldSnapshot
    /** Commands queued and not yet applied at that point: a snapshot does not hold them, so a replay may diverge. */
    readonly pendingCommands: number
  }
  readonly ticks: ReadonlyArray<TickRecord>
  /** Hashes of the world at the end of some ticks, to compare a replay against. */
  readonly checkpoints: ReadonlyArray<{ readonly tick: number; readonly hash: string }>
}

/** Where `save` hands a replay. */
export interface Sink {
  readonly save: (file: ReplayFile) => void
}

/** A sink that keeps replays in memory (for tests, or for a host that delivers them itself). */
export const memorySink = (): Sink & { readonly files: ReadonlyArray<ReplayFile> } => {
  const files: Array<ReplayFile> = []
  return { files, save: (file) => { files.push(file) } }
}

/** What a recorder needs from a runtime: made with `debug: { hostClock }`, with snapshots available. */
export interface Recordable<S extends Schema.Any, Root> {
  readonly debug: Debug.Handle<S, Root>
  readonly snapshot: () => Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError>
  readonly checksum: () => Result.Result<string, Snapshot.SnapshotError>
  readonly services: Readonly<Record<string, unknown>>
  readonly inspect: (inspector: never) => unknown
}

/** What `recorder` records, how much it keeps, and where and when it saves. */
export interface RecorderOptions<S extends Schema.Any, Root, Recorded extends AnySchedule<S, Root>> {
  /** The schedule to record: the one ticked once per simulation step. */
  readonly schedule: Recorded
  /** Its name in the file and in the replay's session. */
  readonly name: string
  /**
   * Seconds of play to keep. Once a run is longer, the window starts from a
   * later save, and a replay of it does not compare checksums (see `PlayResult`).
   */
  readonly keep: number
  /** The schedule's fixed step (`Clock.hz(...)`), the same the game's clock runs at. */
  readonly step: Clock.Step
  /** Seconds between world snapshots. Defaults to 5. */
  readonly every?: number
  /** Where `save` hands each replay (`memorySink`, `ReplayNodeSink`, `ReplayViteSink`). */
  readonly sink: Sink
  /**
   * Wall time, for `savedAt` (milliseconds since the epoch): sinks name
   * files from it, so pass a `HostClock.WallClock` (`HostClock.standard`, or
   * `HostClock.test()` in tests; page-relative clocks like `BrowserHostClock`
   * do not compile).
   */
  readonly hostClock: HostClock.HostClock
  /** Saves by itself: when a tick fails or throws, and when an invariant breaks (once until it holds again). */
  readonly saveOn?: {
    readonly failure?: boolean
    readonly invariants?: ReadonlyArray<Invariant>
  }
}

// A rejection is an object: the missing property's type carries the fix into the error.
type CheckedWallClock<Clock> = [Clock] extends [HostClock.WallClock] ? unknown
  : { readonly __fixHostClock__: "Replay.recorder stamps files with wall time: pass hostClock: HostClock.standard (or HostClock.test() in tests), not a page-relative clock such as BrowserHostClock" }

/** A running recorder, from `recorder`. */
export interface Recorder {
  /** Hands the current window to the sink, with `reason`, and returns it. */
  readonly save: (reason: string) => ReplayFile
  /** Ticks of the recorded schedule so far. */
  readonly ticks: () => number
  /** Stops recording and restores the services' own `snapshot`. */
  readonly stop: () => void
}

/** FNV-1a over a string, as 8 hex digits: a cheap fingerprint for schemas and encode failures. */
const fingerprint = (text: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, "0")
}

/** The schema's fingerprint: what must match for a replay to load. */
export const schemaHash = <S extends Schema.Any, Root>(debug: Debug.Handle<S, Root>): string => {
  const description = debug.describe()
  return fingerprint(JSON.stringify({
    components: description.components.map(({ name, storage }) => ({ name, storage })),
    resources: description.resources.map(({ name, storage }) => ({ name, storage })),
    events: description.events,
    relations: description.relations,
    machines: description.machines.map(({ name, states }) => ({ name, states }))
  }))
}

// The world's `runtime.checksum()`. A world that cannot be saved hashes its
// encode failure, so a replay that reaches it diverges visibly.
const worldHash = (checksum: Result.Result<string, Snapshot.SnapshotError>): string =>
  checksum.ok ? checksum.value : fingerprint(JSON.stringify(checksum.error))

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

const isSource = (value: unknown): value is Source<unknown> => isRecord(value) && typeof value["snapshot"] === "function"

/** The names of the services a schedule needs. */
const serviceNames = (schedule: { readonly requirements: ReadonlyArray<unknown> }): Array<string> =>
  schedule.requirements.flatMap((requirement) =>
    isRecord(requirement) && requirement["kind"] === "service" && typeof requirement["name"] === "string" ? [requirement["name"]] : [])

/**
 * Starts recording a runtime made with `debug: { hostClock }`. The schedule's
 * source services are wrapped on the runtime's service map (without mutating
 * the service objects themselves, so frozen sources work).
 */
export const recorder = <S extends Schema.Any, Root, const Recorded extends AnySchedule<S, Root>, Clock extends HostClock.HostClock>(
  runtime: Recordable<S, Root>,
  options: RecorderOptions<S, Root, Recorded> & ValidateRecordable<Recorded> & { readonly hostClock: Clock & CheckedWallClock<Clock> }
): Recorder => {
  const keepTicks = Math.max(1, Math.ceil(options.keep / options.step.dt))
  const everyTicks = Math.max(1, Math.round((options.every ?? 5) / options.step.dt))
  const constants: Record<string, unknown> = {}
  const restores: Array<() => void> = []
  let current: Map<string, Array<unknown>> | undefined
  const servicesMap = runtime.services as Record<string, unknown>
  for (const name of serviceNames(options.schedule)) {
    const service = servicesMap[name]
    if (!isSource(service)) {
      constants[name] = service
      continue
    }
    const own = service.snapshot
    const wrappedSnapshot = () => {
      const value = own.call(service)
      if (current !== undefined) {
        const calls = current.get(name)
        if (calls === undefined) current.set(name, [value])
        else calls.push(value)
      }
      return value
    }
    const wrappedService = new Proxy({}, {
      get(_target, prop) {
        if (prop === "snapshot") return wrappedSnapshot
        const value = Reflect.get(service, prop, service)
        return typeof value === "function" ? (value as (...args: ReadonlyArray<unknown>) => unknown).bind(service) : value
      },
      has(_target, prop) {
        return prop in service
      }
    })
    servicesMap[name] = wrappedService
    restores.push(() => {
      servicesMap[name] = service
    })
  }

  let tick = 0
  let sent: Array<{ readonly event: string; readonly value: unknown }> = []
  let ticks: Array<TickRecord> = []
  /**
   * Snapshot points still needed: the newest one at or before the window
   * start, and every later one. `at` is the runtime's change tick then, for
   * `rewind`.
   */
  let points: Array<{ readonly tick: number; readonly snapshot: Snapshot.WorldSnapshot; readonly pendingCommands: number; readonly at: number }> = []
  /** The change tick each recorded tick of the window started at, for `rewind`. */
  let starts: Array<{ readonly tick: number; readonly at: number }> = []
  let checkpoints: Array<{ readonly tick: number; readonly hash: string }> = []
  const previous = new Map<string, string>()
  const broken = new Set<string>()

  const takePoint = () => {
    const snapshot = runtime.snapshot()
    // A tick whose world a `"~encode"` rejects is no starting point; the window keeps the previous one.
    if (!snapshot.ok) return
    const dumped = runtime.debug.dump({ limit: 0 })
    points.push({ tick, snapshot: snapshot.value, pendingCommands: dumped.pendingCommands.length, at: dumped.tick })
    const checksum = runtime.checksum()
    checkpoints.push({ tick, hash: worldHash(checksum) })
    const windowStart = tick - keepTicks
    let firstNeeded = -1
    for (let index = 0; index < points.length; index++) if (points[index]!.tick <= windowStart) firstNeeded = index
    if (firstNeeded > 0) {
      points = points.slice(firstNeeded)
      const start = points[0]!.tick
      // Service values are stored only when they change, so the first kept
      // tick takes the latest values of the dropped ones it does not repeat:
      // the window must replay on its own.
      const carried: Record<string, ReadonlyArray<unknown>> = {}
      for (const record of ticks) if (record.tick <= start && record.services !== undefined) Object.assign(carried, record.services)
      ticks = ticks.filter((record) => record.tick > start)
      starts = starts.filter((entry) => entry.tick > start)
      const first = ticks[0]
      if (first !== undefined && Object.keys(carried).length > 0) {
        ticks[0] = { ...first, services: { ...carried, ...first.services } }
      }
      checkpoints = checkpoints.filter((checkpoint) => checkpoint.tick >= start)
    }
  }
  takePoint()

  /**
   * A rewind to a checkpoint at change tick `toTick` undid the recorded
   * ticks that started at or after it, and the game runs them again: forget
   * them, so the file keeps each tick's last run. The host's sends they
   * carried are still unread after the rewind, so the next tick carries
   * them. A rewind past every snapshot point starts the window again here.
   */
  const rewind = (toTick: number): void => {
    const undone = starts.findIndex((entry) => entry.at >= toTick)
    if (undone === -1) return
    const back = starts[undone]!.tick - 1
    sent = [...ticks.filter((record) => record.tick > back).flatMap((record) => record.sent ?? []), ...sent]
    tick = back
    ticks = ticks.filter((record) => record.tick <= back)
    starts = starts.slice(0, undone)
    checkpoints = checkpoints.filter((checkpoint) => checkpoint.tick <= back)
    points = points.filter((point) => point.tick <= back && point.at <= toTick)
    // Service values are stored as changes from the previous kept tick.
    previous.clear()
    for (const record of ticks) {
      for (const [name, values] of Object.entries(record.services ?? {})) previous.set(name, JSON.stringify(values))
    }
    if (points.length === 0) {
      ticks = []
      starts = []
      checkpoints = []
      previous.clear()
      takePoint()
    }
  }

  const save = (reason: string): ReplayFile => {
    const point = points[0]
    if (point === undefined) throw new Error("no tick of this run could be saved: a `~encode` rejected the world, or commands were queued (end the schedule with applyDeferred()), every time (see runtime.snapshot())")
    const start = { tick: point.tick, snapshot: point.snapshot, pendingCommands: point.pendingCommands }
    const file: ReplayFile = {
      format: "ritmo-replay",
      version: 1,
      library: libraryVersion,
      schema: schemaHash(runtime.debug),
      schedule: options.name,
      reason,
      savedAt: options.hostClock.now(),
      constants,
      start,
      ticks: ticks.filter((record) => record.tick > start.tick),
      checkpoints: checkpoints.filter((checkpoint) => checkpoint.tick >= start.tick)
    }
    options.sink.save(file)
    return file
  }

  const check = runtime.inspect as (inspector: Invariant.CheckInspector) => string | undefined
  const stopObserving = runtime.debug.observeHost((event) => {
    if (event.type === "send") {
      sent.push({ event: event.event, value: event.value })
      return
    }
    if (event.type === "failure.ignored") {
      // An unread failure is a failure nobody saw: save it like one.
      if (options.saveOn?.failure === true) save(Format.ignoredFailure(event))
      return
    }
    if (event.type === "rewind") {
      if (event.ok) rewind(event.toTick)
      return
    }
    if (!event.schedules.includes(options.schedule)) return
    if (event.type === "tick.start") {
      tick += 1
      starts.push({ tick, at: event.tick })
      current = new Map()
      return
    }
    const calls = current ?? new Map<string, Array<unknown>>()
    current = undefined
    const changed: Record<string, ReadonlyArray<unknown>> = {}
    for (const [name, values] of calls) {
      const text = JSON.stringify(values)
      if (previous.get(name) !== text) changed[name] = values
      previous.set(name, text)
    }
    ticks.push({
      tick,
      ...(Object.keys(changed).length > 0 ? { services: changed } : {}),
      ...(sent.length > 0 ? { sent } : {})
    })
    sent = []
    if (tick % everyTicks === 0) takePoint()
    if (event.outcome !== "ok" && options.saveOn?.failure === true) {
      save(`tick ${tick} ${event.outcome === "defect" ? "threw" : "failed"}: ${describeError(event.error)}`)
    }
    for (const invariant of options.saveOn?.invariants ?? []) {
      const message = check(invariant.inspector)
      if (message === undefined) {
        broken.delete(invariant.name)
      } else if (!broken.has(invariant.name)) {
        broken.add(invariant.name)
        save(`invariant ${invariant.name} broke at tick ${tick}: ${message}`)
      }
    }
  })

  return {
    save,
    ticks: () => tick,
    stop: () => {
      stopObserving()
      for (const restore of restores) restore()
    }
  }
}

const describeError = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (isRecord(error) && typeof error["system"] === "string") return `${error["system"]} returned ${JSON.stringify(error["error"])}`
  return JSON.stringify(error) ?? String(error)
}

/** Why a replay could not be opened. */
export type ReplayError =
  | { readonly _tag: "InvalidReplay"; readonly message: string }
  | { readonly _tag: "SchemaMismatch"; readonly message: "replay recorded with an older schema"; readonly recorded: string; readonly current: string }
  | { readonly _tag: "MissingSchedule"; readonly schedule: string }
  | { readonly _tag: "RestoreFailed"; readonly error: Snapshot.RestoreError }
  /** The world at the start of an extract could not be saved. */
  | { readonly _tag: "SnapshotFailed"; readonly error: Snapshot.SnapshotError }

/** Checks the shape of untrusted replay data (`JSON.parse` output). */
export const parse = (data: unknown): Result.Result<ReplayFile, ReplayError> => {
  const invalid = (message: string) => Result.failure<ReplayError>({ _tag: "InvalidReplay", message })
  if (!isRecord(data) || data["format"] !== "ritmo-replay") return invalid("not a ritmo replay (format)")
  if (data["version"] !== 1) return invalid(`unsupported replay version ${JSON.stringify(data["version"])}`)
  for (const key of ["library", "schema", "schedule", "reason"] as const) {
    if (typeof data[key] !== "string") return invalid(`${key} must be a string`)
  }
  const start = data["start"]
  if (!isRecord(start) || typeof start["tick"] !== "number" || !isRecord(start["snapshot"])) return invalid("start must hold a tick and a snapshot")
  if (!Array.isArray(data["ticks"]) || !data["ticks"].every((record) => isRecord(record) && typeof record["tick"] === "number")) return invalid("ticks must be tick records")
  if (!Array.isArray(data["checkpoints"])) return invalid("checkpoints must be a list")
  if (!isRecord(data["constants"])) return invalid("constants must be an object")
  // The snapshot itself is validated by `restore`, and service values by the systems that read them.
  return Result.success(data as unknown as ReplayFile)
}

/** What a `snapshot()` source service returns: the data a replay records and a fuzzed input generates. */
export type SourceData<Value extends Source<unknown>> = ReturnType<Value["snapshot"]>

/**
 * Rejects a source service a plain recorded source could not stand in for:
 * one declared as the whole device, with more than `snapshot()` (`rebind`,
 * `dispose`). Resolves to `unknown` for a `snapshot()`-only source.
 */
export type ValidateSource<Name extends string, Value extends Source<unknown>> =
  Source<SourceData<Value>> extends Value
    ? unknown
    : `${Name} has more than snapshot(), so a replay cannot provide it: declare the service as only its snapshot() source (InputCapture.SourceOf<typeof device> for browser input), and keep the device in the host`

/**
 * What a replay hands the game's `make` function: the recorded input, as
 * sources to provide in place of the live ones, and the recorded constants.
 */
export interface Playback {
  /**
   * A source returning, call by call, what the recorded one returned at the
   * current tick. `descriptor` is a `snapshot()`-only source service
   * (`Schedule.Source`, `InputCapture.SourceOf<...>`, `Netcode.Source`).
   */
  readonly source: <const Name extends string, Value extends Source<unknown>>(
    descriptor: Descriptor<"service", Name, Value> & ValidateSource<Name, Value>
  ) => Source<SourceData<Value>>
  /** A constant service's recorded value (`undefined` if it was not recorded). */
  readonly constant: <const Name extends string, Value>(descriptor: Descriptor<"service", Name, Value>) => Value | undefined
}

/**
 * Extracts the payloads of one event descriptor sent during a recorded tick,
 * typed by the descriptor.
 */
export const sent = <D extends Descriptor<"event", string, any>>(
  record: TickRecord,
  descriptor: D
): ReadonlyArray<Descriptor.Value<D>> =>
  (record.sent ?? [])
    .filter((entry) => entry.event === descriptor.name)
    .map((entry) => entry.value as Descriptor.Value<D>)

/**
 * What the game's `make` function returns: a fresh runtime
 * (`debug: { hostClock }`) built on the playback, the recorded schedule by
 * name, and the clock the replay session times runs with
 * (`HostClock.test()` for identical text output).
 */
export interface Target<
  S extends Schema.Any,
  Root,
  Schedules extends Readonly<Record<string, AnySchedule<S, Root>>> = Readonly<Record<string, AnySchedule<S, Root>>>,
  Services extends Record<string, unknown> = Record<string, unknown>,
  Resources extends object = object,
  Machines extends Record<string, unknown> = Record<string, unknown>
> {
  readonly hostClock: HostClock.HostClock
  readonly runtime: Session.Target<S, Root, Services, Resources, Machines> & {
    readonly snapshot: () => Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError>
    readonly checksum: () => Result.Result<string, Snapshot.SnapshotError>
    readonly restore: (data: unknown) => Result.Result<void, Snapshot.RestoreError>
    readonly send: (descriptor: never, value: never) => void
  }
  readonly schedules: Schedules
}

/** How `session` checks the replayed ticks and names what they touch. */
export interface SessionOptions<
  Invariants extends ReadonlyArray<Invariant> = readonly [],
  Labels extends Session.LabelsInspector = never
> {
  /**
   * Checked after every replayed tick, as in `Session.make`: `play` stops at
   * the first violation. Pass the invariants a `Fuzz.run` found broken, so
   * the replay stops where the bug shows.
   */
  readonly invariants?: Invariants
  /** Names entities in the session's text, as `Session.make`'s `labels` does. */
  readonly labels?: Labels
}

/** A recorded checkpoint whose hash differs in the replay. */
export interface Divergence {
  readonly tick: number
  readonly recorded: string
  readonly replayed: string
}

/**
 * Whether `play` compared the replay's checksums with the recording's.
 *
 * - `Compared`: the replay starts at tick 0, where the recorded run did.
 *   `diverged` lists the checkpoints whose hash differs, empty when every one
 *   matches. A difference is nondeterminism, a code change since recording,
 *   or something in flight when the recorder started (an event emitted by a
 *   schedule ticked before it).
 * - `NotCompared`: the replay starts from a save of a later tick (a rolling
 *   window). A save does not hold events in flight or what each reader had
 *   already seen, so an ordinary game replays to other checksums from it;
 *   `reason` says so. The replay still plays and its session explains it.
 *   Check determinism with `Determinism.check`, or a replay recorded from tick 0.
 */
export type Checkpoints =
  | { readonly _tag: "Compared"; readonly diverged: ReadonlyArray<Divergence> }
  | { readonly _tag: "NotCompared"; readonly reason: string }

/** What one `ReplaySession.play` did: the session run, and how its checksums compare with the recording's. */
export interface PlayResult {
  /** The session's run of the replayed ticks. */
  readonly run: Session.RunResult
  readonly checkpoints: Checkpoints
}

/** An opened replay, from `session`, restored to its start and ready to `play`. */
export interface ReplaySession<S extends Schema.Any, Names extends string, R = unknown> {
  /** The devtools session the ticks run in: `why`, `journal`, `report` work as in any run. */
  readonly session: Session.Session<S, Names>
  /** The live runtime returned by `make(playback)`, typed directly. */
  readonly runtime: R
  readonly file: ReplayFile
  /** Replays the recorded ticks (up to `to`, the recorder's tick number) and compares checkpoints when the replay starts at tick 0. */
  readonly play: (options?: { readonly to?: number }) => Rendered.Rendered<PlayResult>
  /** Hashes of the world at the end of each replayed tick so far. */
  readonly hashes: () => ReadonlyMap<number, string>
  /** The world as plain data now, or the value a `"~encode"` rejected. */
  readonly snapshot: () => Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError>
}


/**
 * Opens a replay: builds the game with `make(playback)`, checks the schema,
 * restores the start, and returns a session ready to `play`, checking
 * `options.invariants` after every tick and naming entities with
 * `options.labels`, as `Session.make` does. An invariant or a labels
 * inspector that reads something the runtime does not provide does not
 * compile.
 */
export const session = <
  S extends Schema.Any,
  Root,
  Schedules extends Readonly<Record<string, AnySchedule<S, Root>>>,
  Services extends Record<string, unknown>,
  Resources extends object,
  Machines extends Record<string, unknown>,
  R extends Target<S, Root, Schedules, Services, Resources, Machines>["runtime"] = Target<S, Root, Schedules, Services, Resources, Machines>["runtime"],
  const Invariants extends ReadonlyArray<Invariant> = readonly [],
  const Labels extends Session.LabelsInspector<Root> = never
>(
  make: (playback: Playback) => Target<S, Root, Schedules, Services, Resources, Machines> & { readonly runtime: R },
  file: ReplayFile,
  options?: SessionOptions<Invariants, Labels> &
    Session.ValidateInvariants<Invariants, Services, Resources, Machines> &
    Session.ValidateLabels<Labels, Services, Resources, Machines>
): Result.Result<ReplaySession<S, string, R>, ReplayError> => {
  /** The last tick replayed (the start's tick before any). */
  let ran = file.start.tick
  let calls = new Map<string, number>()
  const latest = new Map<string, ReadonlyArray<unknown>>()
  const byTick = new Map(file.ticks.map((record) => [record.tick, record] as const))
  const playback: Playback = {
    source: (descriptor) => ({
      snapshot: () => {
        const values = latest.get(descriptor.name) ?? []
        const index = calls.get(descriptor.name) ?? 0
        calls.set(descriptor.name, index + 1)
        // Each call this tick returns what the recorded call returned (the last one again past the end).
        return values[Math.min(index, values.length - 1)] as never
      }
    }),
    constant: <const Name extends string, Value>(descriptor: Descriptor<"service", Name, Value>): Value | undefined =>
      file.constants[descriptor.name] as Value | undefined
  }
  const target = make(playback)
  const schedules: Readonly<Record<string, AnySchedule<S, Root> | undefined>> = target.schedules
  const schedule = schedules[file.schedule]
  if (schedule === undefined) return Result.failure({ _tag: "MissingSchedule", schedule: file.schedule })
  const current = schemaHash(target.runtime.debug)
  if (current !== file.schema) {
    return Result.failure({ _tag: "SchemaMismatch", message: "replay recorded with an older schema", recorded: file.schema, current })
  }
  const restored = target.runtime.restore(file.start.snapshot)
  if (!restored.ok) return Result.failure({ _tag: "RestoreFailed", error: restored.error })
  const runtime: Session.Target<S, Root> = target.runtime
  // The signature checked the invariants and the labels against this runtime's provisions.
  const invariants = (options?.invariants ?? []) as readonly []
  const labels = options?.labels as Inspector.InspectorDefinition<any, ReadonlyMap<number, string>, Root, any, never> | undefined
  const replay = Session.make(runtime, {
    schedules: { [file.schedule]: schedule },
    hostClock: target.hostClock,
    invariants,
    ...(labels === undefined ? {} : { labels })
  })
  const send = target.runtime.send as (descriptor: { readonly kind: "event"; readonly name: string; readonly key: symbol }, value: unknown) => void
  const events = new Map(target.runtime.debug.describe().events.map(({ name }) => [name, { kind: "event" as const, name, key: Symbol.for(`ritmo/event/${name}`) }]))
  const startChecksum = target.runtime.checksum()
  const hashes = new Map<number, string>([[ran, worldHash(startChecksum)]])
  const recorded = new Map(file.checkpoints.map(({ tick, hash }) => [tick, hash] as const))
  const notCompared = savedStart(file)
  const last = file.ticks.at(-1)?.tick ?? file.start.tick

  const play = (options: { readonly to?: number } = {}): Rendered.Rendered<PlayResult> => {
    const to = Math.min(options.to ?? last, last)
    const frames = Math.max(0, to - ran)
    const diverged: Array<Divergence> = []
    const run = replay.run(file.schedule, {
      frames,
      // `until` runs after each frame: the tick is checked, and the next one's input set up before it runs.
      until: () => {
        ran += 1
        const checksum = target.runtime.checksum()
        const hash = worldHash(checksum)
        hashes.set(ran, hash)
        const expected = recorded.get(ran)
        if (notCompared === undefined && expected !== undefined && expected !== hash) diverged.push({ tick: ran, recorded: expected, replayed: hash })
        prepare(ran + 1)
        return false
      }
    })
    if (notCompared !== undefined) return Rendered.make({ run: run.data, checkpoints: { _tag: "NotCompared", reason: notCompared } }, `${run.text}\n${notCompared}`)
    return Rendered.make({ run: run.data, checkpoints: { _tag: "Compared", diverged } }, diverged.length === 0
      ? `${run.text}\ncheckpoints match`
      : `${run.text}\nDIVERGED at ${diverged.map((entry) => `tick ${entry.tick}`).join(", ")}: the simulation is not deterministic, the code changed since recording, or something was in flight when the recorder started (an event a schedule ticked before it emitted)`)
  }

  /** Sets up tick `next`: its sends, and its sources' values. */
  const prepare = (next: number) => {
    const record = byTick.get(next)
    for (const [name, values] of Object.entries(record?.services ?? {})) latest.set(name, values)
    calls = new Map()
    for (const { event, value } of record?.sent ?? []) {
      const descriptor = events.get(event)
      if (descriptor !== undefined) send(descriptor, value)
    }
  }
  prepare(ran + 1)

  return Result.success({
    session: replay,
    runtime: target.runtime,
    file,
    play,
    hashes: () => hashes,
    snapshot: () => target.runtime.snapshot()
  })
}

/**
 * Cuts ticks `from`..`to` (recorder tick numbers) into a smaller replay that
 * starts at the end of tick `from - 1`: few enough ticks to keep next to a
 * test and play with `session`.
 */
export const extract = <S extends Schema.Any, Root>(
  make: (playback: Playback) => Target<S, Root>,
  file: ReplayFile,
  range: { readonly from: number; readonly to: number }
): Result.Result<ReplayFile, ReplayError> => {
  const opened = session(make, file)
  if (!opened.ok) return opened
  opened.value.play({ to: range.from - 1 })
  const start = opened.value.snapshot()
  if (!start.ok) return Result.failure({ _tag: "SnapshotFailed", error: start.error })
  // Each kept tick carries its sources' values in full, so the extract does not depend on earlier ticks.
  const latest = new Map<string, ReadonlyArray<unknown>>()
  const ticks: Array<TickRecord> = []
  for (const record of file.ticks) {
    for (const [name, values] of Object.entries(record.services ?? {})) latest.set(name, values)
    if (record.tick < range.from || record.tick > range.to) continue
    ticks.push({ tick: record.tick, services: Object.fromEntries(latest), ...(record.sent === undefined ? {} : { sent: record.sent }) })
  }
  opened.value.play({ to: range.to })
  const checkpoints = [...opened.value.hashes()].filter(([tick]) => tick >= range.from - 1 && tick <= range.to).map(([tick, hash]) => ({ tick, hash }))
  return Result.success({
    ...file,
    reason: `${file.reason} (ticks ${range.from}-${range.to})`,
    start: { tick: range.from - 1, snapshot: start.value, pendingCommands: 0 },
    ticks,
    checkpoints
  })
}
