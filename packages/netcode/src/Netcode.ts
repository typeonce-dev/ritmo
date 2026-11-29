/**
 * Networked sessions: peers that run the same simulation and agree on it.
 *
 * Every peer runs one runtime of the game and one session. Each frame, the
 * game hands its session the local player's input with `advance`; the
 * session exchanges inputs with the other peers over `NetworkLink`s and
 * ticks the simulation schedule with the input of every seat:
 *
 * - `rollback(makeRuntime, options)` ticks at once, guessing input that has not
 *   arrived (`predict`), and when real input contradicts a guess, rewinds to
 *   the tick it was for and ticks again up to the present (with the
 *   runtime's checkpoints). For real-time games: input feels immediate.
 * - `lockstep(makeRuntime, options)` ticks only once every seat's input for the
 *   tick has arrived. For turn-based or slow-paced games: nothing is ever
 *   run again, so the schedule needs no checkpoints, but every tick waits on
 *   the slowest message.
 * - `syncTest(makeRuntime, options)` runs one peer with no network and rewinds
 *   and runs again after every tick: run it in the game's tests to prove
 *   the simulation rewinds exactly before shipping a rollback game.
 *
 * The session owns the runtime it creates via `makeRuntime(source)` and hands
 * it a private input source (`Netcode.Source<Input>`) that only that session
 * fills before each tick. The session exposes `render`, `inspect`, `snapshot`,
 * `checksum`, and `events` (keeping `checkpoint`, `rewind`, `send`, `restore`,
 * and raw `runtime.events` internal). Host schedules and inspectors run through
 * `session.render` / `session.inspect` cannot read world events at compile
 * time: read them through `session.events(descriptor)` instead.
 *
 * Seat 0 hosts: once every seat has said hello, it saves its world and
 * every peer, seat 0 too, restores that save at the same tick, so readers
 * start equal everywhere. The same step, `resync()`, recovers from a desync.
 *
 * A match outlives the seats that leave it. When a seat goes silent for
 * `timeoutMS`, its link closes, or the game tells a session the transport
 * saw it go (`session.drop(seat)`), the peers agree on its last input and
 * play on: from the same tick on every peer its input is `seats.left`
 * (which the simulation reads, to park its car or hand it to a bot) and
 * `status().left` names it for a HUD. No tick runs again for it that a peer
 * confirmed, so `session.events(...)` readers lose and repeat nothing. The
 * host is the lowest seat still playing: when seat 0 leaves, the next one
 * makes the saves. A seat that left gets its seat back with a save when its
 * session reaches the others again, or when a new one says hello for it (a
 * reloaded page). A session ends with {@link Disconnected} only when it is
 * the last one in the match, or out of it (its `who` says which). Before
 * the match starts nothing times out: a seat that never says hello is the
 * lobby's to handle. A page that quits the match on purpose (back to the
 * lobby) calls `session.leave()`: the others count it out at once.
 *
 * Every `checksumEvery` ticks, peers compare `runtime.checksum()` of a
 * confirmed tick (one every seat's real input reached). A mismatch is a bug
 * in the game's determinism: `advance` fails with `Desynced` until the game
 * calls `resync()`. `session.update(...)` drives a session from a
 * `FixedLoop` and answers every halt with a resync.
 *
 * Host code outside the simulation (rendering, sound, a HUD) never rewinds:
 * it sees a rollback as ordinary changes, and events of ticks run again are
 * published again. It reads the simulation's events through
 * `session.events(descriptor)` ({@link EventStreams}): `confirmed()` hands
 * out each event once, when its tick can no longer run again; `predicted()`
 * the events of ticks that may still be undone; `withdrawn()` the ticks a
 * rollback undid.
 * A frame the session cannot run (`Stalled`) drops its input, so feed it
 * state (held, aimed at) rather than one-frame edges.
 *
 * A hidden browser tab stops its frames and goes silent: pass `hidden` (a
 * `Visibility` and a {@link HiddenPolicy}, or `"none"` for headless peers) so
 * it tells the others instead, and draw `status().hidden`.
 *
 * @module Netcode
 * @docGroup netcode
 *
 * @example
 * ```ts
 * declare const link: NetworkLink.NetworkLink
 * declare const readInput: () => PlayerInput
 * declare const drawScene: (alpha: number) => void
 * declare const showDisconnected: (failure: unknown) => void
 * // ---cut---
 * // A saveable game (every component and resource constructed or transient)
 * // that reads each seat's input from one source service.
 * const PlayerInput = z.object({ dx: z.number(), fire: z.boolean() })
 * type PlayerInput = z.infer<typeof PlayerInput>
 * const Seats = Descriptor.Service<Netcode.Source<PlayerInput>>()("Game/Seats")
 * const Inputs = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Seats>>()("Game/Inputs")
 * const Game = Schema.bind(Schema.fragment({ components: { Position }, resources: { Inputs } }), Root)
 * const simulate = Game.Schedule(InputCapture.system(Game, { name: "Game/CaptureInput", source: Seats, resource: Inputs }))
 *
 * const seats = Netcode.seats(PlayerInput, { count: 2, idle: { dx: 0, fire: false } })
 * if (!seats.ok) throw new Error(seats.error.reason)
 *
 * const session = Netcode.rollback(
 *   (source) => Game.Runtime.make({
 *     services: Game.Runtime.services(Game.Runtime.service(Seats, source)),
 *     resources: { Inputs: [] }
 *   }),
 *   {
 *     simulate, seats: seats.value, seat: 0, links: [link],
 *     hostClock: BrowserHostClock.make(window), step,
 *     hidden: "none"
 *   }
 * )
 * if (!session.ok) throw new Error(session.error._tag)
 *
 * FixedLoop.start({
 *   source: BrowserTickSource.make(window), step, maxFrameSeconds: 0.25, maxStepsPerFrame: 5,
 *   rate: session.value.rate,
 *   update: session.value.update({ input: readInput, onHalted: (error) => console.error(error) }),
 *   render: (frame) => drawScene(frame.alpha),
 *   onFailure: (failure) => showDisconnected(failure)
 * })
 * ```
 */
