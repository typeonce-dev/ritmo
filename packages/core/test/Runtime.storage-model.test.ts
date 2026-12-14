import { describe, expect, it } from "vitest"
import { Checkpoint, Command, Debug, Descriptor, HostClock, Inspector, Machine, Result, Schema, Snapshot } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"
import { number as finiteNumber, struct } from "./codecs.ts"

/**
 * Permanent differential fuzz: runs the exact same random program on a release
 * runtime AND on a debug runtime, comparing both runtimes to each other AND to
 * a single storage-agnostic reference model (with zero mode-specific branches)
 * after every step.
 *
 * Soak without editing this file via environment variables:
 *   RITMO_FUZZ_SEEDS=2000 RITMO_FUZZ_STEPS=120 pnpm --filter @typeonce/ritmo exec vitest run test/Runtime.storage-model.test.ts
 *   RITMO_FUZZ_START=108 RITMO_FUZZ_SEEDS=1 RITMO_FUZZ_STEPS=120 pnpm --filter @typeonce/ritmo exec vitest run test/Runtime.storage-model.test.ts
 *
 * Covers:
 * - `Descriptor.Component` (mixed primitives, boxed objects, optional/extra
 *   fields, non-plain class instances, arrays, symbols, null, undefined, NaN, -0)
 * - `Descriptor.ConstructedComponent` (with optional `vx` field, `set`/`update`
 *   /`setRaw`/`updateRaw`/`entryRaw`, saveable snapshot/restore)
 * - >32 component ordinals (`heldExtra`), shared structural/changed caches,
 *   failed and throwing systems, transition phases, checkpoints & rewinds,
 *   checksums, and cross-mode snapshot/restore (release → debug & debug → release).
 */

class NonPlainVec {
  readonly x: number
  readonly y: number
  readonly tag: string
  constructor(x: number, y: number, tag: string) {
    this.x = x
    this.y = y
    this.tag = tag
  }
}

type CellValue = number | { readonly a: number; readonly tag: string } | NonPlainVec | ReadonlyArray<number> | string | symbol | null | undefined
type WideVecValue = { readonly x: number; readonly y: number; readonly vx?: number } | NonPlainVec | string
type OptRecValue = { readonly x: number; readonly y: number; readonly vx?: number }
type XYValue = { readonly x: number; readonly y: number }

const optRecSchema = {
  "~standard": {
    version: 1 as const,
    vendor: "test",
    validate: (raw: unknown) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return { issues: [{ message: "Expected object" }] }
      }
      const r = raw as Record<string, unknown>
      if (typeof r.x !== "number" || !Number.isFinite(r.x)) return { issues: [{ message: "Bad x" }] }
      if (typeof r.y !== "number" || !Number.isFinite(r.y)) return { issues: [{ message: "Bad y" }] }
      if (r.vx !== undefined && (typeof r.vx !== "number" || !Number.isFinite(r.vx))) return { issues: [{ message: "Bad vx" }] }
      return { value: r.vx !== undefined ? { x: r.x, y: r.y, vx: r.vx } : { x: r.x, y: r.y } }
    }
  }
}

const Cell = Descriptor.TransientComponent<CellValue>()("Model/Cell")
const Left = Descriptor.TransientComponent<true>()("Model/Left")
const Right = Descriptor.TransientComponent<true>()("Model/Right")
const WideVec = Descriptor.TransientComponent<WideVecValue>()("Model/WideVec")
const OptRec = Descriptor.ConstructedComponent(optRecSchema)("Model/OptRec")
const PlainConstructed = Descriptor.ConstructedComponent(struct({ x: finiteNumber, y: finiteNumber }))("Model/PlainConstructed")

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
const High = Descriptor.TransientComponent(0)("Model/High")
const HighExcl = Descriptor.Tag("Model/HighExcl")
const Root = Schema.defineRoot("Model")
const Game = Schema.bind(
  Schema.fragment({ components: { Cell, Left, Right, WideVec, OptRec, PlainConstructed, ...Pads, High, HighExcl } }),
  Root
)
const Flow = Machine.make(Game, "Model/Flow", { A: {}, B: {} })

type Id = Entity.EntityId<typeof Root>
type Via = "left" | "right"
type FlowState = "A" | "B"

// Each op is purely descriptive so BOTH release and debug runtimes execute the
// exact same program without sharing mutable or frozen object instances.
type ValueSpec =
  | { readonly kind: "num"; readonly v: number }
  | { readonly kind: "obj"; readonly idx: number }
  | { readonly kind: "freshObj"; readonly a: number; readonly tag: string }
  | { readonly kind: "nonPlain"; readonly x: number; readonly y: number; readonly tag: string }
  | { readonly kind: "arr"; readonly a: number; readonly b: number }
  | { readonly kind: "str"; readonly v: string }
  | { readonly kind: "sym" }
  | { readonly kind: "null" }
  | { readonly kind: "undef" }
  | { readonly kind: "sameRef" }

type WideSpec =
  | { readonly kind: "xy"; readonly x: number; readonly y: number }
  | { readonly kind: "xyVx"; readonly x: number; readonly y: number; readonly vx: number }
  | { readonly kind: "equalCopy" }
  | { readonly kind: "sameRef" }
  | { readonly kind: "nonPlain"; readonly x: number; readonly y: number; readonly tag: string }
  | { readonly kind: "str"; readonly v: string }

type OptRecSpec =
  | { readonly kind: "xy"; readonly x: number; readonly y: number }
  | { readonly kind: "xyVx"; readonly x: number; readonly y: number; readonly vx: number }
  | { readonly kind: "equalCopy" }
  | { readonly kind: "sameRef" }
  | { readonly kind: "invalidRaw" }

type XYSpec =
  | { readonly kind: "xy"; readonly x: number; readonly y: number }
  | { readonly kind: "equalCopy" }
  | { readonly kind: "sameRef" }
  | { readonly kind: "invalidRaw" }

type Op =
  | { readonly kind: "read"; readonly id: Id }
  | { readonly kind: "cellWrite"; readonly mode: "set" | "update"; readonly via: Via; readonly id: Id; readonly spec: ValueSpec }
  | { readonly kind: "wideWrite"; readonly mode: "set" | "update"; readonly id: Id; readonly spec: WideSpec }
  | { readonly kind: "optRecWrite"; readonly mode: "set" | "update" | "setRaw" | "updateRaw"; readonly id: Id; readonly spec: OptRecSpec }
  | { readonly kind: "plainConstructedWrite"; readonly mode: "set" | "update" | "setRaw"; readonly id: Id; readonly spec: XYSpec }
  | { readonly kind: "highSet"; readonly id: Id; readonly value: number }

type Command =
  | {
      readonly kind: "spawn"
      readonly cell: ValueSpec
      readonly wide: WideSpec
      readonly optRec: OptRecValue
      readonly plainConstructed: XYValue
      readonly useEntryRaw: boolean
      readonly left: boolean
      readonly right: boolean
      readonly high: number | undefined
      readonly highExcl: boolean
    }
  | {
      readonly kind: "spawnAndMutate"
      readonly cell: ValueSpec
      readonly nextCell: ValueSpec
      readonly despawnSameRun: boolean
    }
  | { readonly kind: "insertCell"; readonly id: Id; readonly spec: ValueSpec }
  | { readonly kind: "removeCell"; readonly id: Id }
  | { readonly kind: "insertWide"; readonly id: Id; readonly spec: WideSpec }
  | { readonly kind: "removeWide"; readonly id: Id }
  | { readonly kind: "insertOptRec"; readonly id: Id; readonly value: OptRecValue; readonly raw: boolean }
  | { readonly kind: "removeOptRec"; readonly id: Id }
  | { readonly kind: "insertHigh"; readonly id: Id; readonly value: number }
  | { readonly kind: "removeHigh"; readonly id: Id }
  | { readonly kind: "toggleHighExcl"; readonly id: Id; readonly add: boolean }
  | { readonly kind: "despawn"; readonly id: Id }

interface Plan {
  readonly ops: ReadonlyArray<Op>
  readonly commands: ReadonlyArray<Command>
  readonly outcome: "ok" | "fail" | "throw"
}

const WriteLeft = Game.Query({ selection: { x: Game.Query.write(Cell) }, with: [Left] })
const WriteRight = Game.Query({ selection: { x: Game.Query.write(Cell) }, with: [Right] })
const ReadLeft = Game.Query({ selection: { x: Game.Query.read(Cell) }, with: [Left] })
const ReadRight = Game.Query({ selection: { x: Game.Query.read(Cell) }, with: [Right] })
const WriteWide = Game.Query({ selection: { v: Game.Query.write(WideVec) } })
const ReadWide = Game.Query({ selection: { v: Game.Query.read(WideVec) } })
const OptWide = Game.Query({ selection: { v: Game.Query.optional(WideVec) } })
const WriteOptRec = Game.Query({ selection: { v: Game.Query.write(OptRec) } })
const ReadOptRec = Game.Query({ selection: { v: Game.Query.read(OptRec) } })
const WritePlainC = Game.Query({ selection: { v: Game.Query.write(PlainConstructed) } })
const ReadPlainC = Game.Query({ selection: { v: Game.Query.read(PlainConstructed) } })
const WriteHigh = Game.Query({ selection: { h: Game.Query.write(High) }, without: [HighExcl] })
const ReadHigh = Game.Query({ selection: { h: Game.Query.read(High) }, without: [HighExcl] })
const ReadHighShared = Game.Query({ selection: { h: Game.Query.read(High) }, without: [HighExcl] })
const Everyone = Game.Query({ selection: { x: Game.Query.optional(Cell) } })
const Holders = Game.Query({ selection: { x: Game.Query.read(Cell) } })

