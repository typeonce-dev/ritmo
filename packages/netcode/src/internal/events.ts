/**
 * The events behind `session.events(descriptor)`: what each tick of the
 * session published, and each host reader's view of it.
 *
 * One ledger per descriptor reads the runtime's events with an inspector
 * right after every tick the session runs, so every record carries the
 * session tick that published it (and an inspector drained just before the
 * tick drops what other schedules published meanwhile). The runtime's
 * change ticks never go back, even across a rewind, so a re-run tick's
 * events reach the inspector again.
 *
 * `log` holds the latest run of every tick that is not settled yet (could
 * still run again). The session moves settled ticks into each reader's
 * confirmed queue once, and tells the ledger when it rewinds. A tick a
 * reader saw as predicted is withdrawn when it runs again with other events
 * (compared by value, see {@link same}), or does not run again at all.
 *
 * A resync can run settled ticks again: a peer ahead of seat 0 settled
 * ticks that seat 0's save makes idle. Those are at most the session's
 * `resyncReach` ticks before `settled`, so the ledger keeps what it handed
 * out for them; a tick that runs again with other events is reported
 * through `lost()` with the reason `"resync"`, and its new run is not
 * handed out as confirmed a second time.
 *
 * A save makes every tick before it final, as the host's world went through
 * it, though this peer may have run the last of them only on a guess. The
 * session tells the ledger how far this peer's runs were the host's
 * (`save`): those ticks are handed out as confirmed; the ones after, up to
 * the save, are reported through `lost()` with the reason `"save"`, whether
 * this peer ran them otherwise, confirmed them otherwise, or never ran them.
 */
import * as Schema from "@typeonce/ritmo/Schema"

import { eventWindow as window } from "@typeonce/ritmo/Runtime"
import type { EventRecord } from "@typeonce/ritmo/Runtime"

import type { EventStreams, EventsLost, Withdrawn } from "../Netcode.ts"

interface Reader {
  /** The first tick this reader sees: the session's next tick when it was made. */
  readonly from: number
  /** Settled records not read yet, oldest first. */
  confirmed: Array<EventRecord<unknown>>
  /** Unsettled ticks whose records `predicted()` handed out (only ticks with records), with their values. */
  readonly delivered: Map<number, ReadonlyArray<unknown>>
  /** Ticks a rewind undid after `predicted()` handed out their records, not read yet. */
  readonly withdrawn: Set<number>
  /** Confirmed events dropped unread, confirmed ticks a resync ran again with other events, and ticks a save made final that this peer did not run as the host did: reported apart. */
  readonly lost: { unread: Range | undefined; resync: Range | undefined; save: Range | undefined }
}

interface Range {
  readonly from: number
  readonly to: number
}

export interface Ledger {
  /** Drops what was published since the last tick: not this session's. Call right before a tick. */
  readonly skip: () => void
  /** Keeps what `tick` published. Call right after it ran. */
  readonly record: (tick: number) => void
  /** Ticks from `from` on were undone and will run again: a rollback. */
  readonly rewind: (from: number) => void
  /** After a rollback ran again: withdraws what readers saw of ticks that did not run again. */
  readonly resolve: () => void
  /**
   * A save at tick `at`, restored: every tick before it is final. This
   * peer's runs before `final` were the host's: their records are handed out
   * as confirmed. The ticks from `final` up to `at` are lost (`"save"`):
   * this peer ran them otherwise, confirmed them otherwise, or never ran
   * them. Every unsettled tick from `at` on is gone, and what was predicted
   * of it withdrawn.
   */
  readonly save: (at: number, final: number) => void
  /** Every tick before `settled` will not run again: hands its records to the readers' confirmed queues once. */
  readonly settle: (previous: number, settled: number) => void
  /** A new reader, from tick `from` on. */
  readonly reader: (from: number) => EventStreams<unknown>
}

/** What a ledger needs from the session. */
export interface LedgerHost {
  readonly schema: unknown
  readonly inspect: (inspector: unknown) => unknown
  /** The ticks before this one are settled. */
  readonly settled: () => number
  /** How many ticks before `settled()` a resync can run again: the save's tick and the idle ones after it. */
  readonly resyncReach: number
}

const lose = (reader: Reader, reason: EventsLost["reason"], from: number, to: number): void => {
  const lost = reader.lost[reason]
  reader.lost[reason] = lost === undefined ? { from, to } : { from: Math.min(lost.from, from), to: Math.max(lost.to, to) }
}

const byTick = (a: number, b: number): number => a - b

const plain = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Whether two runs of a tick published the same events: primitives, and
 * arrays and plain objects of them, compared by value; anything else (a
 * class instance, a map) only by identity, so it counts as changed.
 */
export const same = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let index = 0; index < a.length; index++) if (!same(a[index], b[index])) return false
    return true
  }
  if (Array.isArray(b) || !plain(a) || !plain(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
  }
  return true
}

const ledgerRoot = Schema.defineRoot("Netcode/Events")