import type { Clock, FixedLoop, HostClock } from "@typeonce/ritmo"
import type * as Checkpoint from "@typeonce/ritmo/Checkpoint"
import type * as Debug from "@typeonce/ritmo/Debug"
import type * as Descriptor from "@typeonce/ritmo/Descriptor"
import type * as Inspector from "@typeonce/ritmo/Inspector"
import * as Result from "@typeonce/ritmo/Result"
import type * as Runtime from "@typeonce/ritmo/Runtime"
import type * as Schedule from "@typeonce/ritmo/Schedule"
import type { ExecutableScheduleDefinition, FailureOf } from "@typeonce/ritmo/Schedule"
import type { ReadonlyValue } from "@typeonce/ritmo/Query"
import type { Schema } from "@typeonce/ritmo/Schema"
import type * as Snapshot from "@typeonce/ritmo/Snapshot"
import type * as System from "@typeonce/ritmo/System"

import * as HaltedInternal from "./internal/halted.ts"
import * as Internal from "./internal/session.ts"
import * as SeatsInternal from "./internal/seats.ts"
import * as SyncTestInternal from "./internal/syncTest.ts"
import type { NetworkLink } from "./NetworkLink.ts"
import type { Visibility } from "./Visibility.ts"

/**
 * The simulation's input: one value per seat, for the tick being run.
 * Provide `seats.source` as the service, and capture it once at the start
 * of the simulation (`InputCapture.system`).
 */
export interface Source<Input> extends System.Consumes<"snapshot"> {
  readonly snapshot: () => ReadonlyArray<Input>
}

/** The players of a networked game and the input each sends, made by {@link seats}. */
export interface Seats<Input> {
  /** How many seats, one per player. */
  readonly count: number
  /**
   * The input of a seat that pressed nothing: before its first input
   * arrives, for the first `inputDelay` (or `adaptiveDelay.max`) ticks after
   * a save, and for the ticks a rise of an adaptive delay skips.
   */
  readonly idle: Input
  /**
   * The input of a seat that left the match, from the tick every peer
   * agrees on (`status().left[seat].tick`) until a save seats it again.
   * `idle` unless {@link seats} was given one.
   */
  readonly left: Input
}

/** An option a constructor rejected, and why. */
export interface InvalidOptions {
  readonly _tag: "InvalidOptions"
  readonly field: string
  readonly value: unknown
  readonly reason: string
}

/**
 * The players of a networked game: `count` seats whose input is decoded
 * with `codec` (a Standard Schema the game brings, like a constructed
 * component's). Every peer simulates an input as it decodes from its
 * message, the local seat's own too, so a schema that normalizes (a clamp,
 * a default) gives every peer the same value. `idle` must encode and decode.
 *
 * `left` is what the simulation reads for a seat that left the match (it
 * closed its tab, lost its connection, was dropped): `idle` when omitted,
 * so its player stands still. Give an input no player can send (a flag in
 * the schema, a value the game's own packing never produces) and the
 * simulation can tell a seat without a driver from one that presses
 * nothing, on the same tick on every peer: remove what it controls, or hand
 * it to a bot. It must encode and decode too.
 *
 * @example
 * ```ts
 * const PlayerInput = z.object({ dx: z.number(), fire: z.boolean(), gone: z.boolean() })
 * const seats = Netcode.seats(PlayerInput, {
 *   count: 4,
 *   idle: { dx: 0, fire: false, gone: false },
 *   left: { dx: 0, fire: false, gone: true } // a system reads `gone` and parks that seat's player
 * })
 * ```
 */
export const seats = <const S extends Descriptor.Codec<any, any>>(
  codec: S & Descriptor.CheckedCodec<S>,
  options: { readonly count: number; readonly idle: Descriptor.CodecType<S>; readonly left?: Descriptor.CodecType<S> }
): Result.Result<Seats<Descriptor.CodecType<S>>, InvalidOptions> =>
  SeatsInternal.make(codec, options) as Result.Result<Seats<Descriptor.CodecType<S>>, InvalidOptions>

/**
 * What one `advance` did. `input` is the tick the local input was recorded
 * for, or `undefined` when it was dropped: the session is waiting, or
 * already holds as many inputs ahead as its input delay allows (as for a
 * few frames after an adaptive delay falls).
 */
export type Advanced =
  /**
   * Not in a match: seat 0 has not heard from every seat, or this peer has
   * not received its save (also while hidden under `"resync-on-return"`
   * until the host's save answers its return, and while the match went on
   * without this seat, until a save seats it again). The input was dropped.
   */
  | { readonly _tag: "Waiting" }
  /**
   * Nothing ran: lockstep is waiting for another seat's input, or rollback
   * is `maxRollback` ticks past the last tick every seat confirmed (then
   * the input was dropped too).
   */
  | { readonly _tag: "Stalled"; readonly input: number | undefined }
  /** Ticked `ticks` ticks up to `tick` (excluded), of which `again` after a rollback. */
  | { readonly _tag: "Ran"; readonly tick: number; readonly ticks: number; readonly again: number; readonly input: number | undefined }

/**
 * Two peers' checksums of a confirmed tick differ: the simulation is not
 * deterministic (a platform API, `Math.random`, iteration over unsorted
 * data). The session stops until `resync()`. `snapshot` is this peer's save
 * of that tick when the session keeps them (`keepSnapshots`), to compare
 * with the other's (`Desync.compare` in `@typeonce/ritmo-devtools`).
 */
export interface Desynced {
  readonly _tag: "Desynced"
  readonly tick: number
  readonly seat: number
  readonly mine: string
  readonly theirs: string
  readonly snapshot: Snapshot.WorldSnapshot | undefined
}

/**
 * A rollback could not rewind: the runtime let go of a checkpoint the
 * session needed (something else took or rewound checkpoints on the same
 * runtime), or a `Checkpoint.rewindable` service failed to restore
 * (`RestoreFailed`). The session stops until `resync()`.
 */
export interface CheckpointLost {
  readonly _tag: "CheckpointLost"
  readonly error: Checkpoint.RewindError
}

/** A system of the simulation failed on `tick`. The session stops until `resync()`. */
export interface TickFailed<TickError> {
  readonly _tag: "TickFailed"
  readonly tick: number
  readonly error: TickError
}

