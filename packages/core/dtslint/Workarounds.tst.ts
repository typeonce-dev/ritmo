import { Clock, Descriptor, Result, Snapshot } from "@typeonce/ritmo"
import { describe, expect, it } from "tstyche"
import { z } from "zod"

describe("cast-free helpers", () => {
  it("types Clock.hzRaw as Result<Step, InvalidHz>", () => {
    expect(Clock.hzRaw(120)).type.toBe<Result.Result<Clock.Step, Clock.InvalidHz>>()
    // @ts-expect-error Argument of type 'string' is not assignable to parameter of type 'number'
    Clock.hzRaw("60")
  })

  it("types Snapshot.resource and Snapshot.components from constructed descriptors only", () => {
    const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("WorkaroundTypes/Pos")
    const Gold = Descriptor.ConstructedResource(z.number())("WorkaroundTypes/Gold")
    const PlainRes = Descriptor.TransientResource<number>()("WorkaroundTypes/PlainRes")
    const PlainComp = Descriptor.TransientComponent<{ x: number }>()("WorkaroundTypes/PlainComp")
    const snap = {} as Snapshot.WorldSnapshot

    expect(Snapshot.resource(snap, Gold)).type.toBe<Result.Result<number | undefined, Descriptor.SchemaIssues>>()
    expect(Snapshot.components(snap, Pos)).type.toBe<
      Result.Result<ReadonlyArray<Snapshot.SnapshotComponentEntry<{ x: number; y: number }>>, Snapshot.SnapshotComponentError>
    >()

    // @ts-expect-error is not assignable to parameter of type 'ConstructedDescriptor<"resource"
    Snapshot.resource(snap, PlainRes)
    // @ts-expect-error is not assignable to parameter of type 'ConstructedDescriptor<"component"
    Snapshot.components(snap, PlainComp)
  })
})
