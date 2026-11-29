import { describe, expect, it } from "vitest"
import type { QueryEntity } from "@typeonce/ritmo/Query"
import { Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"

/**
 * Random runs against a plain `Map` of what the world should hold: writes,
 * failed and throwing systems, structural commands, phases, and rewinds, with
 * reads on other pages in between. After each step every query, the `changed`
 * and `added` readers, and a slot kept past its run must agree with the model.
 *
 * Example tests missed bugs here because they follow one order of operations.
 * A failure names its profile, seed, and step, and replays exactly.
 */

type Value = number | { readonly a: number; readonly tag: string } | string | symbol | null | undefined
type VecValue = { readonly x: number; readonly y: number } | string

const Cell = Descriptor.Component<Value>()("Model/Cell")
const Left = Descriptor.Component<true>()("Model/Left")
const Right = Descriptor.Component<true>()("Model/Right")
const Vec = Descriptor.Component<VecValue>()("Model/Vec")
// 32 padding tags force `High` and `HighExcl` into `heldExtra` (ordinals >= 32).
const Pads = {
  P0: Descriptor.Tag("Model/P0"), P1: Descriptor.Tag("Model/P1"), P2: Descriptor.Tag("Model/P2"), P3: Descriptor.Tag("Model/P3"),
  P4: Descriptor.Tag("Model/P4"), P5: Descriptor.Tag("Model/P5"), P6: Descriptor.Tag("Model/P6"), P7: Descriptor.Tag("Model/P7"),
  P8: Descriptor.Tag("Model/P8"), P9: Descriptor.Tag("Model/P9"), P10: Descriptor.Tag("Model/P10"), P11: Descriptor.Tag("Model/P11"),
  P12: Descriptor.Tag("Model/P12"), P13: Descriptor.Tag("Model/P13"), P14: Descriptor.Tag("Model/P14"), P15: Descriptor.Tag("Model/P15"),
  P16: Descriptor.Tag("Model/P16"), P17: Descriptor.Tag("Model/P17"), P18: Descriptor.Tag("Model/P18"), P19: Descriptor.Tag("Model/P19"),
  P20: Descriptor.Tag("Model/P20"), P21: Descriptor.Tag("Model/P21"), P22: Descriptor.Tag("Model/P22"), P23: Descriptor.Tag("Model/P23"),
  P24: Descriptor.Tag("Model/P24"), P25: Descriptor.Tag("Model/P25"), P26: Descriptor.Tag("Model/P26"), P27: Descriptor.Tag("Model/P27"),
  P28: Descriptor.Tag("Model/P28"), P29: Descriptor.Tag("Model/P29"), P30: Descriptor.Tag("Model/P30"), P31: Descriptor.Tag("Model/P31")
}
const High = Descriptor.Component<number>()("Model/High")
const HighExcl = Descriptor.Tag("Model/HighExcl")
const Root = Schema.defineRoot("Model")
const Game = Schema.bind(Schema.fragment({ components: { Cell, Left, Right, Vec, ...Pads, High, HighExcl } }), Root)
const Flow = Game.StateMachine("Model/Flow", { A: {}, B: {} })

type Id = Entity.EntityId<typeof Game.schema, typeof Root>
type Via = "left" | "right"
type FlowState = "A" | "B"

type Op =
  | { readonly kind: "read"; readonly id: Id }
  | { readonly kind: "set" | "update"; readonly via: Via; readonly id: Id; readonly value: Value }
  | { readonly kind: "vecSet" | "vecUpdate"; readonly id: Id; readonly value: VecValue }
  | { readonly kind: "highSet"; readonly id: Id; readonly value: number }
type Command =
  | { readonly kind: "spawn"; readonly value: Value; readonly vec: VecValue; readonly left: boolean; readonly right: boolean; readonly high: number | undefined; readonly highExcl: boolean }
  | { readonly kind: "spawnAndMutate"; readonly value: Value; readonly vec: VecValue; readonly nextValue: Value; readonly despawnSameRun: boolean }
  | { readonly kind: "insert"; readonly id: Id; readonly value: Value }
  | { readonly kind: "insertVec"; readonly id: Id; readonly value: VecValue }
  | { readonly kind: "removeVec"; readonly id: Id }
  | { readonly kind: "insertHigh"; readonly id: Id; readonly value: number }
  | { readonly kind: "removeHigh"; readonly id: Id }
  | { readonly kind: "toggleHighExcl"; readonly id: Id; readonly add: boolean }
  | { readonly kind: "remove" | "despawn"; readonly id: Id }
interface Plan {
  readonly ops: ReadonlyArray<Op>
  readonly commands: ReadonlyArray<Command>
  readonly outcome: "ok" | "fail" | "throw"
  /** Each written entity's value before this plan's first write to it. */
  readonly saved: Map<Id, Value>
  readonly savedVec: Map<Id, VecValue>
  readonly savedHigh: Map<Id, number>
}

const WriteLeft = Game.Query({ selection: { x: Game.Query.write(Cell) }, with: [Left] })
const WriteRight = Game.Query({ selection: { x: Game.Query.write(Cell) }, with: [Right] })
const ReadLeft = Game.Query({ selection: { x: Game.Query.read(Cell) }, with: [Left] })
const ReadRight = Game.Query({ selection: { x: Game.Query.read(Cell) }, with: [Right] })
const WriteVec = Game.Query({ selection: { v: Game.Query.write(Vec) } })
const ReadVec = Game.Query({ selection: { v: Game.Query.read(Vec) } })
const OptVec = Game.Query({ selection: { v: Game.Query.optional(Vec) } })
const WriteHigh = Game.Query({ selection: { h: Game.Query.write(High) }, without: [HighExcl] })
const ReadHigh = Game.Query({ selection: { h: Game.Query.read(High) }, without: [HighExcl] })
const ReadHighShared = Game.Query({ selection: { h: Game.Query.read(High) }, without: [HighExcl] })
const Everyone = Game.Query({ selection: { x: Game.Query.optional(Cell) } })
const Holders = Game.Query({ selection: { x: Game.Query.read(Cell) } })
const Changed = Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] })
const ChangedPeer = Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] })
const ChangedVec = Game.Query({ selection: { v: Game.Query.read(Vec) }, filters: [Game.Query.changed(Vec)] })
const ChangedVecPeer = Game.Query({ selection: { v: Game.Query.read(Vec) }, filters: [Game.Query.changed(Vec)] })
const Added = Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.added(Cell)] })