/**
 * The host could not save its world, or this peer could not restore the save
 * or take a checksum: the peers run different versions of the game, a value
 * does not encode, or commands were still queued (`QueuedCommands`: end
 * `simulate` with `Game.Schedule.applyDeferred()`). Ends the session. A
 * {@link syncTest} fails with it when the world does not checksum.
 */
export interface SyncFailed {
  readonly _tag: "SyncFailed"
  readonly error: Snapshot.SnapshotError | Snapshot.RestoreError
}

/**
 * Why a seat is out of the match:
 *
 * - `"timeout"`: it sent nothing for `timeoutMS` (`timeoutMS + afterMS`
 *   while hidden, with the `hidden` option).
 * - `"closed"`: the link that carried it closed (one link per peer: a
 *   WebRTC mesh).
 * - `"dropped"`: the game told a session it was gone (`session.drop`).
 * - `"restarted"`: another session said hello for it (its page reloaded).
 *   That session is given the seat with the next save.
 * - `"left"`: its session left on purpose (`session.leave()`).
 */
export type LeftReason = "timeout" | "closed" | "dropped" | "restarted" | "left"

/**
 * A seat that left the match, in `status().left`. Every peer in the match
 * when it left has the same two ticks; a peer that came in later (with a
 * save) has the save's tick for both.
 */
export interface Left {
  readonly reason: LeftReason
  /**
   * The last tick that ran with the seat's own input: the furthest one any
   * peer still playing had received. Ticks after it and before `tick` ran
   * with `seats.idle`.
   */
  readonly lastInput: number
  /**
   * The first tick the simulation reads `seats.left` for the seat. The tick
   * after `lastInput`, or later for a seat already played around while its
   * page was hidden.
   */
  readonly tick: number
}

/**
 * This session is no longer in a match with another seat. Ends the session.
 * `who` says which of the two messages a game shows:
 *
 * - `"others"`: everyone else left. `seat` is the last other seat that was
 *   in the match, and `reason` why it left. A match of more seats plays on
 *   without a seat that leaves (`status().left`), and ends this way only
 *   for the last peer in it.
 * - `"self"`: this session is the one out, and `seat` is its own. `reason`
 *   is `"left"` after `session.leave()`; `"closed"` when every one of its links closed; `"restarted"` when
 *   another session of its seat took its place (a reloaded page, another
 *   tab); otherwise why the others went on without it, with no save that
 *   seated it again within `timeoutMS` (it could not reach them, or they
 *   all left). A session that never ran ends with `"timeout"` when a match
 *   was running and did not seat it.
 *
 * `detail` says it in words, for a log. Sessions are told apart by their
 * `hostClock` reading when made: two of one seat made at the same reading
 * are not.
 */
export interface Disconnected {
  readonly _tag: "Disconnected"
  readonly who: "self" | "others"
  readonly seat: number
  readonly reason: LeftReason
  readonly detail: string
}

/** Another peer speaks a different version of the session protocol. Ends the session. */
export interface ProtocolMismatch {
  readonly _tag: "ProtocolMismatch"
  readonly version: unknown
}

/** Match-wide option that every peer must agree on. */
export type AgreedOption = "inputDelay" | "adaptiveDelay.max" | "hidden.afterMS" | "hidden.policy"

/**
 * Another peer was configured with a different value for a match-wide option
 * that every peer must agree on (`inputDelay` / `adaptiveDelay.max`,
 * `hidden.afterMS`, or `hidden.policy`). Ends the session.
 */
export interface OptionsMismatch {
  readonly _tag: "OptionsMismatch"
  readonly option: AgreedOption
  readonly seat: number
  readonly mine: number | HiddenPolicy | null
  readonly theirs: number | HiddenPolicy | null
}

/** The runtime factory handed to `rollback`, `lockstep`, or `syncTest` returned a failed `Result`. */
export interface RuntimeFailed<Error> {
  readonly _tag: "RuntimeFailed"
  readonly error: Error
}

/** The local input handed to `advance` did not pass the seats' input schema. The session stays running. */
export interface InvalidLocalInput {
  readonly _tag: "InvalidLocalInput"
  readonly reason: string
}

/** `session.drop(seat)` was given a seat number that is not another seat of the match. */
export interface InvalidSeat {
  readonly _tag: "InvalidSeat"
  readonly seat: number
  readonly ownSeat: number
  readonly count: number
  readonly reason: string
}

/** Rejects negative or non-whole literal seat numbers at compile time. */
export type ValidSeatNumber<N extends number> =
  number extends N ? number
  : `${N}` extends `-${string}` | `${string}.${string}` | `${string}e${string}`
    ? "seat must be a whole number 0 or more"
    : N

/** Stops the session until `resync()`: every peer then starts again from the host's world. */
export type Halted<TickError> = Desynced | CheckpointLost | TickFailed<TickError>

/** Ends the session: every later `advance` fails with the same error. */
export type Ended = SyncFailed | Disconnected | ProtocolMismatch | OptionsMismatch

/** Why `advance` ran nothing: the session {@link Halted} until `resync()`, {@link Ended}, or the local input was {@link InvalidLocalInput}. */
export type SessionError<TickError> = Halted<TickError> | Ended | InvalidLocalInput

/** Whether the session only stopped until `resync()`, rather than ended. */
export const isHalted: <TickError>(error: SessionError<TickError>) => error is Halted<TickError> = HaltedInternal.isHalted