const ChangedCell = Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] })
const ChangedCellPeer = Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] })
const ChangedWide = Game.Query({ selection: { v: Game.Query.read(WideVec) }, filters: [Game.Query.changed(WideVec)] })
const ChangedWidePeer = Game.Query({ selection: { v: Game.Query.read(WideVec) }, filters: [Game.Query.changed(WideVec)] })
const ChangedOptRec = Game.Query({ selection: { v: Game.Query.read(OptRec) }, filters: [Game.Query.changed(OptRec)] })
const ChangedPlainC = Game.Query({ selection: { v: Game.Query.read(PlainConstructed) }, filters: [Game.Query.changed(PlainConstructed)] })
const AddedCell = Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.added(Cell)] })

const access = {
  queries: {
    writeLeft: WriteLeft,
    writeRight: WriteRight,
    readLeft: ReadLeft,
    readRight: ReadRight,
    writeWide: WriteWide,
    readWide: ReadWide,
    writeOptRec: WriteOptRec,
    writePlainC: WritePlainC,
    writeHigh: WriteHigh,
    everyone: Everyone,
    holders: Holders
  },
  commands: Command.allow(
    Command.spawns(Cell, Left, Right, WideVec, OptRec, PlainConstructed, High, HighExcl),
    Command.inserts(Cell, WideVec, OptRec, High, HighExcl),
    Command.removes(Cell, WideVec, OptRec, High, HighExcl),
    Command.despawns(Cell)
  )
}

const collectIds = (batches: ReadonlyArray<{ readonly count: number; readonly entities: { readonly [i: number]: Id } }>): Array<Id> => {
  const out: Array<Id> = []
  for (const batch of batches) {
    const { entities } = batch
    for (let i = 0; i < batch.count; i++) out.push(entities[i]!)
  }
  return out
}

const LeftValues = Game.Inspector("Model/LeftValues", { queries: { q: ReadLeft } }, ({ queries }) => {
  const out: Array<readonly [Id, CellValue]> = []
  for (const batch of queries.q.each()) {
    const { entities, x } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, x[i]!] as const)
  }
  return out
})
const RightValues = Game.Inspector("Model/RightValues", { queries: { q: ReadRight } }, ({ queries }) => {
  const out: Array<readonly [Id, CellValue]> = []
  for (const batch of queries.q.each()) {
    const { entities, x } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, x[i]!] as const)
  }
  return out
})
const WideValues = Game.Inspector("Model/WideValues", { queries: { q: ReadWide } }, ({ queries }) => {
  const out: Array<readonly [Id, WideVecValue]> = []
  for (const batch of queries.q.each()) {
    const { entities, v } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, v[i]!] as const)
  }
  return out
})
const OptWideValues = Game.Inspector("Model/OptWideValues", { queries: { q: OptWide } }, ({ queries }) => {
  const out: Array<{ readonly id: Id; readonly has: boolean; readonly value: WideVecValue | undefined }> = []
  for (const batch of queries.q.each()) {
    const { entities, v } = batch
    for (let i = 0; i < batch.count; i++) out.push({ id: entities[i]!, has: v !== undefined, value: v?.[i] })
  }
  return out
})
const OptRecValues = Game.Inspector("Model/OptRecValues", { queries: { q: ReadOptRec } }, ({ queries }) => {
  const out: Array<readonly [Id, OptRecValue]> = []
  for (const batch of queries.q.each()) {
    const { entities, v } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, v[i]!] as const)
  }
  return out
})
const PlainCValues = Game.Inspector("Model/PlainCValues", { queries: { q: ReadPlainC } }, ({ queries }) => {
  const out: Array<readonly [Id, XYValue]> = []
  for (const batch of queries.q.each()) {
    const { entities, v } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, v[i]!] as const)
  }
  return out
})
const HighValuesA = Game.Inspector("Model/HighValuesA", { queries: { q: ReadHigh } }, ({ queries }) => {
  const out: Array<readonly [Id, number]> = []
  for (const batch of queries.q.each()) {
    const { entities, h } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, h[i]!] as const)
  }
  return out
})
const HighValuesB = Game.Inspector("Model/HighValuesB", { queries: { q: ReadHighShared } }, ({ queries }) => {
  const out: Array<readonly [Id, number]> = []
  for (const batch of queries.q.each()) {
    const { entities, h } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, h[i]!] as const)
  }
  return out
})
const OptionalCell = Game.Inspector("Model/Optional", { queries: { q: Everyone } }, ({ queries }) => {
  const out: Array<{ readonly id: Id; readonly has: boolean; readonly value: CellValue | undefined }> = []
  for (const batch of queries.q.each()) {
    const { entities, x } = batch
    for (let i = 0; i < batch.count; i++) out.push({ id: entities[i]!, has: x !== undefined, value: x?.[i] })
  }
  return out
})

/** Exact change semantics (storage-agnostic, identical in debug and release). */
const refDiffers = (a: unknown, b: unknown) => a !== b && (a === a || b === b)