const access = {
  queries: {
    writeLeft: WriteLeft,
    writeRight: WriteRight,
    readLeft: ReadLeft,
    readRight: ReadRight,
    writeVec: WriteVec,
    readVec: ReadVec,
    writeHigh: WriteHigh,
    everyone: Everyone,
    holders: Holders
  },
  commands: Game.System.commands(
    Game.System.spawns(Cell, Left, Right, Vec, High, HighExcl),
    Game.System.inserts(Cell, Vec, High, HighExcl),
    Game.System.removes(Cell, Vec, High, HighExcl),
    Game.System.despawns(Cell)
  )
}

const LeftValues = Game.Inspector("Model/LeftValues", { queries: { q: ReadLeft } }, ({ queries }) => {
  const { x } = queries.q.data
  return queries.q.each().map((entity) => [entity.id, x.get(entity)] as const)
})
const RightValues = Game.Inspector("Model/RightValues", { queries: { q: ReadRight } }, ({ queries }) => {
  const { x } = queries.q.data
  return queries.q.each().map((entity) => [entity.id, x.get(entity)] as const)
})
const VecValues = Game.Inspector("Model/VecValues", { queries: { q: ReadVec } }, ({ queries }) => {
  const { v } = queries.q.data
  return queries.q.each().map((entity) => [entity.id, v.get(entity)] as const)
})
const OptionalVecValues = Game.Inspector("Model/OptVecValues", { queries: { q: OptVec } }, ({ queries }) => {
  const { v } = queries.q.data
  return queries.q.each().map((entity) => ({ id: entity.id, has: v.has(entity), value: v.get(entity) }))
})
const HighValuesA = Game.Inspector("Model/HighValuesA", { queries: { q: ReadHigh } }, ({ queries }) => {
  const { h } = queries.q.data
  return queries.q.each().map((entity) => [entity.id, h.get(entity)] as const)
})
const HighValuesB = Game.Inspector("Model/HighValuesB", { queries: { q: ReadHighShared } }, ({ queries }) => {
  const { h } = queries.q.data
  return queries.q.each().map((entity) => [entity.id, h.get(entity)] as const)
})
const Optional = Game.Inspector("Model/Optional", { queries: { q: Everyone } }, ({ queries }) => {
  const { x } = queries.q.data
  return queries.q.each().map((entity) => ({ id: entity.id, has: x.has(entity), value: x.get(entity) }))
})

/** The same change test as the runtime's: `NaN` equals itself, `0` equals `-0`. */
const numDiffers = (a: number, b: number) => a !== b && (a === a || b === b)
const differs = (a: Value, b: Value) => a !== b && (a === a || b === b)
const vecDiffers = (a: VecValue | undefined, b: VecValue | undefined): boolean => {
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    return numDiffers(a.x, b.x) || numDiffers(a.y, b.y)
  }
  return a !== b
}
const vecSame = (got: VecValue | undefined, want: VecValue | undefined): boolean => {
  if (Object.is(got, want)) return true
  if (typeof got === "object" && got !== null && typeof want === "object" && want !== null) {
    return Object.is(got.x, want.x) && Object.is(got.y, want.y)
  }
  return false
}

const random = (seed: number) => {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, below: (count: number) => Math.floor(next() * count) }
}

interface Profile {
  readonly name: string
  readonly debug: boolean
  /** Whether `Vec` stays pure flat numeric `{ x, y }` (testing SoA) or demotes mid-run to `"demoted"`. */
  readonly demoteVec: boolean
  /** Decides which array of a page holds what: numbers, other values, or both. */
  readonly first: (rng: ReturnType<typeof random>, objects: ReadonlyArray<Value>, index: number) => Value
  readonly written: (rng: ReturnType<typeof random>, objects: ReadonlyArray<Value>) => Value
  /** Written by the later systems of a phase that will fail: a page may hold what it never held before. */
  readonly doomed: (rng: ReturnType<typeof random>, objects: ReadonlyArray<Value>) => Value
}

const symbol = Symbol("value")
const mixed: Profile["written"] = (rng, objects) => {
  const roll = rng.next()
  if (roll < 0.45) return rng.below(50)
  if (roll < 0.5) return Number.NaN
  if (roll < 0.53) return -0
  if (roll < 0.85) return objects[rng.below(objects.length)]
  if (roll < 0.9) return undefined
  if (roll < 0.94) return symbol
  if (roll < 0.97) return `s${rng.below(2)}`
  return null
}
const numbers: Profile["written"] = (rng) => rng.below(50)
const onlyObjects: Profile["written"] = (rng, objects) => objects[rng.below(objects.length)]

const randomCoord = (rng: ReturnType<typeof random>): number => {
  const roll = rng.next()
  if (roll < 0.08) return Number.NaN
  if (roll < 0.14) return -0
  return rng.below(40) - 20
}
const randomVec = (rng: ReturnType<typeof random>, allowDemote: boolean): VecValue => {
  if (allowDemote && rng.next() < 0.06) return `demoted-${rng.below(3)}`
  return { x: randomCoord(rng), y: randomCoord(rng) }
}

const profiles: ReadonlyArray<Profile> = [
  { name: "mixed values", debug: false, demoteVec: false, first: mixed, written: mixed, doomed: mixed },
  // A query picks its slots from its first entity: number slots here, over pages that hold no numbers.
  { name: "numbers only in a failed phase", debug: false, demoteVec: false, first: (rng, objects, index) => index < 2 ? index : onlyObjects(rng, objects), written: onlyObjects, doomed: mixed },
  { name: "numbers only", debug: false, demoteVec: false, first: numbers, written: numbers, doomed: numbers },
  { name: "flat numeric structs with demotion", debug: false, demoteVec: true, first: numbers, written: numbers, doomed: mixed },
  { name: "a debug runtime", debug: true, demoteVec: false, first: mixed, written: mixed, doomed: mixed }
]

const INITIAL = 800
const MAX_ENTITIES = 1100
const SEEDS = 4
const STEPS = 100

