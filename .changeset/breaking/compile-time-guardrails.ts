import { Clock, Descriptor, Random, Runtime, Schema } from "@typeonce/ritmo"
import { BrowserHostClock, InputCapture, Keyboard } from "@typeonce/ritmo-browser"
import { Replay } from "@typeonce/ritmo-devtools"
import { NodeRegistry, RenderSync } from "@typeonce/ritmo-render"
import { z } from "zod"

const step = Clock.hz(60)
const Time = Clock.resource("Game/Time", step)
const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")
const Renderable = Descriptor.ConstructedComponent(z.object({ kind: z.string() }))("Game/Renderable")
const { relation: Attached } = Descriptor.Hierarchy("Game/Attached", "Game/Attachments")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Position, Renderable }, resources: { Time }, relations: { Attached } }), Root)
const Mode = Game.StateMachine("Game/Mode", { Idle: {}, Active: {} })
const StepSys = Game.System("Game/StepSys", {}, () => {})
const FlatNodes = Descriptor.Service<NodeRegistry.NodeRegistry<object>>()("Game/FlatNodes")
const keys = { jump: [" "] } as const
const WholeKeyboard = Descriptor.Service<Keyboard.Actions<typeof keys>>()("Game/WholeKeyboard")
const KeyState = Descriptor.TransientResource<Keyboard.Snapshot<"jump">>()("Game/KeyState")
const InputGame = Schema.bind(Schema.fragment({ resources: { KeyState } }), Root)
declare const win: Window

// ---case RuntimeServices<any> rejected---
export const acceptAny = <S extends Runtime.RuntimeServices<any>>(services: S) => services

// ---case duplicate system in Schedule---
Game.Schedule(StepSys, StepSys)

// ---case applyStateTransitions inside onEnter---
Game.Schedule.onEnter(Mode, "Active", Game.Schedule.applyStateTransitions())

// ---case invalid checkpoints literal---
Game.Runtime.make({ services: Game.Runtime.services(), resources: { Time: Clock.start(step) }, checkpoints: -1 })

// ---case dynamic checkpoints number without Checkpoint.window---
const dynCheckpoints: number = 8
Game.Runtime.make({ services: Game.Runtime.services(), resources: { Time: Clock.start(step) }, checkpoints: dynCheckpoints })

// ---case inverted Random.range literal---
Random.draw({ get: () => Random.seed(1), set: () => {} }).range(10, 5)

// ---case dynamic Descriptor meta unit---
const dynUnit: string = "px"
Descriptor.Component<number>()("Game/Speed", { meta: { unit: dynUnit } })

// ---case Game.Inspector returning live query entity---
Game.Inspector("live", { queries: { q: Game.Query({ selection: { p: Game.Query.read(Position) } }) } }, ({ queries }) => queries.q.each()[0])

// ---case flat NodeRegistry passed to hierarchical RenderSync---
RenderSync.system(Game, {
  name: "Game/Render",
  renderable: Renderable,
  transform: Position,
  registry: FlatNodes,
  hierarchy: Attached,
  create: () => ({}),
  apply: () => {}
})

// ---case whole device passed to InputCapture.system---
InputCapture.system(InputGame, { name: "Game/Capture", source: WholeKeyboard, resource: KeyState })

// ---case BrowserHostClock passed to Replay.recorder---
const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Time: Clock.start(step) } })
if (made.ok) {
  Replay.recorder(made.value, {
    schedule: Game.Schedule(StepSys),
    name: "step",
    keep: 10,
    step,
    sink: Replay.memorySink(),
    hostClock: BrowserHostClock.make(win)
  })
}
