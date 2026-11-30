import { Descriptor, Schema } from "@typeonce/ritmo"
import * as Query from "@typeonce/ritmo/Query"
import * as Schedule from "@typeonce/ritmo/Schedule"
import * as System from "@typeonce/ritmo/System"
import { describe, it } from "tstyche"

// The unbound functions under test are internal: the public modules export their types only.
declare const ScheduleValues: typeof import("../src/internal/modules/Schedule.ts")
declare const SystemValues: typeof import("../src/internal/modules/System.ts")
declare const QueryValues: typeof import("../src/internal/modules/Query.ts")

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Position")
const Time = Descriptor.TransientResource<number>()("Time")

const Root = Schema.defineRoot("Schedule")
const Game = Schema.bind(Schema.fragment({
  components: {
    Position
  },
  resources: {
    Time
  }
}), Root)
const schema = Game.schema

const MovementSystem = SystemValues.System(
  "MovementSystem",
  {
    schema,
    queries: {
      position: QueryValues.Query({
        selection: {
          position: QueryValues.write(Position)
        }
      })
    }
  },
  () => {}
)

const ExplicitNameSystem = SystemValues.System(
  "ExplicitNameSystem",
  {
    schema,
    resources: {
      time: SystemValues.readResource(Time)
    }
  },
  ({ resources }) => { resources.time.get() }
)

const PlainSystem = SystemValues.System(
  "PlainSystem",
  {
    schema
  },
  () => {}
)

const SuffixSystem = SystemValues.System(
  "SuffixSystem",
  {
    schema
  },
  () => {}
)

describe("Schedule", () => {
  it("builds executable schedules from explicit authored plans", () => {
    const schedule = ScheduleValues.Schedule(
      MovementSystem,
      ScheduleValues.applyDeferred(),
      ExplicitNameSystem
    )

    schedule.steps
    schedule.systems
    schedule.requirements

    // @ts-expect-error Property 'label' does not exist on type 'AnonymousScheduleBuildFor<SchemaDefinition<{ readonly Position
    schedule.label

    // @ts-expect-error ScheduleEntry
    ScheduleValues.Schedule([
      MovementSystem,
      ScheduleValues.applyDeferred(),
      ExplicitNameSystem
    ])
  })

  it("creates reusable explicit fragments", () => {
    const hostMirror = ScheduleValues.Schedule(
        SuffixSystem
      )

    const schedule = ScheduleValues.Schedule(
      PlainSystem,
      ScheduleValues.applyDeferred(),
      hostMirror
    )

    schedule.steps
    schedule.systems
  })

  it("creates reusable explicit phases", () => {
    const hostMirrorPhase = ScheduleValues.Schedule(
        SuffixSystem
      )

    const schedule = ScheduleValues.Schedule(
      PlainSystem,
      hostMirrorPhase
    )

    schedule.steps
    schedule.systems
  })

  it("composes systems, markers, and fragments into one schedule", () => {
    const hostMirror = ScheduleValues.Schedule(
        SuffixSystem
      )

    const plan = ScheduleValues.Schedule(
        PlainSystem,
        ScheduleValues.applyDeferred(),
        hostMirror
      )

    plan.steps
    plan.systems

    const schedule = ScheduleValues.Schedule(
      PlainSystem,
      ScheduleValues.applyDeferred(),
      hostMirror
    )

    schedule.steps
    schedule.systems
  })
})
