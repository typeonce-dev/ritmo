/**
 * Shared internal contract between `Runtime.ts` and the optional standalone
 * `Snapshot`, `Checkpoint`, and `Debug` runtime modules.
 */
import type * as Checkpoint from "../Checkpoint.ts"
import type { Descriptor } from "../Descriptor.ts"
import type * as Result from "../Result.ts"
import type { Schema } from "../Schema.ts"
import type * as Snapshot from "../Snapshot.ts"
import type * as Cells from "./cells.ts"
import type { CommandBuffer, FastCommandQueue } from "./commands.ts"
import type * as HostReadersInternal from "./hostReaders.ts"
import type * as Entity from "./modules/Entity.ts"
import type * as EntityScopeModule from "./modules/EntityScope.ts"
import type * as Machine from "./modules/Machine.ts"
import type * as Relation from "./modules/Relation.ts"
import type { RuntimeDebugController } from "./debugRuntime.ts"
import type { RequirementIndex } from "./requirements.ts"
import type * as Streams from "./streams.ts"
import type { Reverts as QueryReverts } from "./queries.ts"
import type { SystemContext, SystemDefinition } from "./modules/System.ts"
import type { World } from "./world.ts"

/** Internal symbol attaching runtime internals for standalone `Snapshot` and `Checkpoint` modules. */
export const runtimeInternalsSymbol: unique symbol = /*#__PURE__*/ Symbol.for("ritmo/runtime/internals") as never

export interface PendingMachine {
  readonly value: unknown
  readonly skipIfSame: boolean
  readonly by?: string
  readonly from?: string
  readonly first?: PendingMachine
}

export interface Reverts extends QueryReverts {
  readonly removed: Map<number, Set<number>>
  readonly despawned: Set<number>
  readonly resources: Set<number>
}

export interface ReaderState extends Streams.Cursor {
  since: number
  lastRun: number
  streamSince: number
  streamLastRun: number
  readonly registeredAt: number
  reverts: Reverts | undefined
  rewindMark: number
}

export interface SystemSlot<S extends Schema.Any = Schema.Any, Root = unknown> {
  readonly context: SystemContext<any>
  readonly commands: FastCommandQueue<S, Root>
  readonly reader: ReaderState
  readonly queried: { accessed: boolean }
}

export interface EventSlot {
  readonly key: symbol
  batch: Array<unknown> | undefined
}

export interface RuntimeCheckpointHook {
  readonly releaseAll: (reason: Checkpoint.Released["reason"]) => void
}

export interface RuntimeInternals<S extends Schema.Any = Schema.Any, Root = unknown> {
  readonly schema: S
  readonly saves: Snapshot.Migrations | undefined
  readonly world: World
  readonly providedServices: Record<string, unknown>
  readonly resourceDescriptors: ReadonlyArray<Descriptor<"resource", string, any>>
  readonly resourceStore: Cells.SlotStore
  readonly initialResourceValues: ReadonlyArray<unknown>
  readonly initialResourceNumbers: Float64Array
  readonly initialResourcePresent: Uint8Array
  readonly resourceChangedAt: Float64Array
  readonly machineDefinitions: ReadonlyArray<Machine.StateMachine.Any>
  readonly machineEntries: ReadonlyArray<{ readonly machine: Machine.StateMachine.Any; readonly initial: unknown }>
  readonly scopeDefinitions: ReadonlyArray<EntityScopeModule.EntityScope.Any>
  readonly initialMachines: ReadonlyMap<symbol, unknown>
  readonly subStateEntry: ReadonlyMap<symbol, unknown>
  readonly getMachineCurrent: () => Array<unknown>
  readonly getMachine: (key: symbol) => unknown
  readonly setMachine: (key: symbol, value: unknown) => void
  readonly sharedValue: (machine: Machine.StateMachine.Any, value: unknown) => unknown
  readonly pendingMachines: Map<symbol, PendingMachine>
  readonly previousMachines: Map<symbol, unknown>
  readonly getPendingCommands: () => CommandBuffer<S>
  readonly events: Streams.Streams<unknown>
  readonly transitionEvents: Streams.Streams<Machine.TransitionSnapshot>
  readonly relationFailures: Streams.Streams<Relation.Relation.MutationFailure<Relation.Relation.Any, Root>>
  readonly droppedRelations: Streams.Streams<Relation.Relation.Dropped<Relation.Relation.Any, Root>>
  readonly hostReaders: ReturnType<typeof HostReadersInternal.make>
  readonly hasHostReaders: () => boolean
  readonly slots: WeakMap<SystemDefinition<any, any, any>, SystemSlot<S, Root>>
  readonly getSlotEpoch: () => number
  readonly allReaders: Set<ReaderState>
  readonly localSlots: ReadonlyArray<{ readonly slot: SystemSlot<S, Root>; readonly make: () => unknown }>
  readonly stateKey: (system: SystemDefinition<any, any, any>) => SystemDefinition<any, any, any>
  readonly forgetSlot: (system: SystemDefinition<any, any, any>, reader: ReaderState) => void
  readonly getFrameCount: () => number
  readonly requirements: RequirementIndex
  readonly missingIn: (
    components: ReadonlyArray<Entity.StagedComponent>,
    alsoHeld: (descriptor: Descriptor<"component", string, any>) => boolean
  ) => readonly [string, string] | undefined
  readonly assertBetweenTicks: (call: string, message: string) => void
  readonly resetVerifiedSchedules: () => void
  readonly getCp: () => RuntimeCheckpointHook | undefined
  readonly setCp: (cp: RuntimeCheckpointHook) => void
  readonly getDebug: () => RuntimeDebugController<S, Root> | undefined
  readonly succeeded: Result.Success<void>
}

export const internalsOf = (runtime: unknown): RuntimeInternals => {
  const internals = (runtime as { readonly [runtimeInternalsSymbol]?: RuntimeInternals } | null | undefined)?.[runtimeInternalsSymbol]
  if (internals === undefined) {
    throw new Error("Expected a Ritmo runtime created with Game.Runtime.make(...)")
  }
  return internals
}
