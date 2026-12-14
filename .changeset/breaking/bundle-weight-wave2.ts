import { Descriptor, Machine, Schema } from "@typeonce/ritmo"

const Position = Descriptor.TransientComponent<{ x: number }>()("Break2/Position")
const Ping = Descriptor.Event<number>()("Break2/Ping")
const Root = Schema.defineRoot("Break2")
const Game = Schema.bind(Schema.fragment({ components: { Position }, events: { Ping } }), Root)
const Flow = Machine.make(Game, "Break2/Flow", { Menu: {}, Playing: {} })
const ReadPos = Game.Inspector("Break2/ReadPos", {}, () => 0)
const runtime = Game.Runtime.make({
  services: Game.Runtime.services(),
  machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Menu" }))
}).value

// ---case Game.StateMachine is replaced by Machine.make(Game, ...)---
Game.StateMachine("Break2/Old", { A: {} })

// ---case Game.EntityScope is replaced by EntityScope.make(Game, ...)---
Game.EntityScope("Break2/Level")

// ---case Game.Condition.inState is replaced by Condition.inState---
Game.Condition.inState(Flow, "Menu")

// ---case Game.System.commands is replaced by Command.allow---
Game.System.commands()

// ---case Game.System.spawns is replaced by Command.spawns---
Game.System.spawns(Position)

// ---case Game.System.readRemoved is replaced by System.readRemoved---
Game.System.readRemoved(Position)

// ---case Game.System.readDespawned is replaced by System.readDespawned---
Game.System.readDespawned()

// ---case Game.System.readTransitionEvent is replaced by Machine.readTransitionEvent---
Game.System.readTransitionEvent(Flow)

// ---case Game.Schedule.transitions is replaced by Machine.transitions---
Game.Schedule.transitions()

// ---case Game.Schedule.onEnter is replaced by Machine.onEnter(Game, ...)---
Game.Schedule.onEnter(Flow, "Playing", [])

// ---case runtime.inspect is replaced by Inspector.run(runtime, inspector)---
runtime.inspect(ReadPos)

// ---case runtime.send is replaced by Events.send(runtime, Event, value)---
runtime.send(Ping, 1)

// ---case runtime.events is replaced by Events.reader(runtime, Event)---
runtime.events(Ping)
