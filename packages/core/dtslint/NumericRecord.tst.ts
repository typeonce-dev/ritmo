import { Descriptor, Schema } from "@typeonce/ritmo"
import type { Descriptor as DescriptorType, SchemaIssues } from "@typeonce/ritmo/Descriptor"
import type * as Result from "@typeonce/ritmo/Result"
import { describe, expect, it } from "tstyche"

const Pos = Descriptor.NumericRecord("NR/Pos", ["x", "y"])
const Bounds = Descriptor.NumericRecord("NR/Bounds", ["x", "y", "w", "h"])
const Single = Descriptor.NumericRecord("NR/Single", ["value"])
const ImmutablePos = Descriptor.NumericRecord("NR/ImmutablePos", ["x", "y"], { immutable: true })

const Root = Schema.defineRoot("NR")
const Game = Schema.bind(Schema.fragment({ components: { Pos, Bounds, Single, ImmutablePos } }), Root)

type Exact = { readonly x: number; readonly y: number }
type WithOptional = { readonly x: number; readonly y: number; readonly vx?: number }
type WithExtra = { readonly x: number; readonly y: number; readonly z: number }
type MissingRequired = { readonly x: number; readonly y?: number }
type WithIndex = { readonly x: number; readonly y: number; readonly [k: string]: number }

declare const exact: Exact
declare const withOptional: WithOptional
declare const withExtra: WithExtra
declare const missingRequired: MissingRequired
declare const withIndex: WithIndex

describe("Descriptor.NumericRecord types", () => {
  it("infers exact readonly number record value types", () => {
    expect<DescriptorType.Value<typeof Pos>>().type.toBe<{ readonly x: number; readonly y: number }>()
    expect<DescriptorType.Value<typeof Bounds>>().type.toBe<{ readonly x: number; readonly y: number; readonly w: number; readonly h: number }>()
    expect<DescriptorType.Value<typeof Single>>().type.toBe<{ readonly value: number }>()
    expect<DescriptorType.Value<typeof ImmutablePos>>().type.toBe<{ readonly x: number; readonly y: number }>()
  })

  it("rejects invalid field lists at compile time", () => {
    // @ts-expect-error Source has 0 element(s) but target requires 1
    Descriptor.NumericRecord("NR/Empty", [])

    // @ts-expect-error each field name must be unique
    Descriptor.NumericRecord("NR/Dup", ["x", "y", "x"])

    // @ts-expect-error field names must be non-empty literal strings
    Descriptor.NumericRecord("NR/Blank", [""])

    const dynamic: [string, ...Array<string>] = ["x", "y"]
    // @ts-expect-error NumericRecord needs a literal tuple
    Descriptor.NumericRecord("NR/Dynamic", dynamic)

    // @ts-expect-error supports at most 8 numeric fields
    Descriptor.NumericRecord("NR/TooMany", ["a", "b", "c", "d", "e", "f", "g", "h", "i"])
  })

  it("rejects extra, optional, or indexed fields on set, update, spawn, and insert", () => {
    const Q = Game.Query({ selection: { pos: Game.Query.write(Pos) } })

    Game.System(
      "NR/WriteCheck",
      {
        queries: { q: Q },
        commands: Game.System.commands(Game.System.spawns(Pos), Game.System.inserts(Pos))
      },
      ({ queries, commands }) => {
        const { pos } = queries.q.data
        for (const entity of queries.q.each()) {
          // Valid writes
          const cur = pos.get(entity)
          expect(cur).type.toBe<{ readonly x: number; readonly y: number }>()
          pos.set(entity, cur)
          pos.set(entity, exact)
          pos.set(entity, { x: cur.x + 1, y: cur.y })
          pos.update(entity, (p) => ({ x: p.x + 1, y: p.y }))
          const rawRes = pos.setRaw(entity, exact)
          expect(rawRes).type.toBe<Result.Result<void, SchemaIssues>>()
          const updRawRes = pos.updateRaw(entity, (p) => ({ x: p.x + 1, y: p.y }))
          expect(updRawRes).type.toBe<Result.Result<void, SchemaIssues>>()

          // set rejects extra/optional/missing/indexed fields (even through variables)
          // @ts-expect-error NR/Pos has no field vx
          pos.set(entity, withOptional)
          // @ts-expect-error NR/Pos has no field z
          pos.set(entity, withExtra)
          // @ts-expect-error is not assignable
          pos.set(entity, missingRequired)
          // @ts-expect-error NR/Pos has no field
          pos.set(entity, withIndex)
          // @ts-expect-error NR/Pos has no field vx
          pos.set(entity, { x: 1, y: 2, vx: 7 })

          // update rejects extra/optional fields
          // @ts-expect-error NR/Pos has no field vx
          pos.update(entity, () => withOptional)
          // @ts-expect-error NR/Pos has no field z
          pos.update(entity, () => withExtra)
          // @ts-expect-error NR/Pos has no field vx
          pos.update(entity, (p) => ({ ...p, vx: 7 }))

          // insert rejects extra/optional fields
          commands.insert(entity, [Pos, exact])
          // @ts-expect-error NR/Pos has no field vx
          commands.insert(entity, [Pos, withOptional])
          // @ts-expect-error NR/Pos has no field z
          commands.insert(entity, [Pos, withExtra])
          // @ts-expect-error is not assignable
          commands.insert(entity, [Pos, missingRequired])
        }

        // spawn rejects extra/optional fields
        commands.spawn(Game.Command.spawn([Pos, exact]))
        // @ts-expect-error NR/Pos has no field vx
        commands.spawn(Game.Command.spawn([Pos, withOptional]))
        // @ts-expect-error NR/Pos has no field z
        commands.spawn(Game.Command.spawn([Pos, withExtra]))
        // @ts-expect-error is not assignable
        commands.spawn(Game.Command.spawn([Pos, missingRequired]))
      }
    )
  })
})
