import { Descriptor, Result, Schema } from "@typeonce/ritmo"

const Dot = Descriptor.Tag("Example/Dot")
const Game = Schema.bind(Schema.fragment({ components: { Dot } }), Schema.defineRoot("Example"))
const Spawn = Game.System("Example/Spawn", {
  commands: Game.System.commands(Game.System.spawns(Dot))
}, ({ commands }) => { commands.spawn(Game.Command.spawn([Dot, {}])) })
const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
const result: Result.Result<void, never> = runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
void result