/** Structural value equality distinguishing `NaN` (equal to itself), `-0` vs `+0`, prototypes, and optional vs absent keys. */
const valueMatches = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!valueMatches(a[i], b[i])) return false
    return true
  }
  const ak = Object.keys(a).sort()
  const bk = Object.keys(b).sort()
  if (ak.length !== bk.length) return false
  for (let i = 0; i < ak.length; i++) {
    const k = ak[i]!
    if (k !== bk[i]) return false
    if (!valueMatches((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false
  }
  return true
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

const sharedSym = Symbol("model")

const randomCoord = (rng: ReturnType<typeof random>, allowSpecial = true): number => {
  if (allowSpecial) {
    const roll = rng.next()
    if (roll < 0.08) return Number.NaN
    if (roll < 0.14) return -0
  }
  return rng.below(40) - 20
}

const randomValueSpec = (rng: ReturnType<typeof random>, allowSameRef = true): ValueSpec => {
  if (allowSameRef && rng.next() < 0.12) return { kind: "sameRef" }
  const roll = rng.next()
  if (roll < 0.35) return { kind: "num", v: rng.below(50) }
  if (roll < 0.40) return { kind: "num", v: Number.NaN }
  if (roll < 0.44) return { kind: "num", v: -0 }
  if (roll < 0.62) return { kind: "obj", idx: rng.below(3) }
  if (roll < 0.72) return { kind: "freshObj", a: rng.below(4), tag: `f${rng.below(2)}` }
  if (roll < 0.80) return { kind: "nonPlain", x: rng.below(5), y: rng.below(5), tag: `np${rng.below(2)}` }
  if (roll < 0.85) return { kind: "arr", a: rng.below(5), b: rng.below(5) }
  if (roll < 0.89) return { kind: "undef" }
  if (roll < 0.93) return { kind: "sym" }
  if (roll < 0.97) return { kind: "str", v: `s${rng.below(2)}` }
  return { kind: "null" }
}

const randomWideSpec = (rng: ReturnType<typeof random>, allowRelative = true): WideSpec => {
  if (allowRelative) {
    const r = rng.next()
    if (r < 0.18) return { kind: "equalCopy" }
    if (r < 0.32) return { kind: "sameRef" }
  }
  const roll = rng.next()
  if (roll < 0.45) return { kind: "xy", x: randomCoord(rng), y: randomCoord(rng) }
  if (roll < 0.72) return { kind: "xyVx", x: randomCoord(rng), y: randomCoord(rng), vx: randomCoord(rng) }
  if (roll < 0.88) return { kind: "nonPlain", x: randomCoord(rng), y: randomCoord(rng), tag: `w${rng.below(2)}` }
  return { kind: "str", v: `wstr${rng.below(3)}` }
}

const randomOptRecSpec = (rng: ReturnType<typeof random>, forRaw: boolean): OptRecSpec => {
  if (forRaw && rng.next() < 0.15) return { kind: "invalidRaw" }
  const r = rng.next()
  if (!forRaw && r < 0.18) return { kind: "equalCopy" }
  if (!forRaw && r < 0.32) return { kind: "sameRef" }
  if (r < 0.65) return { kind: "xy", x: randomCoord(rng, !forRaw), y: randomCoord(rng, !forRaw) }
  return { kind: "xyVx", x: randomCoord(rng, !forRaw), y: randomCoord(rng, !forRaw), vx: randomCoord(rng, !forRaw) }
}

const randomXYSpec = (rng: ReturnType<typeof random>, forRaw: boolean): XYSpec => {
  if (forRaw && rng.next() < 0.15) return { kind: "invalidRaw" }
  const r = rng.next()
  if (!forRaw && r < 0.2) return { kind: "equalCopy" }
  if (!forRaw && r < 0.35) return { kind: "sameRef" }
  return { kind: "xy", x: randomCoord(rng, !forRaw), y: randomCoord(rng, !forRaw) }
}

/** One runtime harness (instantiated once in release mode and once in debug mode). */
const makeHarness = (debug: boolean) => {
  const objects: ReadonlyArray<{ readonly a: number; readonly tag: string }> = [
    { a: 1, tag: "o1" },
    { a: 2, tag: "o2" },
    { a: 3, tag: "o3" }
  ]
  const runtime = Game.Runtime.make({
    services: Game.Runtime.services(),
    machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "A" })),
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
  }).value

  const materializeCell = (spec: ValueSpec, current: CellValue): CellValue => {
    switch (spec.kind) {
      case "num": return spec.v
      case "obj": return objects[spec.idx]!
      case "freshObj": return { a: spec.a, tag: spec.tag }
      case "nonPlain": return new NonPlainVec(spec.x, spec.y, spec.tag)
      case "arr": return [spec.a, spec.b]
      case "str": return spec.v
      case "sym": return sharedSym
      case "null": return null
      case "undef": return undefined
      case "sameRef": return current
    }
  }
  const materializeWide = (spec: WideSpec, current: WideVecValue | undefined): WideVecValue => {
    switch (spec.kind) {
      case "xy": return { x: spec.x, y: spec.y }
      case "xyVx": return { x: spec.x, y: spec.y, vx: spec.vx }
      case "equalCopy":
        if (current instanceof NonPlainVec) return new NonPlainVec(current.x, current.y, current.tag)
        if (typeof current === "object" && current !== null) {
          return current.vx !== undefined ? { x: current.x, y: current.y, vx: current.vx } : { x: current.x, y: current.y }
        }
        return current ?? { x: 0, y: 0 }
      case "sameRef": return current ?? { x: 0, y: 0 }
      case "nonPlain": return new NonPlainVec(spec.x, spec.y, spec.tag)
      case "str": return spec.v
    }
  }
  const materializeOptRec = (spec: OptRecSpec, current: OptRecValue | undefined): OptRecValue => {
    switch (spec.kind) {
      case "xy": return { x: spec.x, y: spec.y }
      case "xyVx": return { x: spec.x, y: spec.y, vx: spec.vx }
      case "equalCopy":
        if (current === undefined) return { x: 0, y: 0 }
        return current.vx !== undefined ? { x: current.x, y: current.y, vx: current.vx } : { x: current.x, y: current.y }
      case "sameRef": return current ?? { x: 0, y: 0 }
      case "invalidRaw": return { x: Number.NaN, y: 1 }
    }
  }
  const materializeXY = (spec: XYSpec, current: XYValue | undefined): XYValue => {
    switch (spec.kind) {
      case "xy": return { x: spec.x, y: spec.y }
      case "equalCopy": return current !== undefined ? { x: current.x, y: current.y } : { x: 0, y: 0 }
      case "sameRef": return current ?? { x: 0, y: 0 }
      case "invalidRaw": return { x: Number.NaN, y: 1 }
    }
  }

  let flow: FlowState = "A"
  let currentPlan: Plan = { ops: [], commands: [], outcome: "ok" }
  let phasePlans: Array<Plan> = []
  let spawnedIds: Array<Id> = []
  let rawFailures = 0

  const worker = (name: string, nextPlan: () => Plan) =>
    Game.System(name, access, ({ commands, queries }) => {
      const plan = nextPlan()

      for (const op of plan.ops) {
        if (op.kind === "read") {
          const fl = queries.readLeft.get(op.id)
          if (fl.ok) void queries.readLeft.read(fl.value, "x")
          const fr = queries.readRight.get(op.id)
          if (fr.ok) void queries.readRight.read(fr.value, "x")
          const fw = queries.readWide.get(op.id)
          if (fw.ok) void queries.readWide.read(fw.value, "v")
          continue
        }
        if (op.kind === "cellWrite") {
          if (op.via === "left") {
            const found = queries.writeLeft.get(op.id)
            if (!found.ok) continue
            const cur = queries.writeLeft.read(found.value, "x")
            const next = materializeCell(op.spec, cur)
            if (op.mode === "set") queries.writeLeft.write(found.value, "x", next)
            else queries.writeLeft.update(found.value, "x", () => next)
          } else {
            const found = queries.writeRight.get(op.id)
            if (!found.ok) continue
            const cur = queries.writeRight.read(found.value, "x")
            const next = materializeCell(op.spec, cur)
            if (op.mode === "set") queries.writeRight.write(found.value, "x", next)
            else queries.writeRight.update(found.value, "x", () => next)
          }
          continue
        }
        if (op.kind === "wideWrite") {
          const found = queries.writeWide.get(op.id)
          if (!found.ok) continue
          const cur = queries.writeWide.read(found.value, "v")
          const next = materializeWide(op.spec, cur)
          if (op.mode === "set") queries.writeWide.write(found.value, "v", next)
          else queries.writeWide.update(found.value, "v", () => next)
          continue
        }
        if (op.kind === "optRecWrite") {
          const found = queries.writeOptRec.get(op.id)
          if (!found.ok) continue
          const cur = queries.writeOptRec.read(found.value, "v")
          const next = materializeOptRec(op.spec, cur)
          if (op.mode === "set") queries.writeOptRec.write(found.value, "v", next)
          else if (op.mode === "update") queries.writeOptRec.update(found.value, "v", () => next)
          else if (op.mode === "setRaw") {
            const res = queries.writeOptRec.setRaw(found.value, "v", next)
            if (!res.ok) rawFailures++
          } else {
            const res = queries.writeOptRec.updateRaw(found.value, "v", () => next)
            if (!res.ok) rawFailures++
          }
          continue
        }
        if (op.kind === "plainConstructedWrite") {
          const found = queries.writePlainC.get(op.id)
          if (!found.ok) continue
          const cur = queries.writePlainC.read(found.value, "v")
          const next = materializeXY(op.spec, cur)
          if (op.mode === "set") queries.writePlainC.write(found.value, "v", next)
          else if (op.mode === "update") queries.writePlainC.update(found.value, "v", () => next)
          else {
            const res = queries.writePlainC.setRaw(found.value, "v", next)
            if (!res.ok) rawFailures++
          }
          continue
        }
        if (op.kind === "highSet") {
          const found = queries.writeHigh.get(op.id)
          if (found.ok) queries.writeHigh.write(found.value, "h", op.value)
        }
      }

      for (const cmd of plan.commands) {
        if (cmd.kind === "spawn") {
          const entries: Array<any> = [
            [Cell, materializeCell(cmd.cell, undefined)],
            [WideVec, materializeWide(cmd.wide, undefined)],
            cmd.useEntryRaw
              ? Game.Command.entryRaw(OptRec, cmd.optRec.vx !== undefined ? { x: cmd.optRec.x, y: cmd.optRec.y, vx: cmd.optRec.vx } : { x: cmd.optRec.x, y: cmd.optRec.y })
              : [OptRec, cmd.optRec.vx !== undefined ? { x: cmd.optRec.x, y: cmd.optRec.y, vx: cmd.optRec.vx } : { x: cmd.optRec.x, y: cmd.optRec.y }],
            [PlainConstructed, { x: cmd.plainConstructed.x, y: cmd.plainConstructed.y }]
          ]
          if (cmd.left) entries.push([Left, true])
          if (cmd.right) entries.push([Right, true])
          if (cmd.high !== undefined) entries.push([High, cmd.high])
          if (cmd.highExcl) entries.push([HighExcl, {}])
          const draftOrRes = (Game.Command.spawn as (...args: Array<any>) => any)(...entries)
          const draft = cmd.useEntryRaw ? draftOrRes.value : draftOrRes
          const id = commands.spawn(draft)
          spawnedIds.push(id)
          continue
        }
        if (cmd.kind === "spawnAndMutate") {
          const id = commands.spawn(Game.Command.spawn(
            [Cell, materializeCell(cmd.cell, undefined)],
            [Left, true]
          ))
          commands.insert(id, [Cell, materializeCell(cmd.nextCell, undefined)])
          if (cmd.despawnSameRun) commands.despawn(id)
          spawnedIds.push(id)
          continue
        }
        if (cmd.kind === "despawn") {
          const found = queries.holders.get(cmd.id)
          if (found.ok) commands.despawn(found.value)
          continue
        }
        const found = queries.everyone.get(cmd.id)
        if (!found.ok) continue
        if (cmd.kind === "insertCell") commands.insert(found.value, [Cell, materializeCell(cmd.spec, undefined)])
        else if (cmd.kind === "removeCell") commands.remove(found.value, Cell)
        else if (cmd.kind === "insertWide") commands.insert(found.value, [WideVec, materializeWide(cmd.spec, undefined)])
        else if (cmd.kind === "removeWide") commands.remove(found.value, WideVec)
        else if (cmd.kind === "insertOptRec") {
          const val = cmd.value.vx !== undefined ? { x: cmd.value.x, y: cmd.value.y, vx: cmd.value.vx } : { x: cmd.value.x, y: cmd.value.y }
          if (cmd.raw) {
            const entry = Game.Command.entryRaw(OptRec, val)
            if (entry.ok) commands.insert(found.value, entry.value)
          } else {
            commands.insert(found.value, [OptRec, val])
          }
        } else if (cmd.kind === "removeOptRec") commands.remove(found.value, OptRec)
        else if (cmd.kind === "insertHigh") commands.insert(found.value, [High, cmd.value])
        else if (cmd.kind === "removeHigh") commands.remove(found.value, High)
        else if (cmd.kind === "toggleHighExcl") {
          if (cmd.add) commands.insert(found.value, [HighExcl, {}])
          else commands.remove(found.value, HighExcl)
        }
      }

      if (plan.outcome === "fail") return Result.failure("Model/Rejected" as const)
      if (plan.outcome === "throw") throw new Error("Model/Defect")
      return undefined
    })

  const Run = worker("Model/Run", () => currentPlan)
  const phase = [worker("Model/Phase1", () => phasePlans.shift()!), worker("Model/Phase2", () => phasePlans.shift()!), worker("Model/Phase3", () => phasePlans.shift()!)] as const
  const transitions = Machine.transitions(Machine.onExit(Game, Flow, "A", phase), Machine.onExit(Game, Flow, "B", phase))
  const Toggle = Game.System("Model/Toggle", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
    nextMachines.flow.set({ _tag: flow === "A" ? "B" : "A" })
  })

  let seen = {
    changedCell: [] as ReadonlyArray<Id>,
    changedCellPeer: [] as ReadonlyArray<Id>,
    changedWide: [] as ReadonlyArray<Id>,
    changedWidePeer: [] as ReadonlyArray<Id>,
    changedOptRec: [] as ReadonlyArray<Id>,
    changedPlainC: [] as ReadonlyArray<Id>,
    addedCell: [] as ReadonlyArray<Id>
  }

  const Reader = Game.System(
    "Model/Reader",
    {
      queries: {
        changedCell: ChangedCell,
        changedWide: ChangedWide,
        changedOptRec: ChangedOptRec,
        changedPlainC: ChangedPlainC,
        addedCell: AddedCell
      }
    },
    ({ queries }) => {
      seen.changedCell = collectIds(queries.changedCell.each())
      seen.changedWide = collectIds(queries.changedWide.each())
      seen.changedOptRec = collectIds(queries.changedOptRec.each())
      seen.changedPlainC = collectIds(queries.changedPlainC.each())
      seen.addedCell = collectIds(queries.addedCell.each())
    }
  )
  const PeerReader = Game.System(
    "Model/PeerReader",
    { queries: { changedCell: ChangedCellPeer, changedWide: ChangedWidePeer } },
    ({ queries }) => {
      seen.changedCellPeer = collectIds(queries.changedCell.each())
      seen.changedWidePeer = collectIds(queries.changedWide.each())
    }
  )
  const readers = Game.Schedule(Reader, PeerReader)

  // Match cells and batches kept from an earlier run must become stale after their run.
  let keptGet: (() => CellValue) | undefined
  let keptSet: ((value: CellValue) => void) | undefined
  let keptBatchRead: (() => CellValue) | undefined
  const Keep = Game.System("Model/Keep", { queries: { left: WriteLeft } }, ({ queries }) => {
    const batch = queries.left.each()[0]
    if (batch !== undefined) {
      keptBatchRead = () => batch.x[0]!
      const match = queries.left.get(batch.entities[0]!)
      if (match.ok) {
        keptGet = () => queries.left.read(match.value, "x")
        keptSet = (v) => queries.left.write(match.value, "x", v)
      }
    }
  })
  const UseKept = Game.System("Model/UseKept", { queries: { left: WriteLeft } }, ({ queries }) => {
    const batch = queries.left.each()[0]
    if (batch === undefined) return
    const cur = batch.x[0]!
    if (keptGet !== undefined) expect(() => keptGet!()).toThrow(/was used after the run/)
    if (keptSet !== undefined) expect(() => keptSet!(cur)).toThrow(/was used after the run/)
    const match = queries.left.get(batch.entities[0]!)
    if (match.ok) {
      keptGet = () => queries.left.read(match.value, "x")
      keptSet = (v) => queries.left.write(match.value, "x", v)
    }
    keptBatchRead = () => batch.x[0]!
    batch.x[0] = cur
  })

  const observe = () => {
    runtime.tick(readers)
    const state = {
      left: Inspector.run(runtime, LeftValues),
      right: Inspector.run(runtime, RightValues),
      optionalCell: Inspector.run(runtime, OptionalCell),
      wide: Inspector.run(runtime, WideValues),
      optWide: Inspector.run(runtime, OptWideValues),
      optRec: Inspector.run(runtime, OptRecValues),
      plainC: Inspector.run(runtime, PlainCValues),
      highA: Inspector.run(runtime, HighValuesA),
      highB: Inspector.run(runtime, HighValuesB),
      seen: { ...seen },
      checksum: Snapshot.checksum(runtime),
      rawFailures
    }
    runtime.tick(Game.Schedule(UseKept))
    if (keptGet !== undefined) {
      let staleOk = true
      try { keptGet(); staleOk = false } catch (err) { if (!/was used after the run/.test(String(err))) throw err }
      try { keptSet!(0); staleOk = false } catch (err) { if (!/was used after the run/.test(String(err))) throw err }
      try { keptBatchRead!(); staleOk = false } catch (err) { if (!/was used after the run/.test(String(err))) throw err }
      if (!staleOk) throw new Error("a kept slot worked after its run")
    }
    return state
  }

  return {
    runtime,
    readers,
    Run,
    Reader,
    PeerReader,
    Toggle,
    transitions,
    Keep,
    setPlan: (p: Plan) => { currentPlan = p; spawnedIds = [] },
    setPhasePlans: (ps: Array<Plan>) => { phasePlans = ps; spawnedIds = [] },
    setFlow: (f: FlowState) => { flow = f },
    takeSpawned: () => { const out = spawnedIds; spawnedIds = []; return out },
    observe
  }
}