/** Where a session stands, for a HUD or a test. */
export interface Status {
  /** The match's save number: 0 before the first save arrived, then one more for each resync. */
  readonly epoch: number
  /** The next tick to run. */
  readonly tick: number
  /** Every tick before this one has every seat's real input: it will not run again (`session.events(...)` hands out its events as confirmed). */
  readonly confirmed: number
  /** The last tick whose checksum every seat agreed on (`-1`: none yet in this epoch). */
  readonly verified: number
  /** Ticks run again after rollbacks, in total. */
  readonly again: number
  /** Rollbacks, in total. */
  readonly rollbacks: number
  /**
   * Messages dropped because they did not parse or decode, or were for
   * ticks further ahead than an honest peer can be: more than
   * `2 * (maxRollback + inputDelay) + 64` ticks past this peer's last
   * input (`adaptiveDelay.max` for an adaptive delay).
   */
  readonly dropped: number
  /** How many ticks this peer runs ahead of the slowest other seat (negative: behind). */
  readonly ahead: number
  /** The smoothed round trip to each other seat, in milliseconds (`undefined`: not measured yet). */
  readonly roundTripMS: ReadonlyArray<number | undefined>
  /**
   * Whether each seat's page is hidden (this seat's own included), as it
   * announced with the `hidden` option: draw who everyone is waiting for.
   */
  readonly hidden: ReadonlyArray<boolean>
  /**
   * Per seat, `undefined` while it is in the match, and why and when it
   * left once it is not (this seat's own too, while the others play
   * without it): draw who left ("Ada left"). The simulation learns it from
   * `seats.left`, on the same tick everywhere; this is for host code. A
   * seat is in it again once a save seats it.
   */
  readonly left: ReadonlyArray<Left | undefined>
  /** The input delay this seat uses now, in ticks: `inputDelay`, or where `adaptiveDelay` moved it. */
  readonly inputDelay: number
  /** How many times `adaptiveDelay` moved the delay, in total (0 with a fixed `inputDelay`). */
  readonly delayChanges: number
  /**
   * What the last `advance` stalled on (`Stalled`): the seat whose input for
   * `tick` this peer cannot run past, and for how long, by `hostClock`.
   * Rollback stalls `maxRollback` ticks past the seat furthest behind;
   * lockstep on any seat without input for the next tick. `undefined` while
   * the session runs, and while it waits for a save (`Waiting`) or is
   * halted. For a HUD ("waiting for seat 1") and tests; a seat that stays
   * silent is out of the match after `timeoutMS` (`left`), and the others
   * play on.
   */
  readonly waiting: { readonly seat: number; readonly tick: number; readonly forMS: number } | undefined
  /**
   * What this session handed its links, in total: `messages`, one per open
   * link per frame that said anything, and their `bytes` in UTF-8. A
   * session says everything of one frame in one message, however many steps
   * the frame ran (when driven by `update`; each `advance` called directly
   * is a frame of its own), so a relay that bills per message sees one per
   * peer per frame. Read it twice to measure a rate for a budget.
   */
  readonly sent: { readonly messages: number; readonly bytes: number }
}

/** A tick whose events `predicted()` handed out, and a rollback or a resync undid: cancel what they started. */
export interface Withdrawn {
  readonly tick: number
}

/**
 * Confirmed events of ticks `from` up to `to` (excluded) that a reader of
 * `session.events(...)` cannot rely on, and why (`reason`): the runtime's
 * `Runtime.EventsLost` report, with the session's reasons.
 *
 * - `"unread"`: dropped before the reader read them: the reader did not
 *   call `confirmed()` for more than `Runtime.eventWindow` ticks, or one
 *   tick published more than the runtime's `streamCapacity` events.
 * - `"resync"`: these ticks were handed out as confirmed, then a resync
 *   ran them again with other events (a peer ahead of the host confirms
 *   ticks that the host's save makes idle). The new run's events are not
 *   handed out; undo or ignore what the old ones started if it matters
 *   (a score sent to a server).
 * - `"save"`: a save made these ticks final, and this peer cannot tell
 *   their events as the match ran them: it ran them on a guess of another
 *   seat's input that the host's world did not share (the host saves its
 *   world as it ran, guesses included), or it confirmed them and the
 *   host's world went through them otherwise. What `predicted()` handed
 *   out of them is withdrawn. The ticks this peer ran as the host did are
 *   confirmed, and the host's own runs always are.
 */
export type EventsLost = Runtime.EventsLost<"unread" | "resync" | "save">

/**
 * One host reader of one event of the simulation, made by
 * `session.events(descriptor)`. Each read hands out what is new since this
 * reader's previous read of the same stream, once, oldest tick first; make
 * one reader per place that acts on the event (sound, particles), and read
 * it after `advance` (from `FixedLoop`'s `render`).
 *
 * Act on `confirmed()` for effects that must happen exactly once (a sound,
 * a score sent to a server). For effects that must feel immediate
 * (particles), act on `predicted()` and undo with `withdrawn()`. A tick a
 * rollback runs again keeps what `predicted()` handed out when it publishes
 * the same events (plain data compared by value; a class instance or a map
 * counts as changed); otherwise it is withdrawn, and its new events are
 * predicted again. A save (the match's start, a resync, a page seated
 * again) makes every tick before it final: the ticks this peer ran as the
 * host's world did are confirmed, the others reported through `lost()`,
 * and every predicted tick from the save on is withdrawn and runs again.
 * Ticks before the save that this peer never ran are in the save's world,
 * and no reader is told their events. A reader sees the ticks run from when
 * it was made.
 *
 * This is the one host reader under a session: the runtime's own
 * `runtime.events(...)` is for a host that ticks the runtime itself, and
 * under a rollback session it would report every rollback as lost
 * (`"rewind"`) and hand the ticks run again out again. Both hand out the
 * same `Runtime.EventRecord`.
 */
export interface EventStreams<Value> {
  /**
   * Events of ticks that will not run again, each handed out once: a
   * rolled-back tick is handed out only as it finally ran. A lockstep
   * session confirms every tick it runs. Final within one epoch: a resync
   * can replace ticks it handed out, which `lost()` reports. A save confirms
   * the ticks before it that this peer ran as the host did.
   */
  readonly confirmed: () => ReadonlyArray<Runtime.EventRecord<Value>>
  /**
   * Events of ticks that may still be rolled back, each run handed out once.
   * A tick waiting in `withdrawn()` is held back until it is read there, so
   * a cancel never undoes the new run. Confirmed ticks are not repeated
   * here: an event first seen confirmed never appears as predicted.
   */
  readonly predicted: () => ReadonlyArray<Runtime.EventRecord<Value>>
  /**
   * Ticks whose `predicted()` events a rollback or a resync undid since the
   * previous read: the tick ran again with other events, or not at all.
   */
  readonly withdrawn: () => ReadonlyArray<Withdrawn>
  /**
   * Confirmed events lost since the previous report: `undefined` when none.
   * One report per call: when several reasons are pending, a `"resync"` one
   * comes first, then `"save"`, then `"unread"`, one on each call.
   */
  readonly lost: () => EventsLost | undefined
}

