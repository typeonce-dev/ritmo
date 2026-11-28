# State, saves, and upgrades

**Goal:** every new value has one home and a tested fate on restore, and saves from before the change still load.

**Principles:** each piece of state has an owner and a lifetime; make impossible states unrepresentable.

1. Give every new mutable value one home:
   - saved world state: a constructed component or resource, saved by snapshots and rolled back when a system fails.
   - unsaved runtime state: a transient component or resource, or a system's `local`. After restore a transient component is absent, a transient resource holds the value the runtime was made with, and a `local` starts over from its factory. A rewind puts transient values back but not `local`, so a rewound schedule keeps no `local`.
   - host state: a service or host code.
   A value with a mode, or fields used by only one kind, is states, not a flat record.
2. Give every saved value a schema from the game's one schema library: [`../references/schemas.md`](../references/schemas.md) (with [`zod.md`](../references/zod.md) or [`effect.md`](../references/effect.md) for those libraries).
3. Pin the saved schema fingerprint in `Snapshot.migrations("<hash>", ...)` (shown in `ritmo-devtools lint`); `ritmo-devtools lint` fails with `save-schema-changed` when any saved shape changes without adding the next migration step and updating the fingerprint.
4. To upgrade Ritmo, read each package's `CHANGELOG.md` from the installed version up, apply each breaking entry's fix, then fix the remaining compile errors as their messages say.
   Compile errors find most breaks. These still compile, so check each one the upgrade crosses:
   - 0.11: keyboard and pointer snapshots group their fields (`{ actions, vectors, used, ... }`). Code that walks a snapshot, like `Object.values(snapshot)`, now walks the groups: read `snapshot.actions`, or `snapshot.used` for "the player touched this device".
   - 0.13: `runtime.snapshot()` returns a `Result` (and `runtime.checksum()`, new in 0.14, does too). A call site typed `unknown` or `any` (a save function, a log) passes the `Result` itself: check `.ok` and pass `.value` (`ritmo/handle-runtime-result` reports these).
   - 0.13: `dump().machines[name].current` is the machine's value, not its state name: compare `.current._tag`.
   - 0.13: saves of snapshot format 2 are rejected before migrations run; the `Snapshot.version` JSDoc says how to rewrite one.
   - 0.15: the devtools monitor and its "Save replay" button are gone: bind `recorder.save(reason)` to a key in the host.
   - 0.23: `restore` leaves nothing of the world it replaced. A transient resource, and a resource or machine the save lacks, takes the value the runtime was made with instead of keeping its own: set again after `restore` what the game kept in one. No despawn or removal of the replaced world is reported: a system that mirrors entities (a node, a cache per entity) rebuilds from queries when its read reports `lagged()`.
   - 0.23: `runtime.snapshot()` and `runtime.checksum()` fail with `QueuedCommands` while a command waits for a marker: end the schedule the save follows with `Game.Schedule.applyDeferred()`.
   - 0.23: `RenderSync` makes a node again whenever a system writes its renderable with a new value: count `create` calls, and key a sync whose renderable systems write on a component that never changes, reading the written one through a required `select` slot.
   - 0.23: a transient resource filled late in a step and read early in the next reads its starting value in the first step after `restore`: fill it at the start of the schedule (`ritmo-devtools lint` notes it as `read-before-write`).
   - 0.23: `Clock.duration` rounds a half step up: such a duration is one step longer, and replays recorded with it diverge.
   - 0.23: `FlowField` gives a way out of blocked cells, and `Collide2.moveCircle` / `pushOut` no longer pass through walls closing in: AI and balance numbers move. Find the change that moved a baseline before recording it again.
   - 0.23: a key pressed with Ctrl or Cmd presses no action unless the bindings hold `"Control"` or `"Meta"`; a gamepad without the standard mapping reads its buttons only (`standard: false`).
   - 0.23: a debug runtime throws for an entity kept from an earlier run that no longer matches the system's queries.
   - Any version: a new lint rule is off until `.oxlintrc.json` lists it. Compare the config with the `@typeonce/oxlint-plugin-ritmo` README after every upgrade.

**Check:** a test takes a snapshot, round-trips it through `JSON.stringify` and `JSON.parse`, restores it, and asserts each new value; a snapshot taken before the change restores after it; the game's check passes.