const envInt = (name: string, fallback: number): number => {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}

const INITIAL = 320
const MAX_ENTITIES = 520
const SEED_START = envInt("RITMO_FUZZ_START", 1)
const SEEDS = envInt("RITMO_FUZZ_SEEDS", 2)
const STEPS = envInt("RITMO_FUZZ_STEPS", 60)

const simulateDifferential = (seed: number, steps: number) => {
  const rng = random(seed)
  const rel = makeHarness(false)
  const dbg = makeHarness(true)

  // Single storage-agnostic reference model (ZERO debug/release branches).
  const modelObjects: ReadonlyArray<{ readonly a: number; readonly tag: string }> = [
    { a: 1, tag: "o1" },
    { a: 2, tag: "o2" },
    { a: 3, tag: "o3" }
  ]
  const mCell = (spec: ValueSpec, cur: CellValue): CellValue => {
    switch (spec.kind) {
      case "num": return spec.v
      case "obj": return modelObjects[spec.idx]!
      case "freshObj": return { a: spec.a, tag: spec.tag }
      case "nonPlain": return new NonPlainVec(spec.x, spec.y, spec.tag)
      case "arr": return [spec.a, spec.b]
      case "str": return spec.v
      case "sym": return sharedSym
      case "null": return null
      case "undef": return undefined
      case "sameRef": return cur
    }
  }
  const mWide = (spec: WideSpec, cur: WideVecValue | undefined): WideVecValue => {
    switch (spec.kind) {
      case "xy": return { x: spec.x, y: spec.y }
      case "xyVx": return { x: spec.x, y: spec.y, vx: spec.vx }
      case "equalCopy":
        if (cur instanceof NonPlainVec) return new NonPlainVec(cur.x, cur.y, cur.tag)
        if (typeof cur === "object" && cur !== null) {
          return cur.vx !== undefined ? { x: cur.x, y: cur.y, vx: cur.vx } : { x: cur.x, y: cur.y }
        }
        return cur ?? { x: 0, y: 0 }
      case "sameRef": return cur ?? { x: 0, y: 0 }
      case "nonPlain": return new NonPlainVec(spec.x, spec.y, spec.tag)
      case "str": return spec.v
    }
  }
  const mOptRec = (spec: OptRecSpec, cur: OptRecValue | undefined): OptRecValue => {
    switch (spec.kind) {
      case "xy": return { x: spec.x, y: spec.y }
      case "xyVx": return { x: spec.x, y: spec.y, vx: spec.vx }
      case "equalCopy":
        if (cur === undefined) return { x: 0, y: 0 }
        return cur.vx !== undefined ? { x: cur.x, y: cur.y, vx: cur.vx } : { x: cur.x, y: cur.y }
      case "sameRef": return cur ?? { x: 0, y: 0 }
      case "invalidRaw": return { x: Number.NaN, y: 1 }
    }
  }
  const mXY = (spec: XYSpec, cur: XYValue | undefined): XYValue => {
    switch (spec.kind) {
      case "xy": return { x: spec.x, y: spec.y }
      case "equalCopy": return cur !== undefined ? { x: cur.x, y: cur.y } : { x: 0, y: 0 }
      case "sameRef": return cur ?? { x: 0, y: 0 }
      case "invalidRaw": return { x: Number.NaN, y: 1 }
    }
  }

  let sides = new Map<Id, { readonly left: boolean; readonly right: boolean }>()
  let cells = new Map<Id, CellValue>()
  let wides = new Map<Id, WideVecValue>()
  let optRecs = new Map<Id, OptRecValue>()
  let plainCs = new Map<Id, XYValue>()
  let highs = new Map<Id, number>()
  let highExcls = new Set<Id>()
  let flow: FlowState = "A"

  let pendingChangedCell = new Set<Id>()
  let pendingChangedWide = new Set<Id>()
  let pendingChangedOptRec = new Set<Id>()
  let pendingChangedPlainC = new Set<Id>()
  let pendingAddedCell = new Set<Id>()

  const applyModelPlan = (plan: Plan, spawned: ReadonlyArray<Id>, applyDeferred: boolean) => {
    if (plan.outcome !== "ok") return
    const savedCell = new Map<Id, CellValue>()
    const savedWide = new Map<Id, WideVecValue>()
    const savedOptRec = new Map<Id, OptRecValue>()
    const savedPlainC = new Map<Id, XYValue>()

    for (const op of plan.ops) {
      if (op.kind === "cellWrite") {
        const side = sides.get(op.id)
        const ok = cells.has(op.id) && (op.via === "left" ? side?.left === true : side?.right === true)
        if (!ok) continue
        if (!savedCell.has(op.id)) savedCell.set(op.id, cells.get(op.id))
        cells.set(op.id, mCell(op.spec, cells.get(op.id)))
      } else if (op.kind === "wideWrite") {
        if (!wides.has(op.id)) continue
        if (!savedWide.has(op.id)) savedWide.set(op.id, wides.get(op.id)!)
        wides.set(op.id, mWide(op.spec, wides.get(op.id)))
      } else if (op.kind === "optRecWrite") {
        if (!optRecs.has(op.id)) continue
        const next = mOptRec(op.spec, optRecs.get(op.id))
        if ((op.mode === "setRaw" || op.mode === "updateRaw") && (!Number.isFinite(next.x) || !Number.isFinite(next.y) || (next.vx !== undefined && !Number.isFinite(next.vx)))) continue
        if (!savedOptRec.has(op.id)) savedOptRec.set(op.id, optRecs.get(op.id)!)
        // On setRaw/updateRaw the schema constructs a fresh object even if sameRef was passed.
        optRecs.set(op.id, (op.mode === "setRaw" || op.mode === "updateRaw") ? (next.vx !== undefined ? { x: next.x, y: next.y, vx: next.vx } : { x: next.x, y: next.y }) : next)
      } else if (op.kind === "plainConstructedWrite") {
        if (!plainCs.has(op.id)) continue
        const next = mXY(op.spec, plainCs.get(op.id))
        if (op.mode === "setRaw" && (!Number.isFinite(next.x) || !Number.isFinite(next.y))) continue
        if (!savedPlainC.has(op.id)) savedPlainC.set(op.id, plainCs.get(op.id)!)
        plainCs.set(op.id, op.mode === "setRaw" ? { x: next.x, y: next.y } : next)
      } else if (op.kind === "highSet") {
        if (!highs.has(op.id) || highExcls.has(op.id)) continue
        highs.set(op.id, op.value)
      }
    }

    for (const [id, before] of savedCell) if (refDiffers(before, cells.get(id))) pendingChangedCell.add(id)
    for (const [id, before] of savedWide) if (refDiffers(before, wides.get(id))) pendingChangedWide.add(id)
    for (const [id, before] of savedOptRec) if (refDiffers(before, optRecs.get(id))) pendingChangedOptRec.add(id)
    for (const [id, before] of savedPlainC) if (refDiffers(before, plainCs.get(id))) pendingChangedPlainC.add(id)

    if (!applyDeferred) return
    // Commands are queued while the system queries the pre-command world: a
    // `removeCell(id)` followed by `despawn(id)` in the same run both queue
    // because `queries.holders.get(id)` still sees `Cell` before `applyDeferred()`.
    const heldCellBefore = new Set(cells.keys())
    const aliveBefore = new Set(sides.keys())
    let spawnIdx = 0
    for (const cmd of plan.commands) {
      if (cmd.kind === "spawn") {
        const id = spawned[spawnIdx++]!
        sides.set(id, { left: cmd.left, right: cmd.right })
        cells.set(id, mCell(cmd.cell, undefined))
        wides.set(id, mWide(cmd.wide, undefined))
        optRecs.set(id, cmd.optRec.vx !== undefined ? { x: cmd.optRec.x, y: cmd.optRec.y, vx: cmd.optRec.vx } : { x: cmd.optRec.x, y: cmd.optRec.y })
        plainCs.set(id, { x: cmd.plainConstructed.x, y: cmd.plainConstructed.y })
        if (cmd.high !== undefined) highs.set(id, cmd.high)
        if (cmd.highExcl) highExcls.add(id)
        pendingChangedCell.add(id)
        pendingChangedWide.add(id)
        pendingChangedOptRec.add(id)
        pendingChangedPlainC.add(id)
        pendingAddedCell.add(id)
      } else if (cmd.kind === "spawnAndMutate") {
        const id = spawned[spawnIdx++]!
        if (!cmd.despawnSameRun) {
          sides.set(id, { left: true, right: false })
          cells.set(id, mCell(cmd.nextCell, undefined))
          pendingChangedCell.add(id)
          pendingAddedCell.add(id)
        }
      } else if (cmd.kind === "despawn") {
        if (!heldCellBefore.has(cmd.id) || !sides.has(cmd.id)) continue
        sides.delete(cmd.id)
        cells.delete(cmd.id)
        wides.delete(cmd.id)
        optRecs.delete(cmd.id)
        plainCs.delete(cmd.id)
        highs.delete(cmd.id)
        highExcls.delete(cmd.id)
        pendingChangedCell.delete(cmd.id)
        pendingChangedWide.delete(cmd.id)
        pendingChangedOptRec.delete(cmd.id)
        pendingChangedPlainC.delete(cmd.id)
        pendingAddedCell.delete(cmd.id)
      } else if (aliveBefore.has(cmd.id) && sides.has(cmd.id)) {
        if (cmd.kind === "insertCell") {
          if (!cells.has(cmd.id)) pendingAddedCell.add(cmd.id)
          cells.set(cmd.id, mCell(cmd.spec, undefined))
          pendingChangedCell.add(cmd.id)
        } else if (cmd.kind === "removeCell") {
          cells.delete(cmd.id)
          pendingChangedCell.delete(cmd.id)
          pendingAddedCell.delete(cmd.id)
        } else if (cmd.kind === "insertWide") {
          wides.set(cmd.id, mWide(cmd.spec, undefined))
          pendingChangedWide.add(cmd.id)
        } else if (cmd.kind === "removeWide") {
          wides.delete(cmd.id)
          pendingChangedWide.delete(cmd.id)
        } else if (cmd.kind === "insertOptRec") {
          if (cmd.raw && (!Number.isFinite(cmd.value.x) || !Number.isFinite(cmd.value.y) || (cmd.value.vx !== undefined && !Number.isFinite(cmd.value.vx)))) continue
          optRecs.set(cmd.id, cmd.value.vx !== undefined ? { x: cmd.value.x, y: cmd.value.y, vx: cmd.value.vx } : { x: cmd.value.x, y: cmd.value.y })
          pendingChangedOptRec.add(cmd.id)
        } else if (cmd.kind === "removeOptRec") {
          optRecs.delete(cmd.id)
          pendingChangedOptRec.delete(cmd.id)
        } else if (cmd.kind === "insertHigh") {
          highs.set(cmd.id, cmd.value)
        } else if (cmd.kind === "removeHigh") {
          highs.delete(cmd.id)
        } else if (cmd.kind === "toggleHighExcl") {
          if (cmd.add) highExcls.add(cmd.id)
          else highExcls.delete(cmd.id)
        }
      }
    }
  }

  const checkBoth = (where: string, checkSnapshot = false) => {
    const r = rel.observe()
    const d = dbg.observe()
    const problems: Array<string> = []

    // 1. Differential check: release MUST match debug on EVERY observable output.
    const rSum = r.checksum.ok ? r.checksum.value : `ERR:${JSON.stringify(r.checksum.error)}`
    const dSum = d.checksum.ok ? d.checksum.value : `ERR:${JSON.stringify(d.checksum.error)}`
    if (rSum !== dSum) problems.push(`checksum differs: release=${rSum}, debug=${dSum}`)
    if (r.rawFailures !== d.rawFailures) problems.push(`rawFailures differs: release=${r.rawFailures}, debug=${d.rawFailures}`)
    const diffPairs = <T>(label: string, a: ReadonlyArray<readonly [Id, T]>, b: ReadonlyArray<readonly [Id, T]>) => {
      if (a.length !== b.length) { problems.push(`${label} length differs: release=${a.length}, debug=${b.length}`); return }
      for (let i = 0; i < a.length; i++) {
        if (a[i]![0] !== b[i]![0] || !valueMatches(a[i]![1], b[i]![1])) {
          problems.push(`${label} differs at #${i} (id ${a[i]![0]}/${b[i]![0]}): release=${String(a[i]![1])}, debug=${String(b[i]![1])}`)
          return
        }
      }
    }
    diffPairs("left", r.left, d.left)
    diffPairs("right", r.right, d.right)
    diffPairs("wide", r.wide, d.wide)
    diffPairs("optRec", r.optRec, d.optRec)
    diffPairs("plainC", r.plainC, d.plainC)
    diffPairs("highA", r.highA, d.highA)
    diffPairs("highB", r.highB, d.highB)

    const diffOpt = <T>(label: string, a: ReadonlyArray<{ readonly id: Id; readonly has: boolean; readonly value: T }>, b: ReadonlyArray<{ readonly id: Id; readonly has: boolean; readonly value: T }>) => {
      if (a.length !== b.length) { problems.push(`${label} length differs: release=${a.length}, debug=${b.length}`); return }
      for (let i = 0; i < a.length; i++) {
        if (a[i]!.id !== b[i]!.id || a[i]!.has !== b[i]!.has || !valueMatches(a[i]!.value, b[i]!.value)) {
          problems.push(`${label} differs at #${i} (id ${a[i]!.id}): release=${JSON.stringify(a[i])}, debug=${JSON.stringify(b[i])}`)
          return
        }
      }
    }
    diffOpt("optionalCell", r.optionalCell, d.optionalCell)
    diffOpt("optWide", r.optWide, d.optWide)

    const sortIds = (xs: Iterable<Id>) => [...xs].sort((a, b) => a - b).join(",")
    for (const key of Object.keys(r.seen) as Array<keyof typeof r.seen>) {
      const rs = sortIds(r.seen[key])
      const ds = sortIds(d.seen[key])
      if (rs !== ds) problems.push(`seen.${key} differs: release=[${rs}], debug=[${ds}]`)
    }

    // 2. Single unified reference model check (checked against release, which already matched debug).
    const checkMap = <T>(label: string, got: ReadonlyArray<readonly [Id, T]>, expected: Map<Id, T>, filter?: (id: Id) => boolean) => {
      const want = [...expected].filter(([id]) => (filter === undefined ? true : filter(id)))
      if (got.length !== want.length) { problems.push(`model ${label}: got ${got.length}, want ${want.length}`); return }
      for (const [id, v] of got) {
        if (!expected.has(id) || (filter !== undefined && !filter(id))) { problems.push(`model ${label}: unexpected id ${id}`); return }
        if (!valueMatches(v, expected.get(id))) { problems.push(`model ${label}[${id}]: got ${JSON.stringify(v)}, want ${JSON.stringify(expected.get(id))}`); return }
      }
    }
    checkMap("left", r.left, cells, (id) => sides.get(id)?.left === true)
    checkMap("right", r.right, cells, (id) => sides.get(id)?.right === true)
    checkMap("wide", r.wide, wides)
    checkMap("optRec", r.optRec, optRecs)
    checkMap("plainC", r.plainC, plainCs)
    checkMap("highA", r.highA, highs, (id) => !highExcls.has(id))
    checkMap("highB", r.highB, highs, (id) => !highExcls.has(id))

    const checkStream = (label: string, got: ReadonlyArray<Id>, want: Set<Id>, present: Map<Id, unknown>) => {
      const g = sortIds(got.filter((id) => present.has(id)))
      const w = sortIds([...want].filter((id) => present.has(id)))
      if (g !== w) problems.push(`model ${label}: got [${g}], want [${w}]`)
    }
    checkStream("changedCell", r.seen.changedCell, pendingChangedCell, cells)
    checkStream("changedCellPeer", r.seen.changedCellPeer, pendingChangedCell, cells)
    checkStream("changedWide", r.seen.changedWide, pendingChangedWide, wides)
    checkStream("changedWidePeer", r.seen.changedWidePeer, pendingChangedWide, wides)
    checkStream("changedOptRec", r.seen.changedOptRec, pendingChangedOptRec, optRecs)
    checkStream("changedPlainC", r.seen.changedPlainC, pendingChangedPlainC, plainCs)
    checkStream("addedCell", r.seen.addedCell, pendingAddedCell, cells)

    pendingChangedCell = new Set()
    pendingChangedWide = new Set()
    pendingChangedOptRec = new Set()
    pendingChangedPlainC = new Set()
    pendingAddedCell = new Set()

    // 3. Periodic snapshot equality + cross-mode restore (release snapshot -> debug runtime and vice versa).
    // Only when all saveable components hold finite numbers (NaN serializes as null in JSON).
    if (checkSnapshot) {
      const allFinite = [...optRecs.values()].every((v) => Number.isFinite(v.x) && Number.isFinite(v.y) && (v.vx === undefined || Number.isFinite(v.vx)))
        && [...plainCs.values()].every((v) => Number.isFinite(v.x) && Number.isFinite(v.y))
      if (allFinite) {
        const snapRelRes = Snapshot.save(rel.runtime)
        const snapDbgRes = Snapshot.save(dbg.runtime)
        if (!snapRelRes.ok || !snapDbgRes.ok) {
          problems.push(`snapshot failed: rel=${snapRelRes.ok}, dbg=${snapDbgRes.ok}`)
        } else {
          const snapRel = JSON.stringify(snapRelRes.value)
          const snapDbg = JSON.stringify(snapDbgRes.value)
          if (snapRel !== snapDbg) problems.push("snapshot JSON differs between release and debug")
          const restoredDbg = Game.Runtime.make({
            services: Game.Runtime.services(),
            machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "A" })),
            debug: Debug.enable({ hostClock: HostClock.test() })
          }).value
          const restoredRel = Game.Runtime.make({
            services: Game.Runtime.services(),
            machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "A" }))
          }).value
          const res1 = Snapshot.restore(restoredDbg, JSON.parse(snapRel))
          const res2 = Snapshot.restore(restoredRel, JSON.parse(snapDbg))
          if (!res1.ok || !res2.ok) problems.push(`cross-mode restore failed: dbg=${res1.ok}, rel=${res2.ok}`)
          else {
            const c1 = Snapshot.checksum(restoredDbg)
            const c2 = Snapshot.checksum(restoredRel)
            if (!c1.ok || !c2.ok || c1.value !== c2.value) {
              problems.push(`restored checksum differs: dbg=${JSON.stringify(c1)}, rel=${JSON.stringify(c2)}`)
            }
            diffPairs("restored optRec", Inspector.run(restoredRel, OptRecValues), Inspector.run(restoredDbg, OptRecValues))
          }
        }
      }
    }

    if (problems.length > 0) {
      throw new Error(`${where}\n${problems.slice(0, 8).join("\n")}`)
    }
  }

  const someId = () => {
    const ids = [...sides.keys()]
    return ids[rng.below(ids.length)]
  }
  const onPage = (id: Id) => [...sides.keys()].filter((other) => other >> 8 === id >> 8)

  const writesPlan = (outcome: Plan["outcome"]): Plan => {
    const ops: Array<Op> = []
    const commands: Array<Command> = []
    const anchor = someId()
    if (anchor === undefined) return { ops, commands, outcome }
    const page = onPage(anchor)
    const count = 2 + rng.below(rng.next() < 0.12 ? 120 : 16)
    for (let i = 0; i < count; i++) {
      const id = rng.next() < 0.6 ? page[rng.below(page.length)]! : someId()!
      const roll = rng.next()
      if (roll < 0.16 && wides.has(id)) {
        ops.push({ kind: "wideWrite", mode: rng.next() < 0.5 ? "set" : "update", id, spec: randomWideSpec(rng) })
      } else if (roll < 0.58 && optRecs.has(id)) {
        const mRoll = rng.next()
        const mode = mRoll < 0.45 ? "set" : mRoll < 0.75 ? "update" : mRoll < 0.88 ? "setRaw" : "updateRaw"
        ops.push({ kind: "optRecWrite", mode, id, spec: randomOptRecSpec(rng, mode === "setRaw" || mode === "updateRaw") })
      } else if (roll < 0.68 && plainCs.has(id)) {
        const mRoll = rng.next()
        const mode = mRoll < 0.5 ? "set" : mRoll < 0.8 ? "update" : "setRaw"
        ops.push({ kind: "plainConstructedWrite", mode, id, spec: randomXYSpec(rng, mode === "setRaw") })
      } else if (roll < 0.75 && highs.has(id) && !highExcls.has(id)) {
        ops.push({ kind: "highSet", id, value: rng.below(100) })
      } else if (roll < 0.84 || !cells.has(id)) {
        ops.push({ kind: "read", id })
      } else {
        const via: Via = sides.get(id)?.left === true && (rng.next() < 0.5 || sides.get(id)?.right !== true) ? "left" : "right"
        ops.push({ kind: "cellWrite", mode: rng.next() < 0.75 ? "set" : "update", via, id, spec: randomValueSpec(rng) })
      }
    }
    if (outcome !== "ok" && rng.next() < 0.5) {
      commands.push({
        kind: "spawn",
        cell: { kind: "num", v: 999 },
        wide: { kind: "xyVx", x: 9, y: 9, vx: 9 },
        optRec: { x: 9, y: 9, vx: 9 },
        plainConstructed: { x: 9, y: 9 },
        useEntryRaw: false,
        left: true,
        right: true,
        high: 42,
        highExcl: false
      })
    }
    return { ops, commands, outcome }
  }

  const structuralPlan = (): Plan => {
    const commands: Array<Command> = []
    const holding = new Set(cells.keys())
    const anchor = someId()
    const page = anchor === undefined ? [] : onPage(anchor)
    const emptying = rng.next() < 0.2
    const targets = emptying ? page : Array.from({ length: 1 + rng.below(8) }, () => page[rng.below(page.length)]!).filter((id) => id !== undefined)
    for (const id of targets) {
      if (!sides.has(id)) continue
      const roll = rng.next()
      if (emptying || roll < 0.22) {
        if (cells.has(id)) commands.push({ kind: "removeCell", id })
      } else if (roll < 0.40) {
        commands.push({ kind: "insertCell", id, spec: randomValueSpec(rng, false) })
      } else if (roll < 0.52) {
        if (wides.has(id) && rng.next() < 0.5) commands.push({ kind: "removeWide", id })
        else commands.push({ kind: "insertWide", id, spec: randomWideSpec(rng, false) })
      } else if (roll < 0.74) {
        if (optRecs.has(id) && rng.next() < 0.5) commands.push({ kind: "removeOptRec", id })
        else commands.push({
          kind: "insertOptRec",
          id,
          value: rng.next() < 0.5 ? { x: randomCoord(rng, false), y: randomCoord(rng, false) } : { x: randomCoord(rng, false), y: randomCoord(rng, false), vx: randomCoord(rng, false) },
          raw: rng.next() < 0.4
        })
      } else if (roll < 0.82) {
        if (highs.has(id) && rng.next() < 0.4) commands.push({ kind: "removeHigh", id })
        else if (rng.next() < 0.5) commands.push({ kind: "toggleHighExcl", id, add: !highExcls.has(id) })
        else commands.push({ kind: "insertHigh", id, value: rng.below(100) })
      } else if (roll < 0.90) {
        if (holding.has(id)) commands.push({ kind: "despawn", id })
      } else if (sides.size < MAX_ENTITIES) {
        if (rng.next() < 0.35) {
          commands.push({
            kind: "spawnAndMutate",
            cell: randomValueSpec(rng, false),
            nextCell: randomValueSpec(rng, false),
            despawnSameRun: rng.next() < 0.5
          })
        } else {
          commands.push({
            kind: "spawn",
            cell: randomValueSpec(rng, false),
            wide: randomWideSpec(rng, false),
            optRec: rng.next() < 0.5 ? { x: randomCoord(rng, false), y: randomCoord(rng, false) } : { x: randomCoord(rng, false), y: randomCoord(rng, false), vx: randomCoord(rng, false) },
            plainConstructed: { x: randomCoord(rng, false), y: randomCoord(rng, false) },
            useEntryRaw: rng.next() < 0.5,
            left: rng.next() < 0.9,
            right: true,
            high: rng.next() < 0.5 ? rng.below(100) : undefined,
            highExcl: rng.next() < 0.25
          })
        }
      }
    }
    return { ops: [], commands, outcome: "ok" }
  }

  // Initial empty run to exercise kept-slot staleness.
  rel.runtime.tick(Game.Schedule(rel.Keep))
  dbg.runtime.tick(Game.Schedule(dbg.Keep))

  // Setup: spawn INITIAL entities starting with `{ x, y }` on WideVec & OptRec
  // so any hidden first-value layout assumption would immediately be triggered!
  const setupPlan: Plan = {
    ops: [],
    commands: Array.from({ length: INITIAL }, (_, index): Command => ({
      kind: "spawn",
      cell: randomValueSpec(rng, false),
      wide: { kind: "xy", x: index - 160, y: index * 0.5 },
      optRec: { x: index, y: index + 1 },
      plainConstructed: { x: index, y: index * 2 },
      useEntryRaw: index % 2 === 0,
      left: index % 8 !== 0,
      right: index % 8 !== 1,
      high: index % 3 === 0 ? index : undefined,
      highExcl: index % 9 === 0
    })),
    outcome: "ok"
  }
  rel.setPlan(setupPlan)
  dbg.setPlan(setupPlan)
  rel.runtime.tick(Game.Schedule(rel.Run, Game.Schedule.applyDeferred()))
  dbg.runtime.tick(Game.Schedule(dbg.Run, Game.Schedule.applyDeferred()))
  const setupIds = rel.takeSpawned()
  expect(dbg.takeSpawned()).toEqual(setupIds)
  applyModelPlan(setupPlan, setupIds, true)
  checkBoth(`seed ${seed}, setup`, true)

  const CHECKPOINT_WINDOW = 16
  const relCp = Checkpoint.make(rel.runtime, { window: CHECKPOINT_WINDOW })
  const dbgCp = Checkpoint.make(dbg.runtime, { window: CHECKPOINT_WINDOW })
  let cpSeq = 0
  const liveWindow: Array<number> = []
  const recordCheckpoint = (): number => {
    const id = ++cpSeq
    liveWindow.push(id)
    if (liveWindow.length > CHECKPOINT_WINDOW) liveWindow.shift()
    return id
  }

  const marks: Array<{
    readonly cpId: number
    readonly relCp: ReturnType<typeof relCp.take>
    readonly dbgCp: ReturnType<typeof dbgCp.take>
    readonly sides: typeof sides
    readonly cells: typeof cells
    readonly wides: typeof wides
    readonly optRecs: typeof optRecs
    readonly plainCs: typeof plainCs
    readonly highs: typeof highs
    readonly highExcls: typeof highExcls
    readonly flow: FlowState
  }> = []

  for (let step = 0; step < steps; step++) {
    const where = `seed ${seed}, step ${step}`
    const roll = rng.next()
    if (roll < 0.36) {
      if (rng.next() < 0.18) {
        const preId = recordCheckpoint()
        const preRel = relCp.take(rel.readers)
        const preDbg = dbgCp.take(dbg.readers)
        const p = writesPlan("ok")
        rel.setPlan(p)
        dbg.setPlan(p)
        rel.runtime.tick(Game.Schedule(rel.Run, rel.Reader, rel.PeerReader))
        dbg.runtime.tick(Game.Schedule(dbg.Run, dbg.Reader, dbg.PeerReader))
        expect(relCp.rewind(preRel).ok, `${where} rel pre-write rewind`).toBe(true)
        expect(dbgCp.rewind(preDbg).ok, `${where} dbg pre-write rewind`).toBe(true)
        liveWindow.length = liveWindow.indexOf(preId) + 1
      } else {
        const p = writesPlan("ok")
        rel.setPlan(p)
        dbg.setPlan(p)
        rel.runtime.tick(Game.Schedule(rel.Run))
        dbg.runtime.tick(Game.Schedule(dbg.Run))
        applyModelPlan(p, rel.takeSpawned(), false)
        dbg.takeSpawned()
      }
    } else if (roll < 0.48) {
      const p = writesPlan("fail")
      rel.setPlan(p)
      dbg.setPlan(p)
      expect(rel.runtime.tick(Game.Schedule(rel.Run, Game.Schedule.applyDeferred())).ok, where).toBe(false)
      expect(dbg.runtime.tick(Game.Schedule(dbg.Run, Game.Schedule.applyDeferred())).ok, where).toBe(false)
      rel.runtime.tick(Game.Schedule(Game.Schedule.applyDeferred()))
      dbg.runtime.tick(Game.Schedule(Game.Schedule.applyDeferred()))
    } else if (roll < 0.54) {
      const p = writesPlan("throw")
      rel.setPlan(p)
      dbg.setPlan(p)
      expect(() => rel.runtime.tick(Game.Schedule(rel.Run)), where).toThrow("Model/Defect")
      expect(() => dbg.runtime.tick(Game.Schedule(dbg.Run)), where).toThrow("Model/Defect")
      rel.runtime.tick(Game.Schedule(Game.Schedule.applyDeferred()))
      dbg.runtime.tick(Game.Schedule(Game.Schedule.applyDeferred()))
    } else if (roll < 0.68) {
      const fails = rng.next() < 0.65
      const p1 = writesPlan("ok")
      const p2 = writesPlan("ok")
      const p3 = writesPlan(fails ? "fail" : "ok")
      rel.setPhasePlans([p1, p2, p3])
      dbg.setPhasePlans([p1, p2, p3])
      const r1 = rel.runtime.tick(Game.Schedule(rel.Toggle, Game.Schedule.applyStateTransitions(rel.transitions)))
      const r2 = dbg.runtime.tick(Game.Schedule(dbg.Toggle, Game.Schedule.applyStateTransitions(dbg.transitions)))
      expect(r1.ok, where).toBe(!fails)
      expect(r2.ok, where).toBe(!fails)
      if (fails) {
        checkBoth(`${where}, after failed phase`)
        const ok1 = writesPlan("ok")
        const ok2 = writesPlan("ok")
        const ok3 = writesPlan("ok")
        rel.setPhasePlans([ok1, ok2, ok3])
        dbg.setPhasePlans([ok1, ok2, ok3])
        expect(rel.runtime.tick(Game.Schedule(Game.Schedule.applyStateTransitions(rel.transitions))).ok, where).toBe(true)
        expect(dbg.runtime.tick(Game.Schedule(Game.Schedule.applyStateTransitions(dbg.transitions))).ok, where).toBe(true)
        applyModelPlan(ok1, [], false)
        applyModelPlan(ok2, [], false)
        applyModelPlan(ok3, [], false)
      } else {
        applyModelPlan(p1, [], false)
        applyModelPlan(p2, [], false)
        applyModelPlan(p3, [], false)
      }
      flow = flow === "A" ? "B" : "A"
      rel.setFlow(flow)
      dbg.setFlow(flow)
    } else if (roll < 0.84) {
      const p = structuralPlan()
      rel.setPlan(p)
      dbg.setPlan(p)
      rel.runtime.tick(Game.Schedule(rel.Run, Game.Schedule.applyDeferred()))
      dbg.runtime.tick(Game.Schedule(dbg.Run, Game.Schedule.applyDeferred()))
      const spawnedRel = rel.takeSpawned()
      const spawnedDbg = dbg.takeSpawned()
      expect(spawnedDbg).toEqual(spawnedRel)
      applyModelPlan(p, spawnedRel, true)
    } else if (roll < 0.92) {
      marks.push({
        cpId: recordCheckpoint(),
        relCp: relCp.take(rel.readers),
        dbgCp: dbgCp.take(dbg.readers),
        sides: new Map(sides),
        cells: new Map(cells),
        wides: new Map(wides),
        optRecs: new Map(optRecs),
        plainCs: new Map(plainCs),
        highs: new Map(highs),
        highExcls: new Set(highExcls),
        flow
      })
      if (marks.length > 6) marks.shift()
    } else if (marks.length > 0) {
      const at = rng.below(marks.length)
      const mark = marks[at]!
      const windowIdx = liveWindow.indexOf(mark.cpId)
      const expectOk = windowIdx !== -1
      const relRw = relCp.rewind(mark.relCp)
      const dbgRw = dbgCp.rewind(mark.dbgCp)
      expect(relRw.ok, `${where} rel rewind`).toBe(expectOk)
      expect(dbgRw.ok, `${where} dbg rewind`).toBe(expectOk)
      if (!expectOk) {
        expect(relRw.ok ? undefined : relRw.error, where).toEqual({ _tag: "Released", reason: "window" })
        expect(dbgRw.ok ? undefined : dbgRw.error, where).toEqual({ _tag: "Released", reason: "window" })
        marks.splice(at, 1)
      } else {
        liveWindow.length = windowIdx + 1
        marks.length = at + 1
        sides = new Map(mark.sides)
        cells = new Map(mark.cells)
        wides = new Map(mark.wides)
        optRecs = new Map(mark.optRecs)
        plainCs = new Map(mark.plainCs)
        highs = new Map(mark.highs)
        highExcls = new Set(mark.highExcls)
        flow = mark.flow
        rel.setFlow(flow)
        dbg.setFlow(flow)
        pendingChangedCell = new Set()
        pendingChangedWide = new Set()
        pendingChangedOptRec = new Set()
        pendingChangedPlainC = new Set()
        pendingAddedCell = new Set()
      }
    }

    checkBoth(where, step % 15 === 0)
  }
}

