# State, saves, and upgrades

**Goal:** every new value has one home and a tested fate on restore, and saves from before the change still load.

**Principles:** each piece of state has an owner and a lifetime; make impossible states unrepresentable.

1. Give every new mutable value one home:
   - saved world state: a constructed component or resource, saved by snapshots and rolled back when a system fails.
   - unsaved runtime state: a transient component or resource, or a system's `local`. After restore a transient component is absent, a transient resource holds the value the runtime was made with, and a `local` starts over from its factory. A rewind puts transient values back but not `local`, so a rewound schedule keeps no `local`. A transient component is rebuilt by a system that inserts it (from an `added(...)` query of a saved component); `ritmo-devtools lint` reports one that only a spawn sets (`transient-component-never-inserted`). Nothing reports a transient resource that should have been saved: the round trip in the check below does.
   - host state: a service or host code.
   A value with a mode, or fields used by only one kind, is states, not a flat record.
2. Give every saved value a schema from the game's one schema library: [`../references/schemas.md`](../references/schemas.md) (with [`zod.md`](../references/zod.md) or [`effect.md`](../references/effect.md) for those libraries).
3. Pin the saved schema fingerprint in `Snapshot.migrations("<hash>", ...)` (shown in `ritmo-devtools lint`; a game with no migrations yet passes the fingerprint alone, `Snapshot.migrations("<hash>")`); `ritmo-devtools lint` fails with `save-schema-changed` when any saved shape changes without adding the next migration step and updating the fingerprint. Saves written before the fingerprint was pinned carry no `schema` stamp and load as before.
4. To upgrade Ritmo, read each package's `CHANGELOG.md` from the installed version up, apply each breaking entry's fix, then fix the remaining compile errors as their messages say.
   Compile errors and lints find most breaks. These behavioral/external-format changes still compile, so check each one the upgrade crosses:
   - 0.13: saves of snapshot format 2 are rejected before migrations run; the `Snapshot.version` JSDoc says how to rewrite one.
   - 0.15: the devtools monitor and its "Save replay" button are gone: bind `recorder.save(reason)` to a key in the host.
   - 0.23: `restore` resets transient resources and absent resources/machines to the values `Game.Runtime.make` was given: set again after `restore` what the game kept in one.
   - 0.23: `Clock.duration` rounds a half step up: such a duration is one step longer, and replays recorded with it diverge.
   - 0.23: `FlowField` gives a way out of blocked cells, and `Collide2.moveCircle` / `pushOut` no longer pass through walls closing in: AI and balance numbers move. Find the change that moved a baseline before recording it again.
   - 0.23: a key pressed with Ctrl or Cmd presses no action unless the bindings hold `"Control"` or `"Meta"`; a gamepad without the standard mapping reads its buttons only (`standard: false`).
   - 0.28: snapshots written by a runtime with `Snapshot.migrations` carry a `schema` fingerprint stamp, and `restore` rejects a latest-version save whose stamp differs (`SaveSchemaMismatch`); a test that fakes a save of the latest version from another shape by editing a new snapshot removes its `schema` field, as a save written before 0.28 has none.
   - 0.28: `session.drop(seat)` returns `Result<void, InvalidSeat>` instead of throwing: check `.ok` (also flagged by `ritmo/handle-runtime-result`).
   - 0.28: a test that hashes or compares a whole snapshot (`JSON.stringify(saved)`, a stored hash, `toEqual` against a snapshot written before) sees the `schema` stamp a runtime given `saves` now writes: leave it out (`const { schema, ...world } = saved.value`) or compare what the test is about.
   - 0.28: `ritmo-devtools lint` fails with `missing-oxlint-rule` until `.oxlintrc.json` lists every rule the installed `@typeonce/oxlint-plugin-ritmo` has; each finding says whether the rule goes in the top-level `rules` or the simulation override.
   - 0.30: an ArkType type used as an `EntityState` or `StateMachine` state's data is now validated and saved instead of dropped, so its save schema fingerprint changes and saves written before fail `restore` until a `Snapshot.migration` fills those states' data and pins the new fingerprint.
   - 0.30: `queries.x.each().length` now counts batches (one per set of components, split every 4096 entities) rather than entities: use `queries.x.count()` for the entity count (also flagged by `ritmo/no-batch-count-as-entity-count`).
   - 0.30: `queries.x.each()` yields one batch per archetype chunk (ordered by canonical component-name key, ascending entity id only inside each batch) instead of global ascending entity id order across the query: systems whose outcome depends on visit order across archetypes (shared budgets, `Random` draws, spawns, tie-breaking, floating-point sums) use `queries.x.eachById((batch, i, stop) => ...)` instead; `Query.rows(queries.x)` still returns entities in ascending entity id order.

**Check:** a test takes a snapshot, round-trips it through `JSON.stringify` and `JSON.parse`, restores it, and asserts each new value, transient ones included (rebuilt, or back to their starting value) by ticking once after the restore; a snapshot taken before the change restores after it; the game's check passes.