type EventReadIssue<Sys> =
  Sys extends System.SystemDefinition<infer Spec, any, any, infer Name, any>
    ? 0 extends 1 & Spec ? never
      : Spec extends { readonly events: infer Events }
        ? {
            [K in keyof Events]: Events[K] extends System.EventRead<infer D>
              ? `${Name} reads event ${Descriptor.Descriptor.Name<D>}: under a netcode session, rollbacks run ticks again and withdraw predicted events, so read events through session.events(...) instead`
              : never
          }[keyof Events]
        : never
    : never

/**
 * Rejects a host schedule run under a netcode session when any of its systems
 * reads world events (`Game.System.readEvent`). Rollbacks run ticks again and
 * withdraw predicted ones, so host code reads events through
 * `session.events(descriptor)` instead.
 */
export type ValidateNoEventReads<Selected> =
  [EventReadIssue<Schedule.SystemsIn<Selected>>] extends [never]
    ? unknown
    : { readonly __fixNetcodeEvents__: EventReadIssue<Schedule.SystemsIn<Selected>> }

/** Rejects a host inspector under a netcode session when it reads world events. */
export type ValidateNoEventReadsInspector<Selected> =
  Selected extends Inspector.InspectorDefinition<any, any, any, any, any>
    ? [EventReadIssue<Selected["system"]>] extends [never]
      ? unknown
      : { readonly __fixNetcodeEvents__: EventReadIssue<Selected["system"]> }
    : unknown

/**
 * A networked session that owns its runtime. Exposes `render`, `inspect`,
 * `snapshot`, `checksum`, and `events` (keeping `checkpoint`, `rewind`,
 * `send`, `restore`, and raw `runtime.events` internal).
 */
export interface Session<
  Input,
  TickError,
  S extends Schema.Any = Schema.Any,
  Services extends Record<string, unknown> = Record<string, unknown>,
  Resources extends object = object,
  Root = unknown,
  Machines extends Record<string, unknown> = Record<string, unknown>
> {
  /**
   * Runs this frame: reads the links, rolls back if real input contradicts
   * a guess (rollback), records `local` as this seat's input for the tick
   * `status().inputDelay` ticks ahead, ticks the simulation, and sends what
   * the other peers need, as one message per link. Each call is a frame of
   * its own: a game on a `FixedLoop` uses `update`, which sends once per
   * host frame however many steps it runs.
   *
   * `local` goes through the seats' input schema as it will on the other
   * peers (encoded, written as JSON, decoded), and this peer simulates the
   * decoded value. An input the schema rejects fails with
   * {@link InvalidLocalInput} without ending the session.
   */
  readonly advance: (local: Input) => Result.Result<Advanced, SessionError<TickError>>
  /**
   * Starts the match again from the host's world (the lowest seat still
   * playing: seat 0 until it leaves): the host saves it, and every peer
   * restores the save at the same tick. Clears `Desynced`,
   * `CheckpointLost`, and `TickFailed`; does nothing once the session ended.
   */
  readonly resync: () => void
  /**
   * Tells this session that `seat` is gone, when the game's transport knows
   * before the session can: a relay saw its socket close, a server put a
   * player out. Fails with {@link InvalidSeat} when `seat` is not another
   * seat of this match (and rejects negative or non-whole literals at compile
   * time).
   */
  readonly drop: <const N extends number>(seat: ValidSeatNumber<N>) => Result.Result<void, InvalidSeat>
  /**
   * This seat leaves the match on purpose: the player quit the race, the
   * page goes back to the lobby.
   *
   * @example
   * ```ts
   * declare const session: Netcode.Session<{ readonly dx: number }, never>
   * declare const loop: FixedLoop.Driver
   * declare const showLobby: () => void
   * // ---cut---
   * // The player pressed "Back to lobby": the others see the seat leave now, not after timeoutMS.
   * const quit = (): void => {
   *   loop.stop()
   *   session.leave()
   *   showLobby()
   * }
   * ```
   */
  readonly leave: () => void
  /**
   * How fast this peer should run, for `FixedLoop`'s `rate`: below 1 while
   * it runs ahead of the others, so peers stay within reach of each other.
   */
  readonly rate: () => number
  /**
   * The `update` of the `FixedLoop` that drives this session: each step
   * advances it with `input()`, and what the frame's steps say goes out as
   * one message per link after its last step (`FixedLoop.StepInFrame`). A
   * halt is reported to `onHalted` once and answered with `resync()`, and the
   * loop keeps running; the loop stops with the error once the session ended
   * or the local input failed validation.
   */
  readonly update: (options: {
    /** This seat's input for the step, read once per step. */
    readonly input: () => Input
    readonly onHalted: (error: Halted<TickError>) => void
  }) => (stepSeconds: number, at: FixedLoop.StepInFrame) => Result.Result<void, Ended | InvalidLocalInput>
  readonly status: () => Status
  /**
   * A new host reader of `descriptor`'s events, an event of the runtime's
   * schema: see {@link EventStreams}. It sees the ticks run from now on.
   */
  readonly events: <D extends Schema.EventDescriptor<S>>(descriptor: D) => EventStreams<ReadonlyValue<Descriptor.Descriptor.Value<D>>>
  /**
   * Runs a host/render schedule against the owned world. Rejects any schedule
   * whose systems read world events (`Game.System.readEvent`): read events
   * through `session.events(...)` instead.
   */
  readonly render: <const Selected extends AnySchedule<S, Root>>(
    schedule: Selected & ValidateNoEventReads<Selected> & Runtime.ValidateScheduleArray<readonly [Selected], Services, Resources, Machines>
  ) => Result.Result<void, FailureOf<Selected>>
  /**
   * Evaluates one read-only inspector against the owned world. Rejects any
   * inspector that reads world events: read them through `session.events(...)`.
   */
  readonly inspect: <const Selected extends Inspector.InspectorDefinition<any, any, Root, any, any>>(
    inspector: Selected & ValidateNoEventReadsInspector<Selected> & Runtime.ValidateInspector<Selected, Services, Resources, Machines>
  ) => Inspector.Inspector.Value<Selected>
  /** Takes a snapshot of the owned world (between advances). */
  readonly snapshot: () => Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError>
  /** Computes the checksum of the owned world (between advances). */
  readonly checksum: () => Result.Result<string, Snapshot.SnapshotError>
  /** Debug handle of the owned runtime, if it was created with `debug`. */
  readonly debug?: Debug.Handle<S, Root>
}