describe("differential storage fuzz (debug vs release vs unified model)", () => {
  it(
    `debug and release runtimes agree with each other and the model across ${SEEDS} seeds (${STEPS} steps each, starting at ${SEED_START})`,
    () => {
      for (let seed = SEED_START; seed < SEED_START + SEEDS; seed++) {
        simulateDifferential(seed, STEPS)
      }
    },
    Math.max(30_000, SEEDS * 5_000)
  )

  it("stamps changes when a commit writes whole words, with no change log yet", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const Spawn = Game.System("Model/SpawnNumbers", { commands: Command.allow(Command.spawns(Cell, Left)) }, ({ commands }) => {
      for (let index = 0; index < 300; index++) commands.spawn(Game.Command.spawn([Cell, index], [Left, true]))
    })
    const Write = Game.System("Model/WriteAll", { queries: { all: WriteLeft } }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { entities, x } = batch
        for (let i = 0; i < batch.count; i++) {
          const id = entities[i]!
          const current = x[i]
          if (id % 10 === 0 && typeof current === "number") x[i] = current + 1
          else x[i] = id % 10 === 1 ? Number.NaN : current
        }
      }
    })
    let reading = false
    let seen: ReadonlyArray<number> = []
    const Reader = Game.System("Model/LateReader", { queries: { changed: ChangedCell } }, ({ queries }) => {
      if (reading) seen = collectIds(queries.changed.each())
    })
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
    runtime.tick(Game.Schedule(Write))
    runtime.tick(Game.Schedule(Reader))
    runtime.tick(Game.Schedule(Write))
    reading = true
    runtime.tick(Game.Schedule(Reader))
    expect(seen).toEqual(Array.from({ length: 30 }, (_, index) => (index + 1) * 10))
  })

  it("handles >32 components (heldMask + heldExtra) across queries, mutations, and rewinds", () => {
    const C0 = Descriptor.TransientComponent(0)("Over32/C0")
    const C31 = Descriptor.TransientComponent(0)("Over32/C31")
    const C32 = Descriptor.TransientComponent(0)("Over32/C32")
    const C37 = Descriptor.TransientComponent(0)("Over32/C37")
    const C39 = Descriptor.TransientComponent(0)("Over32/C39")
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
      commands: Command.allow(Command.spawns(C0, C31, C32, C37, C39))
    }, ({ commands }) => {
      commands.spawn(BigGame.Command.spawn([C0, 1], [C31, 31], [C32, 32], [C37, 37]))
      commands.spawn(BigGame.Command.spawn([C0, 2], [C37, 74], [C39, 99]))
    })
    const Bump = BigGame.System("Over32/Bump", { queries: { q: QWriteHigh } }, ({ queries }) => {
      for (const batch of queries.q.each()) {
        const { hi } = batch
        for (let i = 0; i < batch.count; i++) hi[i] = hi[i]! + 10
      }
    })
    const ReadHigh = BigGame.Inspector("Over32/Read", { queries: { q: QReadHigh } }, ({ queries }) =>
      queries.q.rows().map((row) => [row.id, row.values.lo, row.values.hi]))

    const sched = BigGame.Schedule(Bump)
    const checkpoints = Checkpoint.make(runtime)
    runtime.tick(BigGame.Schedule(Spawn, BigGame.Schedule.applyDeferred()))
    expect(Inspector.run(runtime, ReadHigh)).toEqual([[1, 1, 37]])
    const cp = checkpoints.take(sched)
    runtime.tick(sched)
    expect(Inspector.run(runtime, ReadHigh)).toEqual([[1, 1, 47]])
    expect(checkpoints.rewind(cp).ok).toBe(true)
    expect(Inspector.run(runtime, ReadHigh)).toEqual([[1, 1, 37]])
  })

  it("preserves copy-on-write added ticks across multi-mark rewinds", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const checkpoints = Checkpoint.make(runtime)
    const SpawnOne = Game.System("Cow/SpawnOne", {
      commands: Command.allow(Command.spawns(Cell, Left))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Cell, 1], [Left, true]))
    })
    const Mutate = Game.System("Cow/Mutate", { queries: { left: WriteLeft } }, ({ queries }) => {
      for (const batch of queries.left.each()) {
        const { x } = batch
        for (let i = 0; i < batch.count; i++) x[i] = ((x[i] as number) ?? 0) + 1
      }
    })
    const AddedReader = Game.Inspector("Cow/Added", { queries: { added: AddedCell } }, ({ queries }) =>
      collectIds(queries.added.each()))

    const mutSched = Game.Schedule(Mutate)
    runtime.tick(Game.Schedule(SpawnOne, Game.Schedule.applyDeferred()))
    expect(Inspector.run(runtime, AddedReader)).toEqual([1])

    const c1 = checkpoints.take(mutSched)
    runtime.tick(mutSched)
    const c2 = checkpoints.take(mutSched)
    runtime.tick(mutSched)

    expect(checkpoints.rewind(c2).ok).toBe(true)
    runtime.tick(Game.Schedule(SpawnOne, Game.Schedule.applyDeferred()))
    expect(Inspector.run(runtime, AddedReader)).toEqual([2])

    expect(checkpoints.rewind(c1).ok).toBe(true)
    expect(Inspector.run(runtime, LeftValues)).toEqual([[1, 1]])
  })

  it("shares structural and changed caches across systems and invalidates on writes and rewinds", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const checkpoints = Checkpoint.make(runtime)
    const Spawn = Game.System("Cache/Spawn", {
      commands: Command.allow(Command.spawns(Cell, Left))
    }, ({ commands }) => {
      for (let i = 0; i < 10; i++) commands.spawn(Game.Command.spawn([Cell, i], [Left, true]))
    })
    const WriteEven = Game.System("Cache/WriteEven", { queries: { left: WriteLeft } }, ({ queries }) => {
      for (const batch of queries.left.each()) {
        const { entities, x } = batch
        for (let i = 0; i < batch.count; i++) {
          if (entities[i]! % 2 === 0) x[i] = (x[i] as number) + 100
        }
      }
    })
    let seenA: ReadonlyArray<number> = []
    let seenB: ReadonlyArray<number> = []
    const ReadA = Game.System("Cache/ReadA", {
      queries: { q: Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] }) }
    }, ({ queries }) => { seenA = collectIds(queries.q.each()) })
    const ReadB = Game.System("Cache/ReadB", {
      queries: { q: Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] }) }
    }, ({ queries }) => { seenB = collectIds(queries.q.each()) })
    const step = Game.Schedule(WriteEven, ReadA, ReadB)
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
    runtime.tick(step)
    expect(seenA).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(seenB).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])

    const cp = checkpoints.take(step)
    runtime.tick(step)
    expect(seenA).toEqual([2, 4, 6, 8, 10])
    expect(seenB).toEqual([2, 4, 6, 8, 10])

    expect(checkpoints.rewind(cp).ok).toBe(true)
    runtime.tick(step)
    expect(seenA).toEqual([2, 4, 6, 8, 10])
    expect(seenB).toEqual([2, 4, 6, 8, 10])
  })

  it("maintains live page bounds and recycles pages across distant spawn/despawn waves", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const SeedLeft = Game.System("Pages/SeedLeft", {
      commands: Command.allow(Command.spawns(Cell, Left))
    }, ({ commands }) => {
      for (let i = 0; i < 5; i++) commands.spawn(Game.Command.spawn([Cell, i], [Left, true]))
    })
    const SpawnWave = Game.System("Pages/SpawnWave", {
      commands: Command.allow(Command.spawns(Cell, Right))
    }, ({ commands }) => {
      for (let i = 0; i < 600; i++) commands.spawn(Game.Command.spawn([Cell, i], [Right, true]))
    })
    const DespawnWave = Game.System("Pages/DespawnWave", {
      queries: { right: ReadRight },
      commands: Command.allow(Command.despawns(Right))
    }, ({ queries, commands }) => {
      for (const batch of queries.right.each()) {
        for (let i = 0; i < batch.count; i++) commands.despawn(batch.entities[i]!)
      }
    })
    const wave = Game.Schedule(SpawnWave, Game.Schedule.applyDeferred(), DespawnWave, Game.Schedule.applyDeferred())
    runtime.tick(Game.Schedule(SeedLeft, Game.Schedule.applyDeferred()))
    for (let i = 0; i < 6; i++) runtime.tick(wave)
    expect(Inspector.run(runtime, LeftValues)).toEqual([[1, 0], [2, 1], [3, 2], [4, 3], [5, 4]])
    expect(Inspector.run(runtime, RightValues)).toEqual([])
    expect(Inspector.run(runtime, OptionalCell).map((r) => r.id)).toEqual([1, 2, 3, 4, 5])
  })

  it("tracks same-run spawned ids as a contiguous range and rejects stale numeric targets", () => {
    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      debug: Debug.enable({ hostClock: HostClock.test() })
    }).value
    let keptId: Id | undefined
    const SpawnAndKill = Game.System("Range/SpawnAndKill", {
      commands: Command.allow(Command.spawns(Cell, Left), Command.despawns(Left))
    }, ({ commands }) => {
      keptId = commands.spawn(Game.Command.spawn([Cell, 10], [Left, true]))
      const doomed = commands.spawn(Game.Command.spawn([Cell, 20], [Left, true]))
      commands.despawn(doomed)
    })
    const StaleKill = Game.System("Range/StaleKill", {
      commands: Command.allow(Command.despawns(Left))
    }, ({ commands }) => {
      ;(commands.despawn as unknown as (id: number) => void)(keptId!)
    })
    runtime.tick(Game.Schedule(SpawnAndKill, Game.Schedule.applyDeferred()))
    expect(Inspector.run(runtime, LeftValues)).toEqual([[1, 10]])
    runtime.tick(Game.Schedule(StaleKill, Game.Schedule.applyDeferred()))
    expect(Inspector.run(runtime, LeftValues)).toEqual([[1, 10]])
    expect(runtime.debug.describe().lints.filter((lint) => lint.code === "stale-target")).toHaveLength(1)
  })
})
