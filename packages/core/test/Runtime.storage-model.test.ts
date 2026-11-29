import { describe, expect, it } from "vitest"
import type { QueryEntity } from "@typeonce/ritmo/Query"
import { Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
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
 * - `Descriptor.NumericRecord` (2-field XY and 4-field generic planar
 *   `Float64Array` storage, `set`/`update`/`setRaw`/`updateRaw`/`entryRaw`,
 *   equal-value rewrites, same-object writebacks, NaN, -0), and one declared
 *   with `meta` (`NumQuadMeta`) that gets every write `NumQuad` gets and must
 *   read and change exactly as it does (options once dropped its typed-array
 *   storage)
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
type QuadValue = { readonly a: number; readonly b: number; readonly c: number; readonly d: number }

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
const NumXY = Descriptor.NumericRecord("Model/NumXY", ["x", "y"])
const NumQuad = Descriptor.NumericRecord("Model/NumQuad", ["a", "b", "c", "d"])
const NumQuadMeta = Descriptor.NumericRecord("Model/NumQuadMeta", ["a", "b", "c", "d"], {
  meta: { a: { unit: "px" }, b: { range: [-1e300, 1e300] }, c: { hint: "Mirrors NumQuad.c." } }
})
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
const High = Descriptor.TransientComponent<number>()("Model/High")
const HighExcl = Descriptor.Tag("Model/HighExcl")
const Root = Schema.defineRoot("Model")
const Game = Schema.bind(
  Schema.fragment({ components: { Cell, Left, Right, WideVec, NumXY, NumQuad, NumQuadMeta, OptRec, PlainConstructed, ...Pads, High, HighExcl } }),
  Root
)
const Flow = Game.StateMachine("Model/Flow", { A: {}, B: {} })

type Id = Entity.EntityId<typeof Game.schema, typeof Root>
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

type QuadSpec =
  | { readonly kind: "quad"; readonly a: number; readonly b: number; readonly c: number; readonly d: number }
  | { readonly kind: "equalCopy" }
  | { readonly kind: "sameRef" }

type Op =
  | { readonly kind: "read"; readonly id: Id }
  | { readonly kind: "cellWrite"; readonly mode: "set" | "update"; readonly via: Via; readonly id: Id; readonly spec: ValueSpec }
  | { readonly kind: "wideWrite"; readonly mode: "set" | "update"; readonly id: Id; readonly spec: WideSpec }
  | { readonly kind: "numXYWrite"; readonly mode: "set" | "update" | "setRaw" | "updateRaw"; readonly id: Id; readonly spec: XYSpec }
  | { readonly kind: "numQuadWrite"; readonly mode: "set" | "update" | "setRaw" | "updateRaw"; readonly id: Id; readonly spec: QuadSpec }
  | { readonly kind: "optRecWrite"; readonly mode: "set" | "update" | "setRaw" | "updateRaw"; readonly id: Id; readonly spec: OptRecSpec }
  | { readonly kind: "plainConstructedWrite"; readonly mode: "set" | "update" | "setRaw"; readonly id: Id; readonly spec: XYSpec }
  | { readonly kind: "highSet"; readonly id: Id; readonly value: number }

type Command =
  | {
      readonly kind: "spawn"
      readonly cell: ValueSpec
      readonly wide: WideSpec
      readonly numXY: XYValue
      readonly numQuad: QuadValue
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
      readonly numXY: XYValue
      readonly despawnSameRun: boolean
    }
  | { readonly kind: "insertCell"; readonly id: Id; readonly spec: ValueSpec }
  | { readonly kind: "removeCell"; readonly id: Id }
  | { readonly kind: "insertWide"; readonly id: Id; readonly spec: WideSpec }
  | { readonly kind: "removeWide"; readonly id: Id }
  | { readonly kind: "insertNumXY"; readonly id: Id; readonly value: XYValue; readonly raw: boolean }
  | { readonly kind: "removeNumXY"; readonly id: Id }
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
const WriteNumXY = Game.Query({ selection: { v: Game.Query.write(NumXY) } })
const ReadNumXY = Game.Query({ selection: { v: Game.Query.read(NumXY) } })
const OptNumXY = Game.Query({ selection: { v: Game.Query.optional(NumXY) } })
const WriteNumQuad = Game.Query({ selection: { v: Game.Query.write(NumQuad), m: Game.Query.write(NumQuadMeta) } })
const ReadNumQuad = Game.Query({ selection: { v: Game.Query.read(NumQuad) } })
const ReadNumQuadMeta = Game.Query({ selection: { v: Game.Query.read(NumQuadMeta) } })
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
const ChangedNumXY = Game.Query({ selection: { v: Game.Query.read(NumXY) }, filters: [Game.Query.changed(NumXY)] })
const ChangedNumXYPeer = Game.Query({ selection: { v: Game.Query.read(NumXY) }, filters: [Game.Query.changed(NumXY)] })
const ChangedNumQuad = Game.Query({ selection: { v: Game.Query.read(NumQuad) }, filters: [Game.Query.changed(NumQuad)] })
const ChangedNumQuadMeta = Game.Query({ selection: { v: Game.Query.read(NumQuadMeta) }, filters: [Game.Query.changed(NumQuadMeta)] })
const ChangedOptRec = Game.Query({ selection: { v: Game.Query.read(OptRec) }, filters: [Game.Query.changed(OptRec)] })
const ChangedPlainC = Game.Query({ selection: { v: Game.Query.read(PlainConstructed) }, filters: [Game.Query.changed(PlainConstructed)] })
const AddedCell = Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.added(Cell)] })
const AddedNumXY = Game.Query({ selection: { v: Game.Query.read(NumXY) }, filters: [Game.Query.added(NumXY)] })