const simulate = (profile: Profile, seed: number, steps: number) => {
  const rng = random(seed)
  const objects: ReadonlyArray<Value> = [{ a: 1, tag: "o1" }, { a: 2, tag: "o2" }, { a: 3, tag: "o3" }]

  // The model. An entity lacking `Cell` is alive with no entry in `values`.
  let sides = new Map<Id, { readonly left: boolean; readonly right: boolean }>()
  let values = new Map<Id, Value>()
  let vecValues = new Map<Id, VecValue>()
  let highValues = new Map<Id, number>()
  let highExclSet = new Set<Id>()
  let pendingChanged = new Set<Id>()
  let pendingVecChanged = new Set<Id>()
  let pendingAdded = new Set<Id>()
  let flow = "A" as FlowState
  let vecDemoted = profile.debug

  const problems: Array<string> = []
  const compare = (where: string, got: Value, want: Value) => {
    if (!Object.is(got, want)) problems.push(`${where}: got ${String(got)}, want ${String(want)}`)
  }
  const compareVec = (where: string, got: VecValue | undefined, want: VecValue | undefined) => {
    if (!vecSame(got, want)) problems.push(`${where}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  }

  const runtime = Game.Runtime.make({
    services: Game.Runtime.services(),
    machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "A" })),
    ...(profile.debug ? { debug: { hostClock: HostClock.test() } } : {})
  }).value

  const savedVecBoxed = new Set<Id>()
  const applyPlan = (plan: Plan) => {
    if (plan.outcome !== "ok") {
      for (const [id, value] of plan.saved) values.set(id, value)
      for (const [id, value] of plan.savedVec) vecValues.set(id, value)
      for (const [id, value] of plan.savedHigh) highValues.set(id, value)
      savedVecBoxed.clear()
      return
    }
    for (const [id, value] of plan.saved) if (differs(value, values.get(id))) pendingChanged.add(id)
    for (const [id, value] of plan.savedVec) {
      const next = vecValues.get(id)
      // Once demoted (or in debug mode), subsequent boxed writes compare by reference.
      if (savedVecBoxed.has(id) ? value !== next : vecDiffers(value, next)) pendingVecChanged.add(id)
    }
    savedVecBoxed.clear()
  }

  const worker = (name: string, nextPlan: () => Plan, after: (plan: Plan) => void) =>
    Game.System(name, access, ({ commands, queries }) => {
      const plan = nextPlan()
      const left = queries.writeLeft.data
      const right = queries.writeRight.data
      const readLeft = queries.readLeft.data
      const readRight = queries.readRight.data
      const writeVec = queries.writeVec.data
      const readVec = queries.readVec.data
      const writeHigh = queries.writeHigh.data
      const verify = <E>(
        label: string,
        id: Id,
        member: boolean,
        found: { readonly ok: true; readonly value: E } | { readonly ok: false },
        read: (entity: E) => Value
      ) => {
        if (found.ok !== member) problems.push(`${label} get(${id}): ok ${found.ok}, want ${member}`)
        else if (found.ok) compare(`${label} read of ${id}`, read(found.value), values.get(id))
      }
      for (const op of plan.ops) {
        if (op.kind === "read") {
          const side = sides.get(op.id)
          const hasLeft = values.has(op.id) && side?.left === true
          const hasRight = values.has(op.id) && side?.right === true
          verify("write left", op.id, hasLeft, queries.writeLeft.get(op.id), (entity) => left.x.get(entity))
          verify("write right", op.id, hasRight, queries.writeRight.get(op.id), (entity) => right.x.get(entity))
          verify("read left", op.id, hasLeft, queries.readLeft.get(op.id), (entity) => readLeft.x.get(entity))
          verify("read right", op.id, hasRight, queries.readRight.get(op.id), (entity) => readRight.x.get(entity))
          const foundVec = queries.readVec.get(op.id)
          if (foundVec.ok !== vecValues.has(op.id)) problems.push(`readVec get(${op.id}): ok ${foundVec.ok}, want ${vecValues.has(op.id)}`)
          else if (foundVec.ok) compareVec(`readVec of ${op.id}`, readVec.v.get(foundVec.value), vecValues.get(op.id))
          continue
        }
        if (op.kind === "vecSet" || op.kind === "vecUpdate") {
          const found = queries.writeVec.get(op.id)
          if (!found.ok) continue
          if (!plan.savedVec.has(op.id)) plan.savedVec.set(op.id, vecValues.get(op.id)!)
          if (typeof op.value === "string") vecDemoted = true
          if (vecDemoted) savedVecBoxed.add(op.id)
          vecValues.set(op.id, op.value)
          if (op.kind === "vecSet") writeVec.v.set(found.value, op.value)
          else writeVec.v.update(found.value, () => op.value)
          continue
        }
        if (op.kind === "highSet") {
          const found = queries.writeHigh.get(op.id)
          if (!found.ok) continue
          if (!plan.savedHigh.has(op.id)) plan.savedHigh.set(op.id, highValues.get(op.id)!)
          highValues.set(op.id, op.value)
          writeHigh.h.set(found.value, op.value)
          continue
        }
        if (op.kind === "set" || op.kind === "update") {
          const save = () => {
            if (!plan.saved.has(op.id)) plan.saved.set(op.id, values.get(op.id))
            values.set(op.id, op.value)
          }
          if (op.via === "left") {
            const found = queries.writeLeft.get(op.id)
            if (!found.ok) continue
            save()
            if (op.kind === "set") left.x.set(found.value, op.value)
            else left.x.update(found.value, () => op.value)
          } else {
            const found = queries.writeRight.get(op.id)
            if (!found.ok) continue
            save()
            if (op.kind === "set") right.x.set(found.value, op.value)
            else right.x.update(found.value, () => op.value)
          }
        }
      }
      for (const command of plan.commands) {
        if (command.kind === "spawn") {
          const entries: Array<readonly [any, any]> = [[Cell, command.value], [Vec, command.vec]]
          if (command.left) entries.push([Left, true])
          if (command.right) entries.push([Right, true])
          if (command.high !== undefined) entries.push([High, command.high])
          if (command.highExcl) entries.push([HighExcl, {}])
          const id = commands.spawn((Game.Command.spawn as (...args: Array<any>) => any)(...entries))
          if (plan.outcome === "ok") {
            if (typeof command.vec === "string") vecDemoted = true
            sides.set(id, { left: command.left, right: command.right })
            values.set(id, command.value)
            vecValues.set(id, command.vec)
            if (command.high !== undefined) highValues.set(id, command.high)
            if (command.highExcl) highExclSet.add(id)
            pendingChanged.add(id)
            pendingVecChanged.add(id)
            pendingAdded.add(id)
          }
          continue
        }
        if (command.kind === "spawnAndMutate") {
          const id = commands.spawn(Game.Command.spawn([Cell, command.value], [Vec, command.vec], [Left, true]))
          commands.insert(id, [Cell, command.nextValue])
          if (command.despawnSameRun) {
            commands.despawn(id)
          } else if (plan.outcome === "ok") {
            if (typeof command.vec === "string") vecDemoted = true
            sides.set(id, { left: true, right: false })
            values.set(id, command.nextValue)
            vecValues.set(id, command.vec)
            pendingChanged.add(id)
            pendingVecChanged.add(id)
            pendingAdded.add(id)
          }
          continue
        }
        if (command.kind === "despawn") {
          const found = queries.holders.get(command.id)
          if (found.ok) commands.despawn(found.value)
          else problems.push(`despawn's target ${command.id} is missing`)
          continue
        }
        const found = queries.everyone.get(command.id)
        if (!found.ok) problems.push(`a command's target ${command.id} is missing`)
        else if (command.kind === "insert") commands.insert(found.value, [Cell, command.value])
        else if (command.kind === "insertVec") commands.insert(found.value, [Vec, command.value])
        else if (command.kind === "removeVec") commands.remove(found.value, Vec)
        else if (command.kind === "insertHigh") commands.insert(found.value, [High, command.value])
        else if (command.kind === "removeHigh") commands.remove(found.value, High)
        else if (command.kind === "toggleHighExcl") {
          if (command.add) commands.insert(found.value, [HighExcl, {}])
          else commands.remove(found.value, HighExcl)
        } else commands.remove(found.value, Cell)
      }
      after(plan)
      if (plan.outcome === "fail") return Result.failure("Model/Rejected" as const)
      if (plan.outcome === "throw") throw new Error("Model/Defect")
      return undefined
    })

  let plan: Plan = { ops: [], commands: [], outcome: "ok", saved: new Map(), savedVec: new Map(), savedHigh: new Map() }
  const Run = worker("Model/Run", () => plan, () => {})

  // Each system of a phase takes its own plan, and the model follows it as it runs.
  let phasePlans: Array<Plan> = []
  const phaseWorker = (name: string) => worker(name, () => phasePlans.shift()!, applyPlan)
  const phase = [phaseWorker("Model/Phase1"), phaseWorker("Model/Phase2"), phaseWorker("Model/Phase3")] as const
  const transitions = Game.Schedule.transitions(Game.Schedule.onExit(Flow, "A", phase), Game.Schedule.onExit(Flow, "B", phase))
  const Toggle = Game.System("Model/Toggle", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
    nextMachines.flow.set({ _tag: flow === "A" ? "B" : "A" })
  })

  let seenChanged: ReadonlyArray<Id> = []
  let seenChangedPeer: ReadonlyArray<Id> = []
  let seenVecChanged: ReadonlyArray<Id> = []
  let seenVecChangedPeer: ReadonlyArray<Id> = []
  let seenAdded: ReadonlyArray<Id> = []
  const Reader = Game.System("Model/Reader", { queries: { changed: Changed, changedVec: ChangedVec, added: Added } }, ({ queries }) => {
    seenChanged = queries.changed.each().map((entity) => entity.id)
    seenVecChanged = queries.changedVec.each().map((entity) => entity.id)
    seenAdded = queries.added.each().map((entity) => entity.id)
  })
  const PeerReader = Game.System("Model/PeerReader", { queries: { changed: ChangedPeer, changedVec: ChangedVecPeer } }, ({ queries }) => {
    seenChangedPeer = queries.changed.each().map((entity) => entity.id)
    seenVecChangedPeer = queries.changedVec.each().map((entity) => entity.id)
  })
  const readers = Game.Schedule(Reader, PeerReader)

  // Slots from a run where the query was empty: valid when `data` is read again, stale after that run.
  type LeftEntity = QueryEntity<typeof Game.schema, typeof WriteLeft>
  let keptGet: ((entity: LeftEntity) => Value) | undefined
  let keptSet: ((entity: LeftEntity, value: Value) => void) | undefined
  let keptEntity: LeftEntity | undefined
  const Keep = Game.System("Model/Keep", { queries: { left: WriteLeft } }, ({ queries }) => {
    const { x } = queries.left.data
    keptGet = (entity) => x.get(entity)
    keptSet = (entity, value) => x.set(entity, value)
  })
  const UseKept = Game.System("Model/UseKept", { queries: { left: WriteLeft } }, ({ queries }) => {
    void queries.left.data
    keptEntity = queries.left.each()[0]
    if (keptEntity === undefined) return
    const current = values.get(keptEntity.id)
    compare("slot kept from an empty run", keptGet!(keptEntity), current)
    keptSet!(keptEntity, current)
  })

  const check = (where: string) => {
    const before = problems.length
    const compareRows = (label: string, got: ReadonlyArray<readonly [Id, Value]>, member: (id: Id) => boolean) => {
      const want = [...values].filter(([id]) => member(id))
      if (got.length !== want.length) problems.push(`${label}: ${got.length} entities, want ${want.length}`)
      else for (const [id, value] of got) compare(`${label} of ${id}`, value, values.get(id))
      for (const [id] of got) if (!member(id)) problems.push(`${label}: holds ${id}, which should not match`)
    }
    compareRows("left", runtime.inspect(LeftValues), (id) => values.has(id) && sides.get(id)?.left === true)
    compareRows("right", runtime.inspect(RightValues), (id) => values.has(id) && sides.get(id)?.right === true)
    const optional = runtime.inspect(Optional)
    if (optional.length !== sides.size) problems.push(`optional: ${optional.length} entities, want ${sides.size}`)
    for (const row of optional) {
      if (row.has !== values.has(row.id)) problems.push(`optional has(${row.id}): ${row.has}`)
      compare(`optional get of ${row.id}`, row.value, values.get(row.id))
    }

    // Verify flat numeric SoA struct (`Vec`) + optional `Vec` + >32 ordinal (`High`, `without: [HighExcl]`) across shared StructuralCaches.
    const gotVec = runtime.inspect(VecValues)
    if (gotVec.length !== vecValues.size) problems.push(`vec: ${gotVec.length} entities, want ${vecValues.size}`)
    else for (const [id, v] of gotVec) compareVec(`vec of ${id}`, v, vecValues.get(id))
    const gotOptVec = runtime.inspect(OptionalVecValues)
    if (gotOptVec.length !== sides.size) problems.push(`optVec: ${gotOptVec.length} entities, want ${sides.size}`)
    for (const row of gotOptVec) {
      if (row.has !== vecValues.has(row.id)) problems.push(`optVec has(${row.id}): ${row.has}`)
      compareVec(`optVec get of ${row.id}`, row.value, vecValues.get(row.id))
    }
    const wantHigh = [...highValues].filter(([id]) => !highExclSet.has(id))
    for (const [label, gotHigh] of [["highA", runtime.inspect(HighValuesA)], ["highB", runtime.inspect(HighValuesB)]] as const) {
      if (gotHigh.length !== wantHigh.length) problems.push(`${label}: ${gotHigh.length} entities, want ${wantHigh.length}`)
      else for (const [id, h] of gotHigh) if (!Object.is(h, highValues.get(id))) problems.push(`${label} of ${id}: got ${h}, want ${highValues.get(id)}`)
      for (const [id] of gotHigh) if (highExclSet.has(id) || !highValues.has(id)) problems.push(`${label}: unexpected ${id}`)
    }

    runtime.tick(readers)
    const ids = (from: Iterable<Id>) => [...from].filter((id) => values.has(id)).sort((a, b) => a - b).join()
    const vecIds = (from: Iterable<Id>) => [...from].filter((id) => vecValues.has(id)).sort((a, b) => a - b).join()
    if (ids(seenChanged) !== ids(pendingChanged)) problems.push(`changed: got ${ids(seenChanged)}, want ${ids(pendingChanged)}`)
    if (ids(seenChangedPeer) !== ids(pendingChanged)) problems.push(`changedPeer: got ${ids(seenChangedPeer)}, want ${ids(pendingChanged)}`)
    if (vecIds(seenVecChanged) !== vecIds(pendingVecChanged)) problems.push(`vecChanged: got ${vecIds(seenVecChanged)}, want ${vecIds(pendingVecChanged)}`)
    if (vecIds(seenVecChangedPeer) !== vecIds(pendingVecChanged)) problems.push(`vecChangedPeer: got ${vecIds(seenVecChangedPeer)}, want ${vecIds(pendingVecChanged)}`)
    if (ids(seenAdded) !== ids(pendingAdded)) problems.push(`added: got ${ids(seenAdded)}, want ${ids(pendingAdded)}`)
    pendingChanged = new Set()
    pendingVecChanged = new Set()
    pendingAdded = new Set()

    runtime.tick(Game.Schedule(UseKept))
    const entity = keptEntity
    if (entity !== undefined) {
      expectStale("get", () => keptGet!(entity))
      expectStale("set", () => keptSet!(entity, values.get(entity.id)))
    }
    if (problems.length > before) throw new Error(`${where}\n${problems.slice(before, before + 8).join("\n")}`)
  }
  const expectStale = (label: string, use: () => void) => {
    try {
      use()
      problems.push(`a kept slot's ${label} worked after its run`)
    } catch (error) {
      if (!/was used after the run/.test(String(error))) throw error
    }
  }

  const someId = () => {
    const ids = [...sides.keys()]
    return ids[rng.below(ids.length)]
  }
  const onPage = (id: Id) => [...sides.keys()].filter((other) => other >> 8 === id >> 8)

  const writesPlan = (outcome: Plan["outcome"], written = profile.written, allowVecDemote = profile.demoteVec): Plan => {
    const ops: Array<Op> = []
    const commands: Array<Command> = []
    const write = (id: Id): Op => {
      const roll = rng.next()
      return {
        kind: roll < 0.9 ? "set" : "update",
        via: sides.get(id)?.left === true && (rng.next() < 0.5 || sides.get(id)?.right !== true) ? "left" : "right",
        id,
        value: rng.next() < 0.1 ? values.get(id) : written(rng, objects)
      }
    }
    const anchor = someId()
    if (anchor === undefined) return { ops, commands, outcome, saved: new Map(), savedVec: new Map(), savedHigh: new Map() }
    const page = onPage(anchor)
    const count = 1 + rng.below(rng.next() < 0.1 ? 300 : 12)
    for (let index = 0; index < count; index++) {
      const id = rng.next() < 0.6 ? page[rng.below(page.length)]! : someId()!
      const kindRoll = rng.next()
      if (kindRoll < 0.2 && vecValues.has(id)) {
        const cur = vecValues.get(id)!
        const nextVec = rng.next() < 0.15
          ? (typeof cur === "object" && cur !== null ? { x: cur.x, y: cur.y } : cur)
          : randomVec(rng, allowVecDemote)
        ops.push({ kind: rng.next() < 0.5 ? "vecSet" : "vecUpdate", id, value: nextVec })
      } else if (kindRoll < 0.3 && highValues.has(id) && !highExclSet.has(id)) {
        ops.push({ kind: "highSet", id, value: rng.below(100) })
      } else {
        ops.push(rng.next() < 0.25 || !values.has(id) ? { kind: "read", id } : write(id))
      }
    }
    // Failing/throwing systems also queue commands to prove the flat CommandBuffer drops them on rollback.
    if (outcome !== "ok" && rng.next() < 0.5) {
      commands.push({ kind: "spawn", value: 999, vec: { x: 9, y: 9 }, left: true, right: true, high: 42, highExcl: false })
      commands.push({ kind: "spawnAndMutate", value: 1, vec: { x: 1, y: 1 }, nextValue: 2, despawnSameRun: false })
    }
    return { ops, commands, outcome, saved: new Map(), savedVec: new Map(), savedHigh: new Map() }
  }

  const structuralPlan = (): Plan => {
    const commands: Array<Command> = []
    // Commands run after the system: despawn proves `Cell` by what the entity holds now.
    const holding = new Set(values.keys())
    const anchor = someId()
    const page = anchor === undefined ? [] : onPage(anchor)
    const emptying = rng.next() < 0.25
    const targets = emptying ? page : Array.from({ length: 1 + rng.below(rng.next() < 0.1 ? 260 : 6) }, () => page[rng.below(page.length)]!).filter((id) => id !== undefined)
    for (const id of targets) {
      if (!sides.has(id)) continue
      const roll = rng.next()
      if (emptying || roll < 0.32) {
        if (values.has(id)) {
          commands.push({ kind: "remove", id })
          values.delete(id)
          pendingChanged.delete(id)
          pendingAdded.delete(id)
        }
      } else if (roll < 0.58) {
        const value = profile.written(rng, objects)
        commands.push({ kind: "insert", id, value })
        if (!values.has(id)) pendingAdded.add(id)
        values.set(id, value)
        pendingChanged.add(id)
      } else if (roll < 0.68) {
        if (vecValues.has(id) && rng.next() < 0.5) {
          commands.push({ kind: "removeVec", id })
          vecValues.delete(id)
          pendingVecChanged.delete(id)
        } else {
          const nextVec = randomVec(rng, profile.demoteVec)
          if (typeof nextVec === "string") vecDemoted = true
          commands.push({ kind: "insertVec", id, value: nextVec })
          vecValues.set(id, nextVec)
          pendingVecChanged.add(id)
        }
      } else if (roll < 0.78) {
        if (highValues.has(id) && rng.next() < 0.4) {
          commands.push({ kind: "removeHigh", id })
          highValues.delete(id)
        } else if (rng.next() < 0.5) {
          const add = !highExclSet.has(id)
          commands.push({ kind: "toggleHighExcl", id, add })
          if (add) highExclSet.add(id)
          else highExclSet.delete(id)
        } else {
          const nextHigh = rng.below(100)
          commands.push({ kind: "insertHigh", id, value: nextHigh })
          highValues.set(id, nextHigh)
        }
      } else if (roll < 0.88) {
        if (!holding.has(id)) continue
        commands.push({ kind: "despawn", id })
        sides.delete(id)
        values.delete(id)
        vecValues.delete(id)
        highValues.delete(id)
        highExclSet.delete(id)
        pendingChanged.delete(id)
        pendingVecChanged.delete(id)
        pendingAdded.delete(id)
      } else if (sides.size < MAX_ENTITIES) {
        if (rng.next() < 0.35) {
          commands.push({
            kind: "spawnAndMutate",
            value: profile.written(rng, objects),
            vec: randomVec(rng, false),
            nextValue: profile.written(rng, objects),
            despawnSameRun: rng.next() < 0.5
          })
        } else {
          commands.push({
            kind: "spawn",
            value: profile.written(rng, objects),
            vec: randomVec(rng, false),
            left: rng.next() < 0.9,
            right: true,
            high: rng.next() < 0.5 ? rng.below(100) : undefined,
            highExcl: rng.next() < 0.25
          })
        }
      }
    }
    return { ops: [], commands, outcome: "ok", saved: new Map(), savedVec: new Map(), savedHigh: new Map() }
  }

  // Every query is empty in the first run.
  runtime.tick(Game.Schedule(Keep))
  plan = {
    ops: [],
    commands: Array.from({ length: INITIAL }, (_, index): Command => ({
      kind: "spawn",
      value: profile.first(rng, objects, index),
      vec: { x: index - 400, y: index * 0.5 },
      left: index % 8 !== 0,
      right: index % 8 !== 1,
      high: index % 3 === 0 ? index : undefined,
      highExcl: index % 9 === 0
    })),
    outcome: "ok",
    saved: new Map(),
    savedVec: new Map(),
    savedHigh: new Map()
  }
  runtime.tick(Game.Schedule(Run, Game.Schedule.applyDeferred()))
  check(`${profile.name}, seed ${seed}, setup`)

  const marks: Array<{
    readonly checkpoint: ReturnType<typeof runtime.checkpoint>
    readonly sides: typeof sides
    readonly values: typeof values
    readonly vecValues: typeof vecValues
    readonly highValues: typeof highValues
    readonly highExclSet: typeof highExclSet
    readonly flow: FlowState
  }> = []

  for (let step = 0; step < steps; step++) {
    const where = `${profile.name}, seed ${seed}, step ${step}`
    const roll = rng.next()
    if (roll < 0.35) {
      // Occasionally checkpoint right after check()'s readers (so since === frameStart),
      // run Write + Reader + PeerReader in ONE tick (populating changedCache for [pos0, pos1)),
      // then rewind to the checkpoint: check()'s tick(readers) re-queries the exact same
      // [pos0, pos1) range and catches any missing changedCache invalidation on rewind.
      if (rng.next() < 0.2) {
        const preCp = runtime.checkpoint(readers)
        const preValues = new Map(values)
        const preVec = new Map(vecValues)
        const preHigh = new Map(highValues)
        plan = writesPlan("ok")
        runtime.tick(Game.Schedule(Run, Reader, PeerReader))
        applyPlan(plan)
        expect(runtime.rewind(preCp).ok, `${where} (pre-write rewind)`).toBe(true)
        values = preValues
        vecValues = preVec
        highValues = preHigh
        pendingChanged = new Set()
        pendingVecChanged = new Set()
        pendingAdded = new Set()
      } else {
        plan = writesPlan("ok")
        runtime.tick(Game.Schedule(Run))
        applyPlan(plan)
      }
    } else if (roll < 0.5) {
      plan = writesPlan("fail")
      expect(runtime.tick(Game.Schedule(Run, Game.Schedule.applyDeferred())).ok, where).toBe(false)
      // Flush any leaked ghost commands if rollback failed to truncate the flat CommandBuffer.
      runtime.tick(Game.Schedule(Game.Schedule.applyDeferred()))
      applyPlan(plan)
    } else if (roll < 0.55) {
      plan = writesPlan("throw")
      expect(() => runtime.tick(Game.Schedule(Run)), where).toThrow("Model/Defect")
      runtime.tick(Game.Schedule(Game.Schedule.applyDeferred()))
      applyPlan(plan)
    } else if (roll < 0.7) {
      const fails = rng.next() < 0.7
      const valuesBefore = new Map(values)
      const vecBefore = new Map(vecValues)
      const highBefore = new Map(highValues)
      const changedBefore = new Set(pendingChanged)
      const vecChangedBefore = new Set(pendingVecChanged)
      // A page's first commit in the phase saves it: only a later system's number finds it saved with no numbers.
      const later = fails ? profile.doomed : profile.written
      phasePlans = [writesPlan("ok"), writesPlan("ok", later), writesPlan(fails ? "fail" : "ok", later)]
      const result = runtime.tick(Game.Schedule(Toggle, Game.Schedule.applyStateTransitions(transitions)))
      expect(result.ok, where).toBe(!fails)
      if (fails) {
        // A failed phase undoes its systems' writes; its transition stays queued, and runs in the next one.
        values = valuesBefore
        vecValues = vecBefore
        highValues = highBefore
        pendingChanged = changedBefore
        pendingVecChanged = vecChangedBefore
        check(`${where}, after the phase failed`)
        phasePlans = [writesPlan("ok"), writesPlan("ok"), writesPlan("ok")]
        expect(runtime.tick(Game.Schedule(Game.Schedule.applyStateTransitions(transitions))).ok, where).toBe(true)
      }
      flow = flow === "A" ? "B" : "A"
    } else if (roll < 0.85) {
      plan = structuralPlan()
      runtime.tick(Game.Schedule(Run, Game.Schedule.applyDeferred()))
    } else if (roll < 0.93) {
      marks.push({
        checkpoint: runtime.checkpoint(readers),
        sides: new Map(sides),
        values: new Map(values),
        vecValues: new Map(vecValues),
        highValues: new Map(highValues),
        highExclSet: new Set(highExclSet),
        flow
      })
      if (marks.length > 8) marks.shift()
    } else if (marks.length > 0) {
      const at = rng.below(marks.length)
      const mark = marks[at]!
      expect(runtime.rewind(mark.checkpoint).ok, where).toBe(true)
      marks.length = at + 1
      sides = new Map(mark.sides)
      values = new Map(mark.values)
      vecValues = new Map(mark.vecValues)
      highValues = new Map(mark.highValues)
      highExclSet = new Set(mark.highExclSet)
      flow = mark.flow
      pendingChanged = new Set()
      pendingVecChanged = new Set()
      pendingAdded = new Set()
    }
    check(where)
  }
}

