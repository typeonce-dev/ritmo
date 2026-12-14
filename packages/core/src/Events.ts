/**
 * Host-side event publishing (`Events.send`) and reading (`Events.reader`).
 *
 * Systems read and emit events through `Game.System.readEvent(...)` and
 * `Game.System.writeEvent(...)`. Host code (menus, input bridges, audio/FX
 * playback, tests) sends events into a runtime with `Events.send(runtime, ...)`
 * and reads emitted events out of a runtime with `Events.reader(runtime, ...)`.
 *
 * Keeping host event helpers in a standalone module lets games that do not use
 * host event readers avoid bundling the host reader queue (`internal/hostReaders`).
 *
 * @module Events
 * @docGroup runtime
 *
 * @example
 * ```ts
 * declare const playSound: (amount: number) => void
 * // ---cut---
 * const hits = Events.reader(runtime, Hit)
 * Events.send(runtime, Hit, { amount: 5 })
 * runtime.tick(update)
 * for (const { value } of hits.take()) playSound(value.amount)
 * ```
 */
import type { Descriptor } from "./Descriptor.ts"
import type { ReadonlyValue } from "./internal/modules/Query.ts"
import type { EventReader, EventRecord, EventsLost, Runtime } from "./internal/modules/Runtime.ts"
import * as HostReadersInternal from "./internal/hostReaders.ts"
import { internalsOf } from "./internal/runtimeSymbol.ts"
import { advanceTick } from "./internal/world.ts"
import type { Schema } from "./Schema.ts"

export type { EventReader, EventRecord, EventsLost }

/** How many ticks of events a host reader that is not read keeps (`Events.reader(...)`, and a netcode session's confirmed events); older ones are lost, reported with `reason: "unread"`. */
export const eventWindow: number = HostReadersInternal.window

/**
 * Publishes one event from outside any system: the host's way in (a menu
 * request, a network message, a test's scripted input). It is published at
 * once, stamped with a fresh tick, so every reader sees it on its next run
 * whichever schedule it belongs to, once, like an event a system emitted.
 * A reader that has not run yet sees it on its first run, however many
 * ticks of other schedules come first (up to `Runtime.streamCapacity`
 * entries), so a request sent before the first fixed step is not lost.
 * Accepts any event descriptor of the schema. Calling it while a schedule is
 * running is a defect and throws: inside a tick, emit from a system.
 */
export const send = <
  S extends Schema.Any,
  D extends Schema.EventDescriptor<S>
>(
  runtime: Runtime<S, any, any, any, any>,
  descriptor: D,
  value: ReadonlyValue<Descriptor.Value<D>>
): void => {
  const internals = internalsOf(runtime)
  internals.assertBetweenTicks(
    `Events.send(${descriptor.name})`,
    `Events.send(${descriptor.name}) was called while a schedule is running: emit from a system instead`
  )
  const runtimeEvents = internals.runtimeEvents
  if (runtimeEvents === undefined || !runtimeEvents.eventsByKey.has(descriptor.key)) {
    throw new Error(`Events.send: ${descriptor.name} is not an event of this runtime's schema`)
  }
  const debug = internals.getDebug()
  if (debug !== undefined) debug.freeze(value)
  const published = advanceTick(internals.world)
  runtimeEvents.streams.append(descriptor.key, published, [value], true)
  // Bound host traffic even when it sends repeatedly without ticking.
  runtimeEvents.streams.trim(0)
  if (debug !== undefined) debug.onSend(descriptor.name, published, value)
}

/**
 * Creates a new host reader of `descriptor`'s events, an event of the runtime's
 * schema: the host's way out of a tick (sounds, particles, rumble, a HUD
 * flash). It holds every event a system publishes from the next tick on,
 * however many ticks run before the host reads (a `FixedLoop` frame of
 * several steps), until the host takes them; see {@link EventReader}.
 * Events the host sent with `Events.send` are not handed back. Make one reader
 * per place that acts on the event, once, next to the runtime; take from
 * it after ticking (from `FixedLoop`'s `render`). A reader that is no
 * longer read is closed, or it keeps the last {@link eventWindow} ticks.
 *
 * Throws for an event outside the schema, like `Events.send`.
 */
export const reader = <
  S extends Schema.Any,
  D extends Schema.EventDescriptor<S>
>(
  runtime: Runtime<S, any, any, any, any>,
  descriptor: D
): EventReader<ReadonlyValue<Descriptor.Value<D>>> => {
  const internals = internalsOf(runtime)
  const runtimeEvents = internals.runtimeEvents
  if (runtimeEvents === undefined || !runtimeEvents.eventsByKey.has(descriptor.key)) {
    throw new Error(`Events.reader: ${descriptor.name} is not an event of this runtime's schema`)
  }
  let hostReaders = internals.getHostReaders()
  if (hostReaders === undefined) {
    hostReaders = HostReadersInternal.make({
      streams: runtimeEvents.streams,
      currentTick: () => internals.world.tick,
      frame: () => internals.getFrameCount(),
      between: (call) => {
        internals.assertBetweenTicks(call, `${call} was called while a schedule is running: read the events from a system instead`)
      }
    })
    internals.setHostReaders(hostReaders)
  }
  return hostReaders.make(descriptor.key, descriptor.name) as EventReader<ReadonlyValue<Descriptor.Value<D>>>
}
