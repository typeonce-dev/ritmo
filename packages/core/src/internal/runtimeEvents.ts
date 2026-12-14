/**
 * Opt-in event stream engine (`Descriptor.Event`, `Events.send`, `Events.reader`).
 *
 * Self-attached onto `Runtime` when `schema.events` contains descriptors created
 * by `Descriptor.Event`. Games without events never bundle this module or
 * `internal/streams.ts` (for events).
 */
import type { Descriptor } from "../Descriptor.ts"
import type { EventReadView, EventWriteView } from "./modules/System.ts"
import type { ReadonlyValue } from "./modules/Query.ts"
import type { EventSlot, ReaderState } from "./runtimeSymbol.ts"
import * as Streams from "./streams.ts"
import { eventAttachSymbol } from "./featureSymbols.ts"
import { advanceTick } from "./world.ts"
import type { WorldState } from "./world.ts"

export { eventAttachSymbol }

export type EventAttachFn = (
  streamCapacity: number,
  eventKeys: ReadonlySet<symbol>,
  getFreeze: () => ((value: unknown) => void) | undefined
) => RuntimeEvents

export interface RuntimeEvents {
  readonly streams: Streams.Streams<unknown>
  readonly eventsByKey: ReadonlySet<symbol>
  readonly dirtySlots: Array<EventSlot>
  dirtyCount: number
  makeReadView<T>(descriptorKey: symbol, reader: ReaderState): EventReadView<T>
  makeWriteView<T>(descriptorKey: symbol): EventWriteView<T>
  commit(world: WorldState): void
  rollback(): void
  register(eventsSpec: Record<string, { readonly mode: string; readonly descriptor: Descriptor.Any }>, reader: ReaderState): void
  unregister(reader: ReaderState): void
  hasLogs(): boolean
  trim(boundary: number): void
  clear(tick: number): void
}

export const attachRuntimeEvents: EventAttachFn = (streamCapacity, eventKeys, getFreeze) => {
  const streams = Streams.make<unknown>(streamCapacity)
  const slots = new Map<symbol, EventSlot>()
  const dirtySlots: Array<EventSlot> = []
  let dirtyCount = 0

  const slotOf = (key: symbol): EventSlot => {
    let slot = slots.get(key)
    if (slot === undefined) {
      slot = { key, batch: undefined }
      slots.set(key, slot)
    }
    return slot
  }

  return {
    streams,
    eventsByKey: eventKeys,
    dirtySlots,
    get dirtyCount() { return dirtyCount },
    set dirtyCount(v) { dirtyCount = v },
    makeReadView: <T>(descriptorKey: symbol, reader: ReaderState): EventReadView<T> => ({
      all: () => streams.since(descriptorKey, reader.streamSince) as ReadonlyArray<ReadonlyValue<T>>,
      lagged: () => streams.lagged(descriptorKey, reader.streamSince, reader.registeredAt)
    }),
    makeWriteView<T>(descriptorKey: symbol): EventWriteView<T> {
      const slot = slotOf(descriptorKey)
      return {
        emit(value) {
          const freeze = getFreeze()
          if (freeze !== undefined) freeze(value)
          const batch = slot.batch
          if (batch !== undefined) batch.push(value)
          else {
            slot.batch = [value]
            dirtySlots[dirtyCount++] = slot
          }
        }
      }
    },
    commit(world) {
      if (dirtyCount === 0) return
      const published = advanceTick(world)
      for (let i = 0; i < dirtyCount; i++) {
        const slot = dirtySlots[i]!
        streams.append(slot.key, published, slot.batch!)
        slot.batch = undefined
      }
      dirtyCount = 0
    },
    rollback() {
      if (dirtyCount === 0) return
      for (let i = 0; i < dirtyCount; i++) dirtySlots[i]!.batch = undefined
      dirtyCount = 0
    },
    register(eventsSpec, reader) {
      for (const access of Object.values(eventsSpec)) {
        if (access.mode === "read") streams.register(access.descriptor.key, reader)
      }
    },
    unregister: (reader) => streams.unregister(reader),
    hasLogs: () => streams.hasLogs(),
    trim: (boundary) => { if (streams.hasLogs()) streams.trim(boundary) },
    clear: (tick) => streams.clear(tick)
  }
}
