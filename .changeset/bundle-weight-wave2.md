---
"@typeonce/ritmo": minor
---

**Breaking: Opt-in standalone modules for state machines, conditions, scopes, commands, lifecycle streams, host events, and inspector execution.**

`World` and `Runtime` are split into a minimal core plus self-attaching feature modules so games bundle only the features they import, keeping runtime speed and allocations unchanged:

1. **State machines and transition schedules move to `Machine`:** `Machine.make(Game, ...)`, `Machine.readTransitionEvent(M)`, `Machine.transitions(...)`, `Machine.onEnter(Game, ...)`, `Machine.onExit(Game, ...)`, and `Machine.onTransition(Game, ...)` replace `Game.StateMachine`, `Game.System.readTransitionEvent`, and `Game.Schedule.transitions`/`onEnter`/`onExit`/`onTransition`.

   ```diff
   + import { Machine } from "@typeonce/ritmo"
   - const Flow = Game.StateMachine("Game/Flow", { Menu: {}, Playing: {} })
   - const Enter = Game.Schedule.onEnter(Flow, "Playing", [Start])
   - const bundle = Game.Schedule.transitions(Enter)
   + const Flow = Machine.make(Game, "Game/Flow", { Menu: {}, Playing: {} })
   + const Enter = Machine.onEnter(Game, Flow, "Playing", [Start])
   + const bundle = Machine.transitions(Enter)
   ```

2. **Run conditions move to `Condition`:** `Condition.inState`, `Condition.stateChanged`, `Condition.not`, `Condition.and`, `Condition.or`, and `Condition.check(Game, ...)` replace `Game.Condition.*`.

   ```diff
   + import { Condition } from "@typeonce/ritmo"
   - const playing = Game.Condition.inState(Flow, "Playing")
   - const ready = Game.Condition.check("ready", { resources: { s: Game.System.readResource(Score) } }, ({ resources }) => resources.s.get() > 0)
   + const playing = Condition.inState(Flow, "Playing")
   + const ready = Condition.check(Game, "ready", { resources: { s: Game.System.readResource(Score) } }, ({ resources }) => resources.s.get() > 0)
   ```

3. **Entity scopes move to `EntityScope.make(Game, ...)`** (replaces `Game.EntityScope(...)`):

   ```diff
   + import { EntityScope } from "@typeonce/ritmo"
   - const Level = Game.EntityScope("Game/Level")
   + const Level = EntityScope.make(Game, "Game/Level")
   ```

4. **Command permissions move to `Command`:** `Command.allow(...)`, `Command.spawns(...)`, `Command.despawns(...)`, `Command.inserts(...)`, `Command.removes(...)`, `Command.despawnsScope(...)`, and `Command.relates(...)` replace `Game.System.commands(...)` and `Game.System.spawns`/`despawns`/`inserts`/`removes`/`despawnsScope`/`relates`.

   ```diff
   + import { Command } from "@typeonce/ritmo"
   - commands: Game.System.commands(Game.System.spawns(Position), Game.System.despawns(Enemy))
   + commands: Command.allow(Command.spawns(Position), Command.despawns(Enemy))
   ```

5. **Lifecycle reads move to `System`:** `System.readRemoved(Comp)` and `System.readDespawned()` replace `Game.System.readRemoved(Comp)` and `Game.System.readDespawned()`.

   ```diff
   + import { System } from "@typeonce/ritmo"
   - removed: { pos: Game.System.readRemoved(Position) },
   - despawned: { gone: Game.System.readDespawned() }
   + removed: { pos: System.readRemoved(Position) },
   + despawned: { gone: System.readDespawned() }
   ```

6. **Host event send/reader move to `Events`:** `Events.send(runtime, Event, value)` and `Events.reader(runtime, Event)` replace `runtime.send(Event, value)` and `runtime.events(Event)`.

   ```diff
   + import { Events } from "@typeonce/ritmo"
   - runtime.send(Ping, 1)
   - const reader = runtime.events(Ping)
   + Events.send(runtime, Ping, 1)
   + const reader = Events.reader(runtime, Ping)
   ```

7. **Inspector execution moves to `Inspector.run(runtime, inspector)`** (replaces `runtime.inspect(inspector)`):

   ```diff
   + import { Inspector } from "@typeonce/ritmo"
   - const total = runtime.inspect(ReadScore)
   + const total = Inspector.run(runtime, ReadScore)
   ```