/**
 * What the other peers do while a seat's page is hidden:
 *
 * - `"stall"`: they wait for its input, as for any slow seat (rollback runs
 *   `maxRollback` ticks on guesses, then stalls; lockstep stalls at once),
 *   and the hidden seat goes on from where it stopped when it shows again.
 * - `"resync-on-return"`: they play on, with idle input for the hidden seat
 *   after its last sent input. When it shows again, the host sends a save
 *   and it restores it, as in `resync()`; until then its `advance` is
 *   `Waiting`. The host itself (the lowest seat playing: seat 0 until it
 *   leaves) is never played around, since every save comes from its world:
 *   when it hides, the others wait, as with `"stall"`.
 */
export type HiddenPolicy = "stall" | "resync-on-return"

/**
 * The `hidden` option: how this peer learns that its page hides, and what
 * the others do meanwhile. Peers exchange `afterMS` and `policy` on match
 * start and end with {@link OptionsMismatch} if they disagree.
 */
export interface HiddenOptions {
  /** This peer's page: `BrowserVisibility.make(document)` in the browser, `MemoryVisibility.make()` in tests. */
  readonly visibility: Visibility
  /**
   * How long the others hold the policy for a hidden seat before its
   * silence counts again: a seat that hides and never returns (the tab was
   * closed) is out of the match (`status().left`) at most `afterMS +
   * timeoutMS` after it hid.
   */
  readonly afterMS: number
  readonly policy: HiddenPolicy
}

/** Options both sessions take, with one of {@link Delay}'s. */
export interface Options<Input> {
  readonly seats: Seats<Input>
  /** This peer's seat: `0` hosts, until it leaves. */
  readonly seat: number
  /**
   * One link per other peer, or one to a relay. When a link closes during a
   * match, the seats it carried are out of it (`"closed"`); the session
   * ends once every link closed.
   */
  readonly links: ReadonlyArray<NetworkLink>
  /** For round trips, pacing, and timeouts. */
  readonly hostClock: HostClock.HostClock
  /** The simulation's fixed step, as given to `FixedLoop`. */
  readonly step: Clock.Step
  /** Ticks between checksum comparisons (30 by default). */
  readonly checksumEvery?: number
  /** A seat that sends nothing for this long is out of the match, and the others play on (5000 by default). */
  readonly timeoutMS?: number
  /** Keeps the save of each compared tick until the peers agree, so `Desynced` carries it. Costs a save per comparison. */
  readonly keepSnapshots?: boolean
  /**
   * How this peer handles a hidden tab: pass `{ visibility: BrowserVisibility.make(document), afterMS, policy }`
   * in a browser game, or `"none"` for a headless test/bot peer that never hides.
   * Required so browser games cannot accidentally omit hidden-tab handling.
   */
  readonly hidden: HiddenOptions | "none"
}

/**
 * Bounds of an adaptive input delay, in ticks (whole numbers, `0 <= min <=
 * max`). The session starts at `max` and moves the delay to cover half the
 * smoothed round trip to the slowest other seat, `ceil(roundTripMS / 2 /
 * step ms)` clamped to the bounds, once that target held for 4
 * measurements in a row (one per 250 ms).
 */
export interface AdaptiveDelay {
  readonly min: number
  readonly max: number
}

/**
 * How a session picks its input delay, the ticks between pressing and the
 * tick the input is for: fixed with `inputDelay` (2 by default), or moved
 * with the connection with `adaptiveDelay` (giving both does not compile).
 *
 * More delay means fewer rollbacks (rollback) or less waiting (lockstep),
 * for a little lag. Each seat's delay is its own: an adaptive delay moves
 * without any agreement between peers, since every input carries its tick.
 * A rise leaves the ticks it skips idle, and a fall drops this seat's input
 * for as many frames as it fell (`Advanced.input` is `undefined`). Peers
 * exchange `inputDelay` / `adaptiveDelay.max` on match start and end with
 * {@link OptionsMismatch} if they disagree.
 */
export type Delay =
  | {
    /** Moves the delay within these bounds from the measured round trip. */
    readonly adaptiveDelay: AdaptiveDelay
    /** Not with `adaptiveDelay`. */
    readonly inputDelay?: "adaptiveDelay moves the delay: give inputDelay or adaptiveDelay, not both"
  }
  | {
    /** Ticks between pressing and the tick the input is for (2 by default). */
    readonly inputDelay?: number
    /** Not with `inputDelay`. */
    readonly adaptiveDelay?: "inputDelay fixes the delay: give inputDelay or adaptiveDelay, not both"
  }

/** Options of {@link rollback}. */
export interface RollbackOptions<Input> extends Options<Input> {
  /**
   * How many ticks past the last confirmed one this peer may run on
   * guesses (8 by default). The runtime must keep at least this many
   * checkpoints (`Game.Runtime.make`'s `checkpoints`, 16 by default).
   */
  readonly maxRollback?: number
  /** The guess for a seat's input from its last real one (the same input by default). */
  readonly predict?: (previous: Input) => Input
}

type AnySchedule<S extends Schema.Any, Root> = ExecutableScheduleDefinition<S, any, Root, any, any>
type AnyRuntime = Runtime.Runtime<any, any, any, any, any>
type RuntimeOf<T> = [Extract<T, Result.Success<AnyRuntime>>] extends [never]
  ? Extract<T, AnyRuntime>
  : Extract<T, Result.Success<AnyRuntime>> extends Result.Success<infer R> ? R : never
type MakeErrorOf<T> = [Extract<T, Result.Failure<any>>] extends [never]
  ? never
  : Extract<T, Result.Failure<any>> extends Result.Failure<infer E> ? E : never
type MakeSessionError<MakeError> =
  [MakeError] extends [never]
    ? InvalidOptions
    : InvalidOptions | RuntimeFailed<MakeError>