const access = {
  queries: {
    writeLeft: WriteLeft,
    writeRight: WriteRight,
    readLeft: ReadLeft,
    readRight: ReadRight,
    writeWide: WriteWide,
    readWide: ReadWide,
    writeNumXY: WriteNumXY,
    readNumXY: ReadNumXY,
    writeNumQuad: WriteNumQuad,
    writeOptRec: WriteOptRec,
    writePlainC: WritePlainC,
    writeHigh: WriteHigh,
    everyone: Everyone,
    holders: Holders
  },
  commands: Game.System.commands(
    Game.System.spawns(Cell, Left, Right, WideVec, NumXY, NumQuad, NumQuadMeta, OptRec, PlainConstructed, High, HighExcl),
    Game.System.inserts(Cell, WideVec, NumXY, OptRec, High, HighExcl),
    Game.System.removes(Cell, WideVec, NumXY, OptRec, High, HighExcl),
    Game.System.despawns(Cell)
  )
}

const LeftValues = Game.Inspector("Model/LeftValues", { queries: { q: ReadLeft } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.x.get(e)] as const))
const RightValues = Game.Inspector("Model/RightValues", { queries: { q: ReadRight } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.x.get(e)] as const))
const WideValues = Game.Inspector("Model/WideValues", { queries: { q: ReadWide } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.v.get(e)] as const))
const OptWideValues = Game.Inspector("Model/OptWideValues", { queries: { q: OptWide } }, ({ queries }) =>
  queries.q.each().map((e) => ({ id: e.id, has: queries.q.data.v.has(e), value: queries.q.data.v.get(e) })))
const NumXYValues = Game.Inspector("Model/NumXYValues", { queries: { q: ReadNumXY } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.v.get(e)] as const))
const OptNumXYValues = Game.Inspector("Model/OptNumXYValues", { queries: { q: OptNumXY } }, ({ queries }) =>
  queries.q.each().map((e) => ({ id: e.id, has: queries.q.data.v.has(e), value: queries.q.data.v.get(e) })))
const NumQuadValues = Game.Inspector("Model/NumQuadValues", { queries: { q: ReadNumQuad } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.v.get(e)] as const))
const NumQuadMetaValues = Game.Inspector("Model/NumQuadMetaValues", { queries: { q: ReadNumQuadMeta } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.v.get(e)] as const))
const OptRecValues = Game.Inspector("Model/OptRecValues", { queries: { q: ReadOptRec } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.v.get(e)] as const))
const PlainCValues = Game.Inspector("Model/PlainCValues", { queries: { q: ReadPlainC } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.v.get(e)] as const))
const HighValuesA = Game.Inspector("Model/HighValuesA", { queries: { q: ReadHigh } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.h.get(e)] as const))
const HighValuesB = Game.Inspector("Model/HighValuesB", { queries: { q: ReadHighShared } }, ({ queries }) =>
  queries.q.each().map((e) => [e.id, queries.q.data.h.get(e)] as const))
const OptionalCell = Game.Inspector("Model/Optional", { queries: { q: Everyone } }, ({ queries }) =>
  queries.q.each().map((e) => ({ id: e.id, has: queries.q.data.x.has(e), value: queries.q.data.x.get(e) })))

/** Exact change semantics (storage-agnostic, identical in debug and release). */
const numDiffers = (a: number, b: number) => a !== b && (a === a || b === b)
const refDiffers = (a: unknown, b: unknown) => a !== b && (a === a || b === b)
const xyDiffers = (a: XYValue, b: XYValue) => numDiffers(a.x, b.x) || numDiffers(a.y, b.y)
const quadDiffers = (a: QuadValue, b: QuadValue) =>
  numDiffers(a.a, b.a) || numDiffers(a.b, b.b) || numDiffers(a.c, b.c) || numDiffers(a.d, b.d)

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

