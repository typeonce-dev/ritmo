---
"@typeonce/ritmo": minor
"@typeonce/ritmo-netcode": patch
---

- **Breaking:** a value that `Game.*` also exposes is no longer exported by a core module, from the root or a subpath (`@typeonce/ritmo/Runtime`, `/System`, `/Schedule`, `/Query`, `/Relation`, `/Command`, `/Machine`, `/Condition`, `/Inspector`, `/EntityScope`, `/Entity`). Imported directly they compiled and some did less: `Runtime.make({ schema, services })` tracked no sub-states and registered no scope triggers, so a restore with scopes failed with `UnknownScope`; `Command.spawns(Player)` skipped what `Player` requires; an `EntityScope.make` scope never fired its triggers. Every type stays importable from the same path (`Runtime.Runtime`, `Query.QueryEntity`, `Entity.EntityId`, ...), and so do the values with no twin: `Entity.isHandle`, `EntityScope.keyOf` / `nameOf`, `Query`'s lookup error constructors, `Runtime.eventWindow` / `streamCapacity`, `Schedule.isSystemStep`, `Command.makeCommands`, and every value of `Checkpoint`, `Clock`, `Random`, `Result`, `Snapshot`, `FixedLoop`, `HostClock`, `Ops`, `Descriptor`, `Debug`, `Brand`, `Requirement`, and `Schema`. A public module that exports a `Game.*` twin again fails `packages/core/dtslint/NoGameTwins.tst.ts`. **Fix:** use the bound game's member:

  ```text
  before                                                  after
  Runtime.make({ schema: Game.schema, services })         Game.Runtime.make({ services })
  Runtime.service(Logger, logger) / Runtime.services(...) Game.Runtime.service(Logger, logger) / Game.Runtime.services(...)
  Schedule.make(schema, [A, B]) / Schedule.Schedule(A, B) Game.Schedule(A, B)
  Schedule.when(schema, conditions, entries)              Game.Schedule.when(conditions, ...entries)
  System.System(name, { schema, ...spec }, run)           Game.System(name, spec, run)
  System.readResource(R) (and every access helper)        Game.System.readResource(R)
  Command.spawns(Player) / Command.spawn(...)             Game.System.spawns(Player) / Game.Command.spawn(...)
  Query.Query({...}) / Query.read(Position)               Game.Query({...}) / Game.Query.read(Position)
  Relation.read(ChildOf)                                  Game.Query.readRelation(ChildOf)
  Machine.inState(Flow, "Playing")                        Game.Condition.inState(Flow, "Playing")
  Condition.check(schema, name, spec, predicate)          Game.Condition.check(name, spec, predicate)
  Inspector.make(name, { schema, ...spec }, read)         Game.Inspector(name, spec, read)
  EntityScope.make(name, triggers)                        Game.EntityScope(name, { despawnOnExit: [Flow, "Playing"] })
  Entity.handle(entity)                                   Game.Entity.handle(entity)
  ```
- **`@typeonce/ritmo-netcode`:** the session's event ledger builds its inspector through `Schema.bind` on the runtime's schema instead of the unbound `Inspector.make`.