export const make = (host: LedgerHost, descriptor: { readonly name: string }): Ledger => {
  // The session holds the runtime, not the game: bind the runtime's schema
  // to read the event through the same bound inspector a game writes.
  const game = Schema.bind(host.schema as never, ledgerRoot) as unknown as {
    readonly Inspector: (name: string, spec: object, read: (context: { readonly events: unknown }) => unknown) => unknown
    readonly System: { readonly readEvent: (descriptor: never) => unknown }
  }
  const inspector = game.Inspector(
    `Netcode/events ${descriptor.name}`,
    { events: { read: game.System.readEvent(descriptor as never) } },
    ({ events }) => {
      const view = (events as { readonly read: { all(): ReadonlyArray<unknown>; lagged(): boolean } }).read
      return { values: view.all().slice(), lagged: view.lagged() }
    }
  )
  const read = (): { readonly values: ReadonlyArray<unknown>; readonly lagged: boolean } =>
    host.inspect(inspector) as { readonly values: ReadonlyArray<unknown>; readonly lagged: boolean }

  const log = new Map<number, ReadonlyArray<unknown>>()
  /** What the last `resyncReach` settled ticks handed out as confirmed: a resync may run them again. */
  const handedOut = new Map<number, ReadonlyArray<unknown>>()
  const readers: Array<Reader> = []

  const withdraw = (reader: Reader, tick: number): void => {
    reader.delivered.delete(tick)
    reader.withdrawn.add(tick)
  }

  const unsettled = (reader: Reader): Array<number> => {
    const settled = Math.max(host.settled(), reader.from)
    const ticks: Array<number> = []
    for (const tick of log.keys()) if (tick >= settled) ticks.push(tick)
    return ticks.sort(byTick)
  }

  return {
    skip: () => {
      read()
    },
    record: (tick) => {
      const { values, lagged } = read()
      log.set(tick, values)
      // Run again after a rollback: what a reader saw stands if the events are the same.
      for (const reader of readers) {
        const seen = reader.delivered.get(tick)
        if (seen !== undefined && !same(seen, values)) withdraw(reader, tick)
      }
      // More than the runtime's stream capacity in one tick: what it dropped is gone for every reader.
      if (lagged) for (const reader of readers) if (tick >= reader.from) lose(reader, "unread", tick, tick + 1)
    },
    rewind: (from) => {
      for (const tick of [...log.keys()]) if (tick >= from) log.delete(tick)
    },
    resolve: () => {
      for (const reader of readers) for (const tick of reader.delivered.keys()) if (!log.has(tick)) withdraw(reader, tick)
    },
    save: (at, final) => {
      const before = [...log.keys()].filter((tick) => tick < at).sort(byTick)
      for (const reader of readers) {
        // Not as the host's world went through them: run otherwise, confirmed otherwise, or not run here at all.
        const from = Math.max(final, reader.from)
        if (from < at) lose(reader, "save", from, at)
        for (const tick of before) {
          if (tick < reader.from) continue
          if (tick < final) {
            // Run as the host ran it: what `predicted()` handed out of it stands.
            for (const value of log.get(tick)!) reader.confirmed.push({ tick, value })
            reader.delivered.delete(tick)
          } else if (reader.delivered.has(tick)) withdraw(reader, tick)
        }
        for (const tick of reader.delivered.keys()) withdraw(reader, tick)
      }
      log.clear()
    },
    settle: (previous, settled) => {
      const ticks = [...log.keys()].filter((tick) => tick < settled).sort(byTick)
      /** Run again after a resync, but settled before it with other events: what was handed out is not in the match. */
      const replaced = new Set<number>()
      for (const tick of ticks) {
        if (tick >= previous) handedOut.set(tick, log.get(tick)!)
        else {
          const before = handedOut.get(tick)
          if (before !== undefined && !same(before, log.get(tick))) replaced.add(tick)
        }
      }
      for (const reader of readers) {
        for (const tick of ticks) {
          if (tick < reader.from) continue
          // Run again after a resync, but settled before it: already handed out.
          if (tick < previous) {
            if (replaced.has(tick)) lose(reader, "resync", tick, tick + 1)
            continue
          }
          for (const value of log.get(tick)!) reader.confirmed.push({ tick, value })
        }
        for (const tick of reader.delivered.keys()) if (tick < settled) reader.delivered.delete(tick)
        // A reader that stopped reading keeps the last `window` settled ticks.
        const oldest = settled - window
        let drop = 0
        while (drop < reader.confirmed.length && reader.confirmed[drop]!.tick < oldest) drop++
        if (drop > 0) {
          lose(reader, "unread", reader.confirmed[0]!.tick, reader.confirmed[drop - 1]!.tick + 1)
          reader.confirmed = reader.confirmed.slice(drop)
        }
        for (const tick of reader.withdrawn) if (tick < oldest) reader.withdrawn.delete(tick)
      }
      for (const tick of ticks) log.delete(tick)
      for (const tick of handedOut.keys()) if (tick < settled - host.resyncReach) handedOut.delete(tick)
    },
    reader: (from) => {
      const reader: Reader = { from, confirmed: [], delivered: new Map(), withdrawn: new Set(), lost: { unread: undefined, resync: undefined, save: undefined } }
      readers.push(reader)
      return {
        confirmed: () => {
          const records = reader.confirmed
          reader.confirmed = []
          return records
        },
        predicted: () => {
          const records: Array<EventRecord<unknown>> = []
          for (const tick of unsettled(reader)) {
            // Its earlier run is still to be withdrawn: hand out the new one after `withdrawn()` named it.
            if (reader.delivered.has(tick) || reader.withdrawn.has(tick)) continue
            const values = log.get(tick)!
            if (values.length === 0) continue
            reader.delivered.set(tick, values)
            for (const value of values) records.push({ tick, value })
          }
          return records
        },
        withdrawn: () => {
          const ticks: Array<Withdrawn> = [...reader.withdrawn].sort(byTick).map((tick) => ({ tick }))
          reader.withdrawn.clear()
          return ticks
        },
        lost: (): EventsLost | undefined => {
          // One report per call, a resync's first: it replaced events the host may have acted on; then a save's.
          const reason = reader.lost.resync !== undefined ? "resync" : reader.lost.save !== undefined ? "save" : "unread"
          const lost = reader.lost[reason]
          if (lost === undefined) return undefined
          reader.lost[reason] = undefined
          return { _tag: "EventsLost", from: lost.from, to: lost.to, reason }
        }
      }
    }
  }
}