type SchemaOf<R> = R extends Runtime.Runtime<infer S, any, any, any, any> ? S : never
type ServicesOf<R> = R extends Runtime.Runtime<any, infer Services, any, any, any> ? Services : never
type ResourcesOf<R> = R extends Runtime.Runtime<any, any, infer Resources, any, any> ? Resources : never
type RootOf<R> = R extends Runtime.Runtime<any, any, any, infer Root, any> ? Root : never
type MachinesOf<R> = R extends Runtime.Runtime<any, any, any, any, infer Machines> ? Machines : never

/** Resolves to `unknown` when the runtime can save and restore, otherwise to the fix (as `snapshot` does). */
type ValidateSaveable<S extends Schema.Any> = 0 extends 1 & S ? unknown : Snapshot.Gate<S, unknown>

/**
 * The `hidden` a session was not given. Its text is the fix, so the first
 * line of the error, which prints the expected options, already says it.
 */
type MissingHidden = "hidden is required: pass { visibility: BrowserVisibility.make(document), afterMS, policy } in browsers, or \"none\" in headless tests and bots"

/** Reports a missing `hidden` option by name without breaking `Input` or `makeRuntime` inference. */
type ValidateHidden<H> =
  [H] extends [MissingHidden]
    ? { readonly "hidden is required": "pass { visibility: BrowserVisibility.make(document), afterMS, policy } in browsers, or \"none\" in headless tests and bots" }
    : unknown

/**
 * A rollback session: owns its runtime created by `makeRuntime(source)` (which
 * may return a runtime directly or the `Result` from `Game.Runtime.make`), ticks
 * at once with guesses for missing input, and runs ticks again when real input
 * contradicts them. Checks at compile time that `simulate` is rewindable
 * (`runtime.checkpoint`'s rules), that the runtime can save and restore (every
 * component and resource constructed or transient), and that it provides every
 * requirement of `simulate` (including the `source` handed to `makeRuntime`).
 */
export const rollback = <
  Input,
  Made extends AnyRuntime | Result.Result<AnyRuntime, any>,
  const Simulate extends AnySchedule<NoInfer<SchemaOf<RuntimeOf<Made>>>, NoInfer<RootOf<RuntimeOf<Made>>>>,
  const Hidden extends HiddenOptions | "none" | MissingHidden = MissingHidden
>(
  makeRuntime: (source: Source<Input>) => Made,
  options: Omit<RollbackOptions<Input>, "hidden"> & Delay & ValidateSaveable<NoInfer<SchemaOf<RuntimeOf<Made>>>> & {
    readonly hidden?: Hidden
    /** The schedule every peer ticks the same way. */
    readonly simulate: Simulate & Checkpoint.ValidateRewindable<Simulate> & Runtime.ValidateScheduleArray<readonly [Simulate], NoInfer<ServicesOf<RuntimeOf<Made>>>, NoInfer<ResourcesOf<RuntimeOf<Made>>>, NoInfer<MachinesOf<RuntimeOf<Made>>>>
  } & ValidateHidden<NoInfer<Hidden>>
): Result.Result<
  Session<Input, FailureOf<Simulate>, SchemaOf<RuntimeOf<Made>>, ServicesOf<RuntimeOf<Made>>, ResourcesOf<RuntimeOf<Made>>, RootOf<RuntimeOf<Made>>, MachinesOf<RuntimeOf<Made>>>,
  MakeSessionError<MakeErrorOf<Made>>
> =>
  Internal.make("rollback", makeRuntime as unknown as (source: Source<unknown>) => Internal.Driven | Result.Result<Internal.Driven, unknown>, options as unknown as Internal.MakeOptions) as Result.Result<
    Session<Input, FailureOf<Simulate>, SchemaOf<RuntimeOf<Made>>, ServicesOf<RuntimeOf<Made>>, ResourcesOf<RuntimeOf<Made>>, RootOf<RuntimeOf<Made>>, MachinesOf<RuntimeOf<Made>>>,
    MakeSessionError<MakeErrorOf<Made>>
  >

/**
 * A lockstep session: owns its runtime created by `makeRuntime(source)` (which
 * may return a runtime directly or the `Result` from `Game.Runtime.make`), ticks
 * only with every seat's real input, so nothing runs twice. Checks at compile
 * time that the runtime can save and restore (for the first save and resyncs)
 * and provides every requirement of `simulate` (including `source`).
 */
export const lockstep = <
  Input,
  Made extends AnyRuntime | Result.Result<AnyRuntime, any>,
  const Simulate extends AnySchedule<NoInfer<SchemaOf<RuntimeOf<Made>>>, NoInfer<RootOf<RuntimeOf<Made>>>>,
  const Hidden extends HiddenOptions | "none" | MissingHidden = MissingHidden
>(
  makeRuntime: (source: Source<Input>) => Made,
  options: Omit<Options<Input>, "hidden"> & Delay & ValidateSaveable<NoInfer<SchemaOf<RuntimeOf<Made>>>> & {
    readonly hidden?: Hidden
    /** The schedule every peer ticks the same way. */
    readonly simulate: Simulate & Runtime.ValidateScheduleArray<readonly [Simulate], NoInfer<ServicesOf<RuntimeOf<Made>>>, NoInfer<ResourcesOf<RuntimeOf<Made>>>, NoInfer<MachinesOf<RuntimeOf<Made>>>>
  } & ValidateHidden<NoInfer<Hidden>>
): Result.Result<
  Session<Input, FailureOf<Simulate>, SchemaOf<RuntimeOf<Made>>, ServicesOf<RuntimeOf<Made>>, ResourcesOf<RuntimeOf<Made>>, RootOf<RuntimeOf<Made>>, MachinesOf<RuntimeOf<Made>>>,
  MakeSessionError<MakeErrorOf<Made>>
> =>
  Internal.make("lockstep", makeRuntime as unknown as (source: Source<unknown>) => Internal.Driven | Result.Result<Internal.Driven, unknown>, options as unknown as Internal.MakeOptions) as Result.Result<
    Session<Input, FailureOf<Simulate>, SchemaOf<RuntimeOf<Made>>, ServicesOf<RuntimeOf<Made>>, ResourcesOf<RuntimeOf<Made>>, RootOf<RuntimeOf<Made>>, MachinesOf<RuntimeOf<Made>>>,
    MakeSessionError<MakeErrorOf<Made>>
  >

