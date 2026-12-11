import { Descriptor, Schema } from "@typeonce/ritmo"

const Pos = Descriptor.TransientComponent<{ readonly x: number }>()("Game/Pos")
const Score = Descriptor.TransientResource<number>()("Game/Score")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos }, resources: { Score } }), Root)
const Flow = Game.StateMachine("Game/Flow", { Title: {}, Playing: {}, GameOver: {} }, {
  transitions: { Title: ["Playing"], Playing: ["GameOver"], GameOver: [] }
})
const Noop = Game.System("Game/Noop", {}, () => {})

// ---case onTransition accepts an undeclared edge when transitions is declared---
export const impossibleEdge = Game.Schedule.onTransition(Flow, ["Title", "GameOver"], [Noop])

// ---case onTransition accepts an edge out of a terminal state---
export const terminalEdge = Game.Schedule.onTransition(Flow, ["GameOver", "Title"], [Noop])

// ---case Inspector accepts system-only keys passed via variable---
const inspectorSpec = {
  resources: { score: Game.System.readResource(Score) },
  commands: Game.System.commands(Game.System.spawns(Pos))
}
export const badInspector = Game.Inspector("Game/BadInspector", inspectorSpec, ({ resources }) => resources.score.get())