const randomQuadSpec = (rng: ReturnType<typeof random>, forRaw: boolean): QuadSpec => {
  const r = rng.next()
  if (!forRaw && r < 0.2) return { kind: "equalCopy" }
  if (!forRaw && r < 0.35) return { kind: "sameRef" }
  return {
    kind: "quad",
    a: randomCoord(rng, !forRaw),
    b: randomCoord(rng, !forRaw),
    c: randomCoord(rng, !forRaw),
    d: randomCoord(rng, !forRaw)
  }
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
    ...(debug ? { debug: { hostClock: HostClock.test() } } : {})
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
  const materializeQuad = (spec: QuadSpec, current: QuadValue | undefined): QuadValue => {
    switch (spec.kind) {
      case "quad": return { a: spec.a, b: spec.b, c: spec.c, d: spec.d }
      case "equalCopy": return current !== undefined ? { a: current.a, b: current.b, c: current.c, d: current.d } : { a: 0, b: 0, c: 0, d: 0 }
      case "sameRef": return current ?? { a: 0, b: 0, c: 0, d: 0 }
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
      const left = queries.writeLeft.data
      const right = queries.writeRight.data
      const writeWide = queries.writeWide.data
      const writeNumXY = queries.writeNumXY.data
      const writeNumQuad = queries.writeNumQuad.data
      const writeOptRec = queries.writeOptRec.data
      const writePlainC = queries.writePlainC.data
      const writeHigh = queries.writeHigh.data

      for (const op of plan.ops) {
        if (op.kind === "read") {
          const fl = queries.readLeft.get(op.id)
          if (fl.ok) void queries.readLeft.data.x.get(fl.value)
          const fr = queries.readRight.get(op.id)
          if (fr.ok) void queries.readRight.data.x.get(fr.value)
          const fw = queries.readWide.get(op.id)
          if (fw.ok) void queries.readWide.data.v.get(fw.value)
          const fn = queries.readNumXY.get(op.id)
          if (fn.ok) void queries.readNumXY.data.v.get(fn.value)
          continue
        }
        if (op.kind === "cellWrite") {
          const found = op.via === "left" ? queries.writeLeft.get(op.id) : queries.writeRight.get(op.id)
          if (!found.ok) continue
          const slot = op.via === "left" ? left.x : right.x
          const cur = slot.get(found.value)
          const next = materializeCell(op.spec, cur)
          if (op.mode === "set") slot.set(found.value, next)
          else slot.update(found.value, () => next)
          continue
        }
        if (op.kind === "wideWrite") {
          const found = queries.writeWide.get(op.id)
          if (!found.ok) continue
          const cur = writeWide.v.get(found.value)
          const next = materializeWide(op.spec, cur)
          if (op.mode === "set") writeWide.v.set(found.value, next)
          else writeWide.v.update(found.value, () => next)
          continue
        }
        if (op.kind === "numXYWrite") {
          const found = queries.writeNumXY.get(op.id)
          if (!found.ok) continue
          const cur = writeNumXY.v.get(found.value)
          const next = materializeXY(op.spec, cur)
          if (op.mode === "set") writeNumXY.v.set(found.value, next)
          else if (op.mode === "update") writeNumXY.v.update(found.value, () => next)
          else if (op.mode === "setRaw") {
            const res = writeNumXY.v.setRaw(found.value, next)
            if (!res.ok) rawFailures++
          } else {
            const res = writeNumXY.v.updateRaw(found.value, () => next)
            if (!res.ok) rawFailures++
          }
          continue
        }
        if (op.kind === "numQuadWrite") {
          const found = queries.writeNumQuad.get(op.id)
          if (!found.ok) continue
          const cur = writeNumQuad.v.get(found.value)
          const next = materializeQuad(op.spec, cur)
          for (const cell of [writeNumQuad.v, writeNumQuad.m]) {
            if (op.mode === "set") cell.set(found.value, next)
            else if (op.mode === "update") cell.update(found.value, () => next)
            else if (op.mode === "setRaw") {
              const res = cell.setRaw(found.value, next)
              if (!res.ok) rawFailures++
            } else {
              const res = cell.updateRaw(found.value, () => next)
              if (!res.ok) rawFailures++
            }
          }
          continue
        }
        if (op.kind === "optRecWrite") {
          const found = queries.writeOptRec.get(op.id)
          if (!found.ok) continue
          const cur = writeOptRec.v.get(found.value)
          const next = materializeOptRec(op.spec, cur)
          if (op.mode === "set") writeOptRec.v.set(found.value, next)
          else if (op.mode === "update") writeOptRec.v.update(found.value, () => next)
          else if (op.mode === "setRaw") {
            const res = writeOptRec.v.setRaw(found.value, next)
            if (!res.ok) rawFailures++
          } else {
            const res = writeOptRec.v.updateRaw(found.value, () => next)
            if (!res.ok) rawFailures++
          }
          continue
        }
        if (op.kind === "plainConstructedWrite") {
          const found = queries.writePlainC.get(op.id)
          if (!found.ok) continue
          const cur = writePlainC.v.get(found.value)
          const next = materializeXY(op.spec, cur)
          if (op.mode === "set") writePlainC.v.set(found.value, next)
          else if (op.mode === "update") writePlainC.v.update(found.value, () => next)
          else {
            const res = writePlainC.v.setRaw(found.value, next)
            if (!res.ok) rawFailures++
          }
          continue
        }
        if (op.kind === "highSet") {
          const found = queries.writeHigh.get(op.id)
          if (found.ok) writeHigh.h.set(found.value, op.value)
        }
      }

      for (const cmd of plan.commands) {
        if (cmd.kind === "spawn") {
          const entries: Array<any> = [
            [Cell, materializeCell(cmd.cell, undefined)],
            [WideVec, materializeWide(cmd.wide, undefined)],
            cmd.useEntryRaw ? Game.Command.entryRaw(NumXY, { x: cmd.numXY.x, y: cmd.numXY.y }) : [NumXY, { x: cmd.numXY.x, y: cmd.numXY.y }],
            [NumQuad, { a: cmd.numQuad.a, b: cmd.numQuad.b, c: cmd.numQuad.c, d: cmd.numQuad.d }],
            [NumQuadMeta, { a: cmd.numQuad.a, b: cmd.numQuad.b, c: cmd.numQuad.c, d: cmd.numQuad.d }],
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
            [NumXY, { x: cmd.numXY.x, y: cmd.numXY.y }],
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
        else if (cmd.kind === "insertNumXY") {
          if (cmd.raw) {
            const entry = Game.Command.entryRaw(NumXY, { x: cmd.value.x, y: cmd.value.y })
            if (entry.ok) commands.insert(found.value, entry.value)
          } else {
            commands.insert(found.value, [NumXY, { x: cmd.value.x, y: cmd.value.y }])
          }
        } else if (cmd.kind === "removeNumXY") commands.remove(found.value, NumXY)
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
  const transitions = Game.Schedule.transitions(Game.Schedule.onExit(Flow, "A", phase), Game.Schedule.onExit(Flow, "B", phase))
  const Toggle = Game.System("Model/Toggle", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
    nextMachines.flow.set({ _tag: flow === "A" ? "B" : "A" })
  })

  let seen = {
    changedCell: [] as ReadonlyArray<Id>,
    changedCellPeer: [] as ReadonlyArray<Id>,
    changedWide: [] as ReadonlyArray<Id>,
    changedWidePeer: [] as ReadonlyArray<Id>,
    changedNumXY: [] as ReadonlyArray<Id>,
    changedNumXYPeer: [] as ReadonlyArray<Id>,
    changedNumQuad: [] as ReadonlyArray<Id>,
    changedNumQuadMeta: [] as ReadonlyArray<Id>,
    changedOptRec: [] as ReadonlyArray<Id>,
    changedPlainC: [] as ReadonlyArray<Id>,
    addedCell: [] as ReadonlyArray<Id>,
    addedNumXY: [] as ReadonlyArray<Id>
  }

  const Reader = Game.System(
    "Model/Reader",
    {
      queries: {
        changedCell: ChangedCell,
        changedWide: ChangedWide,
        changedNumXY: ChangedNumXY,
        changedNumQuad: ChangedNumQuad,
        changedNumQuadMeta: ChangedNumQuadMeta,
        changedOptRec: ChangedOptRec,
        changedPlainC: ChangedPlainC,
        addedCell: AddedCell,
        addedNumXY: AddedNumXY
      }
    },
    ({ queries }) => {
      seen.changedCell = queries.changedCell.each().map((e) => e.id)
      seen.changedWide = queries.changedWide.each().map((e) => e.id)
      seen.changedNumXY = queries.changedNumXY.each().map((e) => e.id)
      seen.changedNumQuad = queries.changedNumQuad.each().map((e) => e.id)
      seen.changedNumQuadMeta = queries.changedNumQuadMeta.each().map((e) => e.id)
      seen.changedOptRec = queries.changedOptRec.each().map((e) => e.id)
      seen.changedPlainC = queries.changedPlainC.each().map((e) => e.id)
      seen.addedCell = queries.addedCell.each().map((e) => e.id)
      seen.addedNumXY = queries.addedNumXY.each().map((e) => e.id)
    }
  )
  const PeerReader = Game.System(
    "Model/PeerReader",
    { queries: { changedCell: ChangedCellPeer, changedWide: ChangedWidePeer, changedNumXY: ChangedNumXYPeer } },
    ({ queries }) => {
      seen.changedCellPeer = queries.changedCell.each().map((e) => e.id)
      seen.changedWidePeer = queries.changedWide.each().map((e) => e.id)
      seen.changedNumXYPeer = queries.changedNumXY.each().map((e) => e.id)
    }
  )
  const readers = Game.Schedule(Reader, PeerReader)

  // Slots kept from an empty run must become stale after their run.
  type LeftEntity = QueryEntity<typeof Game.schema, typeof WriteLeft>
  let keptGet: ((entity: LeftEntity) => CellValue) | undefined
  let keptSet: ((entity: LeftEntity, value: CellValue) => void) | undefined
  let keptEntity: LeftEntity | undefined
  const Keep = Game.System("Model/Keep", { queries: { left: WriteLeft } }, ({ queries }) => {
    const { x } = queries.left.data
    keptGet = (e) => x.get(e)
    keptSet = (e, v) => x.set(e, v)
  })
  const UseKept = Game.System("Model/UseKept", { queries: { left: WriteLeft } }, ({ queries }) => {
    void queries.left.data
    keptEntity = queries.left.each()[0]
    if (keptEntity === undefined) return
    const cur = keptGet!(keptEntity)
    keptSet!(keptEntity, cur)
  })

  const observe = () => {
    runtime.tick(readers)
    const state = {
      left: runtime.inspect(LeftValues),
      right: runtime.inspect(RightValues),
      optionalCell: runtime.inspect(OptionalCell),
      wide: runtime.inspect(WideValues),
      optWide: runtime.inspect(OptWideValues),
      numXY: runtime.inspect(NumXYValues),
      optNumXY: runtime.inspect(OptNumXYValues),
      numQuad: runtime.inspect(NumQuadValues),
      numQuadMeta: runtime.inspect(NumQuadMetaValues),
      optRec: runtime.inspect(OptRecValues),
      plainC: runtime.inspect(PlainCValues),
      highA: runtime.inspect(HighValuesA),
      highB: runtime.inspect(HighValuesB),
      seen: { ...seen },
      checksum: runtime.checksum(),
      rawFailures
    }
    runtime.tick(Game.Schedule(UseKept))
    const e = keptEntity
    if (e !== undefined) {
      let staleOk = true
      try { keptGet!(e); staleOk = false } catch (err) { if (!/was used after the run/.test(String(err))) throw err }
      try { keptSet!(e, 0); staleOk = false } catch (err) { if (!/was used after the run/.test(String(err))) throw err }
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
const SEEDS = envInt("RITMO_FUZZ_SEEDS", 36)
const STEPS = envInt("RITMO_FUZZ_STEPS", 120)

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
  const mQuad = (spec: QuadSpec, cur: QuadValue | undefined): QuadValue => {
    switch (spec.kind) {
      case "quad": return { a: spec.a, b: spec.b, c: spec.c, d: spec.d }
      case "equalCopy": return cur !== undefined ? { a: cur.a, b: cur.b, c: cur.c, d: cur.d } : { a: 0, b: 0, c: 0, d: 0 }
      case "sameRef": return cur ?? { a: 0, b: 0, c: 0, d: 0 }
    }
  }

  let sides = new Map<Id, { readonly left: boolean; readonly right: boolean }>()
  let cells = new Map<Id, CellValue>()
  let wides = new Map<Id, WideVecValue>()
  let numXYs = new Map<Id, XYValue>()
  let numQuads = new Map<Id, QuadValue>()
  let optRecs = new Map<Id, OptRecValue>()
  let plainCs = new Map<Id, XYValue>()
  let highs = new Map<Id, number>()
  let highExcls = new Set<Id>()
  let flow: FlowState = "A"

  let pendingChangedCell = new Set<Id>()
  let pendingChangedWide = new Set<Id>()
  let pendingChangedNumXY = new Set<Id>()
  let pendingChangedNumQuad = new Set<Id>()
  let pendingChangedOptRec = new Set<Id>()
  let pendingChangedPlainC = new Set<Id>()
  let pendingAddedCell = new Set<Id>()
  let pendingAddedNumXY = new Set<Id>()

  const applyModelPlan = (plan: Plan, spawned: ReadonlyArray<Id>, applyDeferred: boolean) => {
    if (plan.outcome !== "ok") return
    const savedCell = new Map<Id, CellValue>()
    const savedWide = new Map<Id, WideVecValue>()
    const savedNumXY = new Map<Id, XYValue>()
    const savedNumQuad = new Map<Id, QuadValue>()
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
      } else if (op.kind === "numXYWrite") {
        if (!numXYs.has(op.id)) continue
        const next = mXY(op.spec, numXYs.get(op.id))
        if ((op.mode === "setRaw" || op.mode === "updateRaw") && (!Number.isFinite(next.x) || !Number.isFinite(next.y))) continue
        if (!savedNumXY.has(op.id)) savedNumXY.set(op.id, numXYs.get(op.id)!)
        numXYs.set(op.id, next)
      } else if (op.kind === "numQuadWrite") {
        if (!numQuads.has(op.id)) continue
        const next = mQuad(op.spec, numQuads.get(op.id))
        if ((op.mode === "setRaw" || op.mode === "updateRaw") && (!Number.isFinite(next.a) || !Number.isFinite(next.b) || !Number.isFinite(next.c) || !Number.isFinite(next.d))) continue
        if (!savedNumQuad.has(op.id)) savedNumQuad.set(op.id, numQuads.get(op.id)!)
        numQuads.set(op.id, next)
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
    for (const [id, before] of savedNumXY) if (xyDiffers(before, numXYs.get(id)!)) pendingChangedNumXY.add(id)
    for (const [id, before] of savedNumQuad) if (quadDiffers(before, numQuads.get(id)!)) pendingChangedNumQuad.add(id)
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
        numXYs.set(id, { x: cmd.numXY.x, y: cmd.numXY.y })
        numQuads.set(id, { a: cmd.numQuad.a, b: cmd.numQuad.b, c: cmd.numQuad.c, d: cmd.numQuad.d })
        optRecs.set(id, cmd.optRec.vx !== undefined ? { x: cmd.optRec.x, y: cmd.optRec.y, vx: cmd.optRec.vx } : { x: cmd.optRec.x, y: cmd.optRec.y })
        plainCs.set(id, { x: cmd.plainConstructed.x, y: cmd.plainConstructed.y })
        if (cmd.high !== undefined) highs.set(id, cmd.high)
        if (cmd.highExcl) highExcls.add(id)
        pendingChangedCell.add(id)
        pendingChangedWide.add(id)
        pendingChangedNumXY.add(id)
        pendingChangedNumQuad.add(id)
        pendingChangedOptRec.add(id)
        pendingChangedPlainC.add(id)
        pendingAddedCell.add(id)
        pendingAddedNumXY.add(id)
      } else if (cmd.kind === "spawnAndMutate") {
        const id = spawned[spawnIdx++]!
        if (!cmd.despawnSameRun) {
          sides.set(id, { left: true, right: false })
          cells.set(id, mCell(cmd.nextCell, undefined))
          numXYs.set(id, { x: cmd.numXY.x, y: cmd.numXY.y })
          pendingChangedCell.add(id)
          pendingChangedNumXY.add(id)
          pendingAddedCell.add(id)
          pendingAddedNumXY.add(id)
        }
      } else if (cmd.kind === "despawn") {
        if (!heldCellBefore.has(cmd.id) || !sides.has(cmd.id)) continue
        sides.delete(cmd.id)
        cells.delete(cmd.id)
        wides.delete(cmd.id)
        numXYs.delete(cmd.id)
        numQuads.delete(cmd.id)
        optRecs.delete(cmd.id)
        plainCs.delete(cmd.id)
        highs.delete(cmd.id)
        highExcls.delete(cmd.id)
        pendingChangedCell.delete(cmd.id)
        pendingChangedWide.delete(cmd.id)
        pendingChangedNumXY.delete(cmd.id)
        pendingChangedNumQuad.delete(cmd.id)
        pendingChangedOptRec.delete(cmd.id)
        pendingChangedPlainC.delete(cmd.id)
        pendingAddedCell.delete(cmd.id)
        pendingAddedNumXY.delete(cmd.id)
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
        } else if (cmd.kind === "insertNumXY") {
          if (cmd.raw && (!Number.isFinite(cmd.value.x) || !Number.isFinite(cmd.value.y))) continue
          if (!numXYs.has(cmd.id)) pendingAddedNumXY.add(cmd.id)
          numXYs.set(cmd.id, { x: cmd.value.x, y: cmd.value.y })
          pendingChangedNumXY.add(cmd.id)
        } else if (cmd.kind === "removeNumXY") {
          numXYs.delete(cmd.id)
          pendingChangedNumXY.delete(cmd.id)
          pendingAddedNumXY.delete(cmd.id)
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
    diffPairs("numXY", r.numXY, d.numXY)
    diffPairs("numQuad", r.numQuad, d.numQuad)
    diffPairs("numQuadMeta", r.numQuadMeta, d.numQuadMeta)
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
    diffOpt("optNumXY", r.optNumXY, d.optNumXY)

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
    checkMap("numXY", r.numXY, numXYs)
    checkMap("numQuad", r.numQuad, numQuads)
    checkMap("numQuadMeta", r.numQuadMeta, numQuads)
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
    checkStream("changedNumXY", r.seen.changedNumXY, pendingChangedNumXY, numXYs)
    checkStream("changedNumXYPeer", r.seen.changedNumXYPeer, pendingChangedNumXY, numXYs)
    checkStream("changedNumQuad", r.seen.changedNumQuad, pendingChangedNumQuad, numQuads)
    checkStream("changedNumQuadMeta", r.seen.changedNumQuadMeta, pendingChangedNumQuad, numQuads)
    checkStream("changedOptRec", r.seen.changedOptRec, pendingChangedOptRec, optRecs)
    checkStream("changedPlainC", r.seen.changedPlainC, pendingChangedPlainC, plainCs)
    checkStream("addedCell", r.seen.addedCell, pendingAddedCell, cells)
    checkStream("addedNumXY", r.seen.addedNumXY, pendingAddedNumXY, numXYs)

    pendingChangedCell = new Set()
    pendingChangedWide = new Set()
    pendingChangedNumXY = new Set()
    pendingChangedNumQuad = new Set()
    pendingChangedOptRec = new Set()
    pendingChangedPlainC = new Set()
    pendingAddedCell = new Set()
    pendingAddedNumXY = new Set()

    // 3. Periodic snapshot equality + cross-mode restore (release snapshot -> debug runtime and vice versa).
    // Only when all saveable components hold finite numbers (NaN serializes as null in JSON).
    if (checkSnapshot) {
      const allFinite = [...numXYs.values()].every((v) => Number.isFinite(v.x) && Number.isFinite(v.y))
        && [...numQuads.values()].every((v) => Number.isFinite(v.a) && Number.isFinite(v.b) && Number.isFinite(v.c) && Number.isFinite(v.d))
        && [...optRecs.values()].every((v) => Number.isFinite(v.x) && Number.isFinite(v.y) && (v.vx === undefined || Number.isFinite(v.vx)))
        && [...plainCs.values()].every((v) => Number.isFinite(v.x) && Number.isFinite(v.y))
      if (allFinite) {
        const snapRelRes = rel.runtime.snapshot()
        const snapDbgRes = dbg.runtime.snapshot()
        if (!snapRelRes.ok || !snapDbgRes.ok) {
          problems.push(`snapshot failed: rel=${snapRelRes.ok}, dbg=${snapDbgRes.ok}`)
        } else {
          const snapRel = JSON.stringify(snapRelRes.value)
          const snapDbg = JSON.stringify(snapDbgRes.value)
          if (snapRel !== snapDbg) problems.push("snapshot JSON differs between release and debug")
          const restoredDbg = Game.Runtime.make({
            services: Game.Runtime.services(),
            machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "A" })),
            debug: { hostClock: HostClock.test() }
          }).value
          const restoredRel = Game.Runtime.make({
            services: Game.Runtime.services(),
            machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "A" }))
          }).value
          const res1 = restoredDbg.restore(JSON.parse(snapRel))
          const res2 = restoredRel.restore(JSON.parse(snapDbg))
          if (!res1.ok || !res2.ok) problems.push(`cross-mode restore failed: dbg=${res1.ok}, rel=${res2.ok}`)
          else {
            const c1 = restoredDbg.checksum()
            const c2 = restoredRel.checksum()
            if (!c1.ok || !c2.ok || c1.value !== c2.value) {
              problems.push(`restored checksum differs: dbg=${JSON.stringify(c1)}, rel=${JSON.stringify(c2)}`)
            }
            diffPairs("restored numXY", restoredRel.inspect(NumXYValues), restoredDbg.inspect(NumXYValues))
            diffPairs("restored numQuad", restoredRel.inspect(NumQuadValues), restoredDbg.inspect(NumQuadValues))
            diffPairs("restored numQuadMeta", restoredRel.inspect(NumQuadMetaValues), restoredDbg.inspect(NumQuadMetaValues))
            diffPairs("restored optRec", restoredRel.inspect(OptRecValues), restoredDbg.inspect(OptRecValues))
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
      } else if (roll < 0.34 && numXYs.has(id)) {
        const mRoll = rng.next()
        const mode = mRoll < 0.45 ? "set" : mRoll < 0.75 ? "update" : mRoll < 0.88 ? "setRaw" : "updateRaw"
        ops.push({ kind: "numXYWrite", mode, id, spec: randomXYSpec(rng, mode === "setRaw" || mode === "updateRaw") })
      } else if (roll < 0.46 && numQuads.has(id)) {
        const mRoll = rng.next()
        const mode = mRoll < 0.45 ? "set" : mRoll < 0.75 ? "update" : mRoll < 0.88 ? "setRaw" : "updateRaw"
        ops.push({ kind: "numQuadWrite", mode, id, spec: randomQuadSpec(rng, mode === "setRaw" || mode === "updateRaw") })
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
        numXY: { x: 9, y: 9 },
        numQuad: { a: 1, b: 2, c: 3, d: 4 },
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
      } else if (roll < 0.64) {
        if (numXYs.has(id) && rng.next() < 0.5) commands.push({ kind: "removeNumXY", id })
        else commands.push({ kind: "insertNumXY", id, value: { x: randomCoord(rng, false), y: randomCoord(rng, false) }, raw: rng.next() < 0.4 })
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
            numXY: { x: randomCoord(rng, false), y: randomCoord(rng, false) },
            despawnSameRun: rng.next() < 0.5
          })
        } else {
          commands.push({
            kind: "spawn",
            cell: randomValueSpec(rng, false),
            wide: randomWideSpec(rng, false),
            numXY: { x: randomCoord(rng, false), y: randomCoord(rng, false) },
            numQuad: { a: randomCoord(rng, false), b: randomCoord(rng, false), c: randomCoord(rng, false), d: randomCoord(rng, false) },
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
      numXY: { x: index - 160, y: index * 0.5 },
      numQuad: { a: index, b: -index, c: index * 0.25, d: 1 },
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
    readonly relCp: ReturnType<typeof rel.runtime.checkpoint>
    readonly dbgCp: ReturnType<typeof dbg.runtime.checkpoint>
    readonly sides: typeof sides
    readonly cells: typeof cells
    readonly wides: typeof wides
    readonly numXYs: typeof numXYs
    readonly numQuads: typeof numQuads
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
        const preRel = rel.runtime.checkpoint(rel.readers)
        const preDbg = dbg.runtime.checkpoint(dbg.readers)
        const p = writesPlan("ok")
        rel.setPlan(p)
        dbg.setPlan(p)
        rel.runtime.tick(Game.Schedule(rel.Run, rel.Reader, rel.PeerReader))
        dbg.runtime.tick(Game.Schedule(dbg.Run, dbg.Reader, dbg.PeerReader))
        expect(rel.runtime.rewind(preRel).ok, `${where} rel pre-write rewind`).toBe(true)
        expect(dbg.runtime.rewind(preDbg).ok, `${where} dbg pre-write rewind`).toBe(true)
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
        relCp: rel.runtime.checkpoint(rel.readers),
        dbgCp: dbg.runtime.checkpoint(dbg.readers),
        sides: new Map(sides),
        cells: new Map(cells),
        wides: new Map(wides),
        numXYs: new Map(numXYs),
        numQuads: new Map(numQuads),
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
      const relRw = rel.runtime.rewind(mark.relCp)
      const dbgRw = dbg.runtime.rewind(mark.dbgCp)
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
        numXYs = new Map(mark.numXYs)
        numQuads = new Map(mark.numQuads)
        optRecs = new Map(mark.optRecs)
        plainCs = new Map(mark.plainCs)
        highs = new Map(mark.highs)
        highExcls = new Set(mark.highExcls)
        flow = mark.flow
        rel.setFlow(flow)
        dbg.setFlow(flow)
        pendingChangedCell = new Set()
        pendingChangedWide = new Set()
        pendingChangedNumXY = new Set()
        pendingChangedNumQuad = new Set()
        pendingChangedOptRec = new Set()
        pendingChangedPlainC = new Set()
        pendingAddedCell = new Set()
        pendingAddedNumXY = new Set()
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
    Math.max(120_000, SEEDS * 5_000)
  )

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
    const Reader = Game.System("Model/LateReader", { queries: { changed: ChangedCell } }, ({ queries }) => {
      if (reading) seen = queries.changed.each().map((entity) => entity.id)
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
    const Bump = BigGame.System("Over32/Bump", { queries: { q: QWriteHigh } }, ({ queries }) => {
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
    const Mutate = Game.System("Cow/Mutate", { queries: { left: WriteLeft } }, ({ queries }) => {
      const { x } = queries.left.data
      for (const e of queries.left.each()) x.set(e, ((x.get(e) as number) ?? 0) + 1)
    })
    const AddedReader = Game.Inspector("Cow/Added", { queries: { added: AddedCell } }, ({ queries }) =>
      queries.added.each().map((e) => e.id))

    const mutSched = Game.Schedule(Mutate)
    runtime.tick(Game.Schedule(SpawnOne, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(AddedReader)).toEqual([1])

    const c1 = runtime.checkpoint(mutSched)
    runtime.tick(mutSched)
    const c2 = runtime.checkpoint(mutSched)
    runtime.tick(mutSched)

    expect(runtime.rewind(c2).ok).toBe(true)
    runtime.tick(Game.Schedule(SpawnOne, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(AddedReader)).toEqual([2])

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
    }, ({ queries }) => { seenA = queries.q.each().map((e) => e.id) })
    const ReadB = Game.System("Cache/ReadB", {
      queries: { q: Game.Query({ selection: { x: Game.Query.read(Cell) }, filters: [Game.Query.changed(Cell)] }) }
    }, ({ queries }) => { seenB = queries.q.each().map((e) => e.id) })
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
    expect(runtime.inspect(OptionalCell).map((r) => r.id)).toEqual([1, 2, 3, 4, 5])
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
      ;(commands.despawn as unknown as (id: number) => void)(keptId!)
    })
    runtime.tick(Game.Schedule(SpawnAndKill, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(LeftValues)).toEqual([[1, 10]])
    runtime.tick(Game.Schedule(StaleKill, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(LeftValues)).toEqual([[1, 10]])
    expect(runtime.debug.describe().lints.filter((lint) => lint.code === "stale-target")).toHaveLength(1)
  })
})