/** Options of {@link syncTest}: no links and no seat, since one peer plays every seat. */
export interface SyncTestOptions<Input> {
  readonly seats: Seats<Input>
  /**
   * How many ticks each forced rollback goes back, 1 or more: use the
   * game's `maxRollback`. The runtime must keep at least this many
   * checkpoints (`Game.Runtime.make`'s `checkpoints`, 16 by default).
   */
  readonly rewind: number
  /** The input of every seat but 0 from its previous one, as in `rollback` (the same input by default: every other seat stays idle). */
  readonly predict?: (previous: Input) => Input
  /** Keeps a save of the world at the start of every tick in the window, so `RewindDiffers` carries both sides. Costs a save per tick run. */
  readonly keepSnapshots?: boolean
}

/**
 * The world at the start of `tick` differs after a rewind and the ticks
 * since run again with the same input: tick `tick - 1` read state the rewind
 * did not put back (a module variable, a service with its own memory, an
 * object a system keeps outside the world), so a rollback game would desync.
 * `expected` is the first run's checksum, `actual` the one after the rewind.
 * With `keepSnapshots`, `snapshots` holds both saves: `Desync.compare(expected, actual)`
 * from `@typeonce/ritmo-devtools` names the component or resource that differs.
 * Not `Desynced`, which compares two peers.
 */
export interface RewindDiffers {
  readonly _tag: "RewindDiffers"
  readonly tick: number
  readonly expected: string
  readonly actual: string
  readonly snapshots: { readonly expected: Snapshot.WorldSnapshot; readonly actual: Snapshot.WorldSnapshot } | undefined
}

/**
 * Why a sync test's `advance` ran nothing. Every later `advance` fails with
 * the same error (except `InvalidLocalInput`, which rejects only that call).
 */
export type SyncTestError<TickError> = RewindDiffers | CheckpointLost | TickFailed<TickError> | SyncFailed | InvalidLocalInput

/** Where a sync test stands, as `Status` for a session. */
export interface SyncTestStatus {
  /** The next tick to run. */
  readonly tick: number
  /** The last tick whose world agreed after a rewind (`-1`: none yet). */
  readonly verified: number
  /** Ticks run again after the forced rollbacks, in total. */
  readonly again: number
  /** Forced rollbacks, one per `advance` that ran. */
  readonly rollbacks: number
}

/** A sync test owning its runtime, made by {@link syncTest}. */
export interface SyncTest<
  Input,
  TickError,
  S extends Schema.Any = Schema.Any,
  Services extends Record<string, unknown> = Record<string, unknown>,
  Resources extends object = object,
  Root = unknown,
  Machines extends Record<string, unknown> = Record<string, unknown>
> {
  /**
   * Runs the next tick with `local` as seat 0's input and every other
   * seat's predicted one, then rewinds `rewind` ticks and runs them again,
   * comparing the world's checksum at the start of every tick with the
   * first run's. Call it once per frame of the test. `local` goes through
   * the input schema as in a session's `advance`, and one the schema
   * rejects fails with {@link InvalidLocalInput}.
   */
  readonly advance: (local: Input) => Result.Result<Extract<Advanced, { readonly _tag: "Ran" }>, SyncTestError<TickError>>
  readonly status: () => SyncTestStatus
  /** Runs a host/render schedule against the owned world (event reads rejected at compile time). */
  readonly render: <const Selected extends AnySchedule<S, Root>>(
    schedule: Selected & ValidateNoEventReads<Selected> & Runtime.ValidateScheduleArray<readonly [Selected], Services, Resources, Machines>
  ) => Result.Result<void, FailureOf<Selected>>
  /** Evaluates one read-only inspector against the owned world (event reads rejected at compile time). */
  readonly inspect: <const Selected extends Inspector.InspectorDefinition<any, any, Root, any, any>>(
    inspector: Selected & ValidateNoEventReadsInspector<Selected> & Runtime.ValidateInspector<Selected, Services, Resources, Machines>
  ) => Inspector.Inspector.Value<Selected>
  /** Takes a snapshot of the owned world. */
  readonly snapshot: () => Result.Result<Snapshot.WorldSnapshot, Snapshot.SnapshotError>
  /** Computes the checksum of the owned world. */
  readonly checksum: () => Result.Result<string, Snapshot.SnapshotError>
  /** Debug handle of the owned runtime, if it was created with `debug`. */
  readonly debug?: Debug.Handle<S, Root>
}

/**
 * A sync test: one peer with no network that owns its runtime via
 * `makeRuntime(source)` (which may return a runtime directly or the `Result`
 * from `Game.Runtime.make`), forces a rollback of `rewind` ticks after every
 * tick, and checks the world comes out the same.
 */
export const syncTest = <
  Input,
  R extends AnyRuntime,
  const Simulate extends AnySchedule<SchemaOf<NoInfer<R>>, RootOf<NoInfer<R>>>,
  MakeError = never
>(
  makeRuntime: (source: Source<Input>) => R | Result.Result<R, MakeError>,
  options: SyncTestOptions<Input> & ValidateSaveable<SchemaOf<NoInfer<R>>> & {
    /** The schedule the rollback game ticks. */
    readonly simulate: Simulate & Checkpoint.ValidateRewindable<Simulate> & Runtime.ValidateScheduleArray<readonly [Simulate], ServicesOf<NoInfer<R>>, ResourcesOf<NoInfer<R>>, MachinesOf<NoInfer<R>>>
  }
): Result.Result<
  SyncTest<Input, FailureOf<Simulate>, SchemaOf<R>, ServicesOf<R>, ResourcesOf<R>, RootOf<R>, MachinesOf<R>>,
  MakeSessionError<MakeError>
> =>
  SyncTestInternal.make(makeRuntime as unknown as (source: Source<unknown>) => Internal.Driven | Result.Result<Internal.Driven, unknown>, options as unknown as SyncTestInternal.SyncTestMakeOptions) as Result.Result<
    SyncTest<Input, FailureOf<Simulate>, SchemaOf<R>, ServicesOf<R>, ResourcesOf<R>, RootOf<R>, MachinesOf<R>>,
    MakeSessionError<MakeError>
  >