describe("component storage against a model", () => {
  it.each(profiles)("agrees with the model through random runs: $name", (profile) => {
    for (let seed = 1; seed <= SEEDS; seed++) simulate(profile, seed, STEPS)
  }, 60_000)

  // Once a query filters on `changed`, commits log each change and skip this path, so the model cannot reach it.
  it("stamps changes when a commit writes whole words, with no change log yet", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const Spawn = Game.System("Model/SpawnNumbers", { commands: Game.System.commands(Game.System.spawns(Cell, Left)) }, ({ commands }) => {
      for (let index = 0; index < 300; index++) commands.spawn(Game.Command.spawn([Cell, index], [Left, true]))
    })
    const Write = Game.System("Model/WriteAll", { queries: { all: WriteLeft } }, ({ queries }) => {
      const { x } = queries.all.data
      for (const entity of queries.all.each()) {
        const current = x.get(entity)
        if (entity.id % 10 === 0 && typeof current === "number") x.set(entity, current + 1)
        else x.set(entity, entity.id % 10 === 1 ? Number.NaN : current)
      }
    })
    let reading = false
    let seen: ReadonlyArray<number> = []
    const Reader = Game.System("Model/LateReader", { queries: { changed: Changed } }, ({ queries }) => {
      if (reading) seen = queries.changed.each().map((entity) => entity.id)
    })
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
    runtime.tick(Game.Schedule(Write))
    runtime.tick(Game.Schedule(Reader))
    // Only the multiples of 10 differ now: a slot that stays `NaN` did not change, nor did one written its own value.
    runtime.tick(Game.Schedule(Write))
    reading = true
    runtime.tick(Game.Schedule(Reader))
    expect(seen).toEqual(Array.from({ length: 30 }, (_, index) => (index + 1) * 10))
  })

  it("handles >32 components (heldMask + heldExtra) across queries, mutations, and rewinds", () => {
    const C0 = Descriptor.Component<number>()("Over32/C0")
    const C31 = Descriptor.Component<number>()("Over32/C31")
    const C32 = Descriptor.Component<number>()("Over32/C32")
    const C37 = Descriptor.Component<number>()("Over32/C37")
    const C39 = Descriptor.Component<number>()("Over32/C39")
    const extra = {
      C1: Descriptor.Tag("Over32/C1"), C2: Descriptor.Tag("Over32/C2"), C3: Descriptor.Tag("Over32/C3"), C4: Descriptor.Tag("Over32/C4"),
      C5: Descriptor.Tag("Over32/C5"), C6: Descriptor.Tag("Over32/C6"), C7: Descriptor.Tag("Over32/C7"), C8: Descriptor.Tag("Over32/C8"),
      C9: Descriptor.Tag("Over32/C9"), C10: Descriptor.Tag("Over32/C10"), C11: Descriptor.Tag("Over32/C11"), C12: Descriptor.Tag("Over32/C12"),
      C13: Descriptor.Tag("Over32/C13"), C14: Descriptor.Tag("Over32/C14"), C15: Descriptor.Tag("Over32/C15"), C16: Descriptor.Tag("Over32/C16"),
      C17: Descriptor.Tag("Over32/C17"), C18: Descriptor.Tag("Over32/C18"), C19: Descriptor.Tag("Over32/C19"), C20: Descriptor.Tag("Over32/C20"),
      C21: Descriptor.Tag("Over32/C21"), C22: Descriptor.Tag("Over32/C22"), C23: Descriptor.Tag("Over32/C23"), C24: Descriptor.Tag("Over32/C24"),
      C25: Descriptor.Tag("Over32/C25"), C26: Descriptor.Tag("Over32/C26"), C27: Descriptor.Tag("Over32/C27"), C28: Descriptor.Tag("Over32/C28"),
      C29: Descriptor.Tag("Over32/C29"), C30: Descriptor.Tag("Over32/C30"),
      C33: Descriptor.Tag("Over32/C33"), C34: Descriptor.Tag("Over32/C34"), C35: Descriptor.Tag("Over32/C35"), C36: Descriptor.Tag("Over32/C36"),
      C38: Descriptor.Tag("Over32/C38")
    }
    const BigRoot = Schema.defineRoot("Over32")
    const BigGame = Schema.bind(Schema.fragment({ components: { C0, ...extra, C31, C32, C37, C39 } }), BigRoot)
    const runtime = BigGame.Runtime.make({ services: BigGame.Runtime.services() }).value

    const QWriteHigh = BigGame.Query({
      selection: { lo: BigGame.Query.read(C0), hi: BigGame.Query.write(C37) },
      without: [C39]
    })
    const QReadHigh = BigGame.Query({
      selection: { lo: BigGame.Query.read(C0), hi: BigGame.Query.read(C37) },
      without: [C39]
    })
    const Spawn = BigGame.System("Over32/Spawn", {
      commands: BigGame.System.commands(BigGame.System.spawns(C0, C31, C32, C37, C39))
    }, ({ commands }) => {
      commands.spawn(BigGame.Command.spawn([C0, 1], [C31, 31], [C32, 32], [C37, 37]))
      commands.spawn(BigGame.Command.spawn([C0, 2], [C37, 74], [C39, 99]))
    })
    const Bump = BigGame.System("Over32/Bump", {
      queries: { q: QWriteHigh }
    }, ({ queries }) => {
      const { data } = queries.q
      for (const entity of queries.q.each()) data.hi.set(entity, data.hi.get(entity) + 10)
    })
    const ReadHigh = BigGame.Inspector("Over32/Read", { queries: { q: QReadHigh } }, ({ queries }) =>
      queries.q.rows().map((row) => [row.id, row.values.lo, row.values.hi]))

    const sched = BigGame.Schedule(Bump)
    runtime.tick(BigGame.Schedule(Spawn, BigGame.Schedule.applyDeferred()))
    expect(runtime.inspect(ReadHigh)).toEqual([[1, 1, 37]])
    const cp = runtime.checkpoint(sched)
    runtime.tick(sched)
    expect(runtime.inspect(ReadHigh)).toEqual([[1, 1, 47]])
    expect(runtime.rewind(cp).ok).toBe(true)
    expect(runtime.inspect(ReadHigh)).toEqual([[1, 1, 37]])
  })

  it("preserves copy-on-write added ticks across multi-mark rewinds", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const SpawnOne = Game.System("Cow/SpawnOne", {
      commands: Game.System.commands(Game.System.spawns(Cell, Left))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Cell, 1], [Left, true]))
    })
    const Mutate = Game.System("Cow/Mutate", {
      queries: { left: WriteLeft }
    }, ({ queries }) => {
      const { x } = queries.left.data
      for (const e of queries.left.each()) x.set(e, ((x.get(e) as number) ?? 0) + 1)
    })
    const AddedReader = Game.Inspector("Cow/Added", { queries: { added: Added } }, ({ queries }) =>
      queries.added.each().map((e) => e.id))

    const mutSched = Game.Schedule(Mutate)
    runtime.tick(Game.Schedule(SpawnOne, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(AddedReader)).toEqual([1])

    const c1 = runtime.checkpoint(mutSched)
    runtime.tick(mutSched)
    const c2 = runtime.checkpoint(mutSched)
    runtime.tick(mutSched)

    // Rewind to c2 (c1 is still live!), then structurally spawn on the same page.
    expect(runtime.rewind(c2).ok).toBe(true)
    runtime.tick(Game.Schedule(SpawnOne, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(AddedReader)).toEqual([2])

    // Rewinding back to c1 must restore entity 1 cleanly and drop entity 2.
    expect(runtime.rewind(c1).ok).toBe(true)
    expect(runtime.inspect(LeftValues)).toEqual([[1, 1]])
  })

  it("shares structural and changed caches across systems and invalidates on writes and rewinds", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const Spawn = Game.System("Cache/Spawn", {
      commands: Game.System.commands(Game.System.spawns(Cell, Left))
    }, ({ commands }) => {
      for (let i = 0; i < 10; i++) commands.spawn(Game.Command.spawn([Cell, i], [Left, true]))
    })
    const WriteEven = Game.System("Cache/WriteEven", { queries: { left: WriteLeft } }, ({ queries }) => {
      const { x } = queries.left.data
      for (const e of queries.left.each()) if (e.id % 2 === 0) x.set(e, (x.get(e) as number) + 100)
    })
    let seenA: ReadonlyArray<number> = []
    let seenB: ReadonlyArray<number> = []
    const ReadA = Game.System("Cache/ReadA", {
      queries: { q: Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] }) }
    }, ({ queries }) => {
      seenA = queries.q.each().map((e) => e.id)
    })
    const ReadB = Game.System("Cache/ReadB", {
      queries: { q: Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] }) }
    }, ({ queries }) => {
      seenB = queries.q.each().map((e) => e.id)
    })
    const step = Game.Schedule(WriteEven, ReadA, ReadB)
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
    runtime.tick(step)
    expect(seenA).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(seenB).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

    const cp = runtime.checkpoint(step)
    runtime.tick(step)
    expect(seenA).toEqual([2, 4, 6, 8, 10])
    expect(seenB).toEqual([2, 4, 6, 8, 10])

    expect(runtime.rewind(cp).ok).toBe(true)
    runtime.tick(step)
    expect(seenA).toEqual([2, 4, 6, 8, 10])
    expect(seenB).toEqual([2, 4, 6, 8, 10])
  })

  it("maintains live page bounds and recycles pages across distant spawn/despawn waves", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const SeedLeft = Game.System("Pages/SeedLeft", {
      commands: Game.System.commands(Game.System.spawns(Cell, Left))
    }, ({ commands }) => {
      for (let i = 0; i < 5; i++) commands.spawn(Game.Command.spawn([Cell, i], [Left, true]))
    })
    const SpawnWave = Game.System("Pages/SpawnWave", {
      commands: Game.System.commands(Game.System.spawns(Cell, Right))
    }, ({ commands }) => {
      for (let i = 0; i < 600; i++) commands.spawn(Game.Command.spawn([Cell, i], [Right, true]))
    })
    const DespawnWave = Game.System("Pages/DespawnWave", {
      queries: { right: ReadRight },
      commands: Game.System.commands(Game.System.despawns(Right))
    }, ({ queries, commands }) => {
      for (const e of queries.right.each()) commands.despawn(e)
    })
    const wave = Game.Schedule(SpawnWave, Game.Schedule.applyDeferred(), DespawnWave, Game.Schedule.applyDeferred())
    runtime.tick(Game.Schedule(SeedLeft, Game.Schedule.applyDeferred()))
    for (let i = 0; i < 6; i++) runtime.tick(wave)
    expect(runtime.inspect(LeftValues)).toEqual([[1, 0], [2, 1], [3, 2], [4, 3], [5, 4]])
    expect(runtime.inspect(RightValues)).toEqual([])
    expect(runtime.inspect(Optional).map((r) => r.id)).toEqual([1, 2, 3, 4, 5])
  })

  it("tracks same-run spawned ids as a contiguous range and rejects stale numeric targets", () => {
    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      debug: { hostClock: HostClock.test() }
    }).value
    let keptId: Id | undefined
    const SpawnAndKill = Game.System("Range/SpawnAndKill", {
      commands: Game.System.commands(Game.System.spawns(Cell, Left), Game.System.despawns(Left))
    }, ({ commands }) => {
      keptId = commands.spawn(Game.Command.spawn([Cell, 10], [Left, true]))
      const doomed = commands.spawn(Game.Command.spawn([Cell, 20], [Left, true]))
      commands.despawn(doomed)
    })
    const StaleKill = Game.System("Range/StaleKill", {
      commands: Game.System.commands(Game.System.despawns(Left))
    }, ({ commands }) => {
      // Simulate an erased-type stale numeric id from an earlier run.
      ;(commands.despawn as unknown as (id: number) => void)(keptId!)
    })
    runtime.tick(Game.Schedule(SpawnAndKill, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(LeftValues)).toEqual([[1, 10]])
    runtime.tick(Game.Schedule(StaleKill, Game.Schedule.applyDeferred()))
    // Stale numeric target was skipped and reported.
    expect(runtime.inspect(LeftValues)).toEqual([[1, 10]])
    expect(runtime.debug.describe().lints.filter((lint) => lint.code === "stale-target")).toHaveLength(1)
  })
})
