# @typeonce/oxlint-plugin-ritmo

## 0.30.0

### Minor Changes

- b39d680: Updated `ritmo/handle-runtime-result` and `ritmo/no-runtime-call-in-system` to check `Snapshot.save`, `Snapshot.restore`, `Snapshot.checksum`, and `Checkpoint.make(...).take` / `rewind` in place of the removed runtime methods.
- 5e42d50: **Breaking: two new rules to list in `.oxlintrc.json`.** They are rules for every file, about the batches of `queries.x.each()`, and four existing rules now recognise a batch and its columns the same way. Until both are listed, `ritmo-devtools lint` reports `missing-oxlint-rule` for each and the game's lint gate fails. Add these two lines to the top-level `rules` of `.oxlintrc.json`:
  
  <!-- breaking-check: skip the break is two missing lines of a game's .oxlintrc.json, which no TypeScript fixture can show -->
  
  ```diff
     "rules": {
       "ritmo/no-kept-query-values": "error",
  +    "ritmo/no-batch-count-as-entity-count": "error",
  +    "ritmo/no-row-index-past-count": "error",
  ```
  
  **New rule `ritmo/no-batch-count-as-entity-count`.** `queries.x.each()` returns one batch per set of components (archetype), split every 4096 entities, so `queries.x.each().length` is 1 for three entities with the same components and 2 for five thousand. The rule reports that length read as a number of entities and says to use `queries.x.count()`, or to add up `count` over the batches. It reports what it can tell is a number of entities: the length stored (`resources.enemyCount.set(queries.enemies.each().length)`, `local.alive = ...`), added up (`total += ...`), returned, or compared with a limit, in code that names no batch. It stays silent where the code shows that the number of batches is what it needs:
  
  - a test for none or some (`=== 0`, `> 0`, `if (batches.length)`), and an index into the batches or its bound, also through arithmetic, a call, or a variable (`Math.min(k, batches.length - 1)`, `(k + 1) % batches.length`);
  - a statement that names a batch or a chunk in any identifier, property, or string (`const batchCount = ...`, `resources.batchCount.set(...)`, `stats.chunks = ...`, `"batches: " + n`), that also calls `count()` on the same query, or that holds an index of the batches;
  - a function, system, or inspector named for batches (`Game.Inspector("Debug/BatchStats", ...)`), and an argument to a parameter so named of a function of the same file;
  - in a function that loops over, takes apart, or picks from the same query's batches: a comparison with a number literal or a length (`if (queries.x.each().length === 1) { const [only] = queries.x.each() }`), a `switch` on it, and the size of an array (`new Uint32Array(queries.x.each().length + 1)`);
  - the claim of a test, with `expect(...)` or `node:assert`;
  - a variable that holds the number when every read of it is one of these.
  
  The README lists each of these with what is still reported.
  
  **New rule `ritmo/no-row-index-past-count`.** A column is as long as its chunk, so a row past `count` reads a removed entity's old value and nothing throws. The rule reports a `for` loop that reaches `count` itself (`i <= count`, or counting down from `count`) when its body reads or writes that batch's column at the index on every pass, and a column of one batch read at the index of a loop over another batch's `count` inside a loop over its own. The fix is `i < count`, `i = count - 1`, and each batch's columns indexed by the loop over that batch. It is silent when it cannot tell: a loop whose body compares the index with anything (`if (i === count) break`, `if (i < count && ...)`), and a row of another batch in a function that compares the two batches, a member of each, or their places among the batches (`if (a === b)`, `if (ka !== kb) continue`, `Object.is(a, b)`), which is how a loop over pairs handles the batch paired with itself.
  
  **All rules about batches** find a batch however the code reaches it: the binding of `for...of`, `batches[k]`, `each()[0]`, `.at(k)`, a callback's parameter (`each().forEach((batch) => ...)`), and the same through a `const` that holds `queries.x.each()`. `each()` counts only on a query of the system's context (`queries.x`, or `x` destructured from `queries`): an `each()` of the game's own objects, or of a `queries` the file declares or imports, is no longer read as a query's.
  
  **`ritmo/no-mutate-after-write`**
  
  - A column write is now an assignment to a row of a batch's column in every shape above (before, only a batch bound by a `for...of` over the `each()` call itself), and an assignment to a row of any other array is no longer one.
  - No longer reports a mutation that cannot come after the write: the two in opposite branches of one `if`, `?:`, or `switch`, or the mutation after a block that writes and then leaves with `continue`, `return`, or `throw`. This holds only for a variable declared inside every loop between the two, so an object shared across rows or runs is still reported.
  
  **`ritmo/no-state-spread`**
  
  - Now reports a spread of an entity state's row read by index (`{ ...contact[i]!, _tag: "air" }`) when the same function moves that slot, as it does for `contact.get(i)`.
  - A `transition` call marks a slot as an entity state's only when it writes `{ from, to }` out, so an object with its own `transition` method (`anim.transition("fade", 200)`) is no longer taken for one.
  - No longer reports a `_tag` that is the tag the code has shown the value to have, nor `{ ...contact[i]!, _tag: contact[i]._tag }`: both change fields of the same state. The code shows it with a test around the spread (`if (air._tag === "air") next = { ...air, _tag: "air", vy: 0 }`, the same in `?:`, `&&`, and `while`), with an earlier statement that leaves when the tag is another (`if (air._tag !== "air") return`, also `continue`, `break`, `throw`), or with `case "air":` of `switch (air._tag)` when the case before it ends by leaving, in braces or not. A case that the one before falls through into is still reported. The tag may be read through a `const`, and a guard named for the state (`isAir(body)`) counts as the test.
  - No longer reports a value the code has only ruled other states out of, when the tag written is not one of them (`if (body._tag === "ground") return body`, then `{ ...body, _tag: "air" }`): whether one state is left is in the type, which the rule does not read.
  
  **`ritmo/no-infinity-in-simulation-data`** now also reports a row of a batch's column assigned a value that is always non-finite: `Infinity`, `NaN`, a `const` declared as one, or a `?:` whose two branches both are (`range[i] = Infinity`, `position.x[i] = NaN`, `target[i] = { id: -1, distance: Infinity }`). That is how a system writes a component. Nothing else in a column write is reported: not a `let` seeded with `Infinity` that a search then lowers (`let best = Infinity`, then `range[i] = best`), not an argument of a call (`range[i] = Math.min(range[i], Infinity)`, `clamp(v, 0, Infinity)`), and not a `?:` with one finite branch. A write to any other array (a search's own `dist[i] = Infinity`) is not reported either. The report says what holds for every component (adding to the value or multiplying it gives Infinity or NaN again, the devtools session reports `non-finite-value`, and a saved component holding it does not load back). Fix it with a finite sentinel (`range[i] = -1`), or with `null` in an object-valued component whose field is `number | null` (`target[i] = { id, distance: null }`); a numeric column takes no `null`.
  
  **`ritmo/no-kept-query-values`** reports the same code, with messages that say what happens. A kept batch gives a later run an error (`used after the run that handed it out`) or the chunk as it is by then. A kept column never throws: it is the chunk's own array, so a later run reads and writes whatever those rows hold by then.

### Patch Changes

- 8a7704e: Update `no-duplicate-name`, `prefix-descriptor-and-system-names`, and `no-runtime-call-in-system` for `Machine.make`, `EntityScope.make`, `Events.send`/`Events.reader`, and `Inspector.run`.
- 723d24a: Update `ritmo/no-rows-in-system` to report `Query.rows(queries.x)` inside `Game.System` callbacks, and update `ritmo/no-kept-query-values` messages to name `Query.rows(queries.x)`.
- 409f36f: Update `no-kept-query-values`, `no-mutate-after-write`, `no-rows-in-system`, and `no-state-spread` lint rules to match the columnar batch query API (`queries.x.each()` batches/columns, indexed column writes, `queries.x.write(match, slot, value)`, and `state.transition(i, ...)`).
- 4397842: Recognize `queries.x.eachById((batch, i) => ...)` in the batch rules (`no-kept-query-values`, `no-mutate-after-write`, `no-infinity-in-simulation-data`, and `no-row-index-past-count`), and point `no-rows-in-system` to `eachById(...)` when ascending entity id order matters.

## 0.29.0

No changes in this release.

## 0.28.0

### Minor Changes

- 622a2be: Add static schedule/render devtools lints and two oxlint rules to close the remaining guardrail gaps:
  
  - **`@typeonce/ritmo` & `@typeonce/ritmo-devtools` & `@typeonce/ritmo-render`:**
    - `debug.describe()` / `ritmo-devtools lint` now warns on `queued-commands-unapplied` (schedule queues commands without trailing `applyDeferred()` / `applyStateTransitions()`), `rendersync-written-renderable` (a simulation system writes a component used as `RenderSync`'s renderable), and `render-writes-saved-world` (a `describe`-only render schedule writes saved components/resources/machines), and promotes `read-before-write` on transient resources to a warning.
  - **`@typeonce/oxlint-plugin-ritmo`:**
    - `ritmo/no-duplicate-name`: reports duplicate literal `Game.StateMachine` / `Game.EntityScope` names in the same scope.
    - `ritmo/no-mutate-after-write`: reports mutating a local object/array after passing it to `set`, `setRaw`, `emit`, or spawn/insert commands.
- f40e179: Enforce oxlint rule completeness in `ritmo-devtools lint`, extend `ritmo/handle-runtime-result` to netcode sessions, and add five guardrail rules to `@typeonce/oxlint-plugin-ritmo`:
  
  - **`ritmo-devtools lint`** now checks `.oxlintrc.json` against every rule exported by the installed `@typeonce/oxlint-plugin-ritmo` package and exits with 1 (`missing-oxlint-rule`) if any rule is omitted. Each finding says where the rule goes: the top-level `rules`, or the `overrides` entry that lists the game's simulation files. **Fix:** add each named rule there as `"error"`.
  - **`@typeonce/oxlint-plugin-ritmo`** exports `ruleScopes`: for every rule, `"simulation"` or `"everywhere"`, the place it belongs in `.oxlintrc.json`.
  - **`ritmo/use-keyboard-for-game-keys`** says that a key listener moved onto an element gets keys only while that element has focus (`tabIndex` and `focus()`).
  - **`ritmo/handle-runtime-result`** now also checks every `Result`-returning method on a netcode `Session` or `SyncTest` (`advance`, `drop`, `render`, `snapshot`, `checksum`).
  - New simulation rules: `ritmo/no-module-state-in-simulation` (forbids mutating module-level/closed-over state inside systems), `ritmo/no-rows-in-system` (forbids per-tick `queries.x.rows()` inside `Game.System`), `ritmo/check-stream-lagged` (requires `.lagged()` alongside `removed`/`despawned` `.all()`).
  - New everywhere rules: `ritmo/no-runtime-call-in-system` (forbids calling runtime methods inside systems or their callbacks), `ritmo/no-object-values-on-input-snapshot` (forbids walking input snapshots with `Object.values/keys/entries`).

### Patch Changes

- 568ff57: - **Breaking (`@typeonce/ritmo`):** `queries.x.getHandle(handle)` is removed: `queries.x.get(...)` takes an entity id or a stored handle, in systems and inspectors alike, with the same check `getHandle` made (a handle with an intent component needs a query that proves it, or the call does not compile with `this query does not prove the handle's intent component: select it, or add it to with`). **Fix:** rename the call, and pass the handle itself rather than `Game.Entity.id(handle)`, which skips the intent check:
  
    ```diff
    - const owner = queries.players.getHandle(shot.owner)
    + const owner = queries.players.get(shot.owner)
    ```
  
    `Game.Entity.id(handle)` stays, to compare a handle with an entity id.
  - **`@typeonce/oxlint-plugin-ritmo`:** `ritmo/no-kept-query-values` tells a game to keep the entity id or store a handle, and resolve either with `queries.x.get(...)`.
- 0d75ad0: The README and JSDoc examples declare each component with `Descriptor.ConstructedComponent(schema)` (saved) or `Descriptor.TransientComponent<T>()` (not saved).

## 0.27.0

No changes in this release.

## 0.26.0

No changes in this release.

## 0.25.0

### Minor Changes

- 1fb5453: New simulation rule `ritmo/no-locale-in-simulation`: it reports simulation code that asks how a language orders, cases, or writes a value. The answer comes from the machine's language settings and from the language data its engine ships, so it differs between machines and a replay or an online session diverges: `names.sort((a, b) => a.localeCompare(b))` gives "Ärla, Zara" on an English machine and "Zara, Ärla" on a Swedish one, `"FIRE".toLocaleLowerCase()` is "fıre" on a Turkish one, and `coins.toLocaleString()` is "1,234.5" or "1.234,5".
  
  It reports every member of `Intl` (found like the other globals: through `globalThis`, an alias, or destructuring), and `localeCompare`, `toLocaleLowerCase`, `toLocaleUpperCase`, `toLocaleString`, `toLocaleDateString`, and `toLocaleTimeString` on any value, also when the call names its language. `toLowerCase()`, `toUpperCase()`, `sort()` with no comparator, and `<` between strings are the same everywhere and are not reported. Each report names the fix: order by a number the world holds or by the strings themselves, use `toLowerCase()` / `toUpperCase()`, and keep the value in the world for view code to write.
  
  The rule is off until the game lists it. Add it to the simulation override in `.oxlintrc.json`; view, UI, and host files are not in that override and keep using `Intl`:
  
  ```diff
         "rules": {
           "ritmo/no-float-timers": "error",
  -        "ritmo/no-brand-cast": "error"
  +        "ritmo/no-brand-cast": "error",
  +        "ritmo/no-locale-in-simulation": "error"
         }
  ```

## 0.24.0

### Minor Changes

- 838358f: New rule `ritmo/use-keyboard-for-game-keys`, for every file: reports a `keydown`, `keyup`, or `keypress` listener on `window`, `document`, `document.body`, or `document.documentElement` whose function calls `preventDefault()` on its event. Such a listener takes Enter, Space, and the arrows from a focused button, link, or open dialog, so the page's controls cannot be used by keyboard. Bind the keys with `Keyboard.actions(window, bindings)` and read their `pressed` edges (`Keyboard.presses(window)` for any key), or listen on the UI element the key is for. Turn it on in `.oxlintrc.json`:
  
  ```diff
     "rules": {
  +    "ritmo/use-keyboard-for-game-keys": "error"
     }
  ```

## 0.23.0

### Minor Changes

- 7ac13e9: `ritmo/no-float-timers` knows more names and shapes of a step's length, and reports `x - dt` only where it is written back, so it counts across ticks.
  
  Newly reported, with the rule's message saying to store a `Clock.deadline` and check `Clock.reached`:
  
  - other names: `x -= fixedDt`, `x -= dtSeconds`, `x -= STEP_SECONDS` (any case, with or without `_`), `x -= time.delta`, `x = x - step.seconds`, and a bare `x -= delta`;
  - other shapes: `x -= 1 / 60`, `x -= dt * 1`, `elapsedMs += dt * 1000`, `x -= Math.min(dt, 0.1)`, and a `const` that holds a step's length (`const tick = frame.dt; timer -= tick`).
  
  No longer reported: `x - dt` / `x + dt` whose value is not written back where `x` came from, such as a look-ahead (`const until = horizon + dt`) or a test (`if (accumulator - dt >= 0)`). Written back means a target of the same name (`x = x - dt`, `let cooldown = Math.max(0, state.cooldown - dt)`, `{ left: buff.left - dt }`, `resources.timer.set(timer - dt)`) or an `update` callback's result (`resources.timer.update((left) => left - dt)`); those are still reported.
- 99008ef: `ritmo/use-clock-for-time`, `ritmo/use-random-for-randomness`, `ritmo/use-ops-for-math`, and `ritmo/keep-simulation-headless` find a global however the file reaches it, so simulation code that passed before can now be reported. Newly reported, with the rule's existing message saying what to write instead:
  
  - through a global object: `globalThis.Math.random()`, `globalThis.crypto.getRandomValues(bytes)`, `globalThis.Date.now()`, `globalThis.performance.now()`, `globalThis.setTimeout(...)`, `self.Math.sin(x)` (fixed to `Ops.sin(x)` like `Math.sin(x)`), `globalThis.localStorage`, `self.innerWidth`;
  - through a `const` that holds the global: `const roll = Math; roll.random()`, `const wait = setTimeout; wait(f, 10)`, `const D = Date; new D()`;
  - destructured: `const { random } = Math`, `const { randomUUID } = crypto`, `const { now } = Date`, `const { now } = performance`, `const { localStorage } = globalThis`, `const { Math: M } = globalThis` (an alias of Math, like `const M = Math`);
  - by `use-clock-for-time`, globals it did not list: `setImmediate(...)`, `process.hrtime()` and `process.hrtime.bigint()`, `performance.timeOrigin`, `performance.mark(...)`, `Temporal.Now`, `Date()` called without `new`, and `getTimezoneOffset()`;
  - by `keep-simulation-headless`, sound: `new Audio(...)` and `new AudioContext()`. Publish what happened as an event and play the sound from a render or host system that reads it (`Game.System.readEvent(Hit)`) and requests the game's audio as a service (`Game.System.service(Audio)`); under a netcode session, from `session.events(Hit)`.
  
  Locals, parameters, and imports with these names, fields of other objects (`config.Date.now()`), and types are still not reported. Host code inside a simulation folder that reads one on purpose takes a disable comment with its reason: `// oxlint-disable-next-line ritmo/use-clock-for-time -- this test is the host`.
- 9baf436: `ritmo/no-infinity-in-simulation-data` reports Infinity and NaN in more of the data a world stores, and no longer reports local scratch.
  
  Newly reported, with the message saying to use `null` and a nullable number schema:
  
  - `1 / 0` and `Math.min()` / `Math.max()` of nothing: `{ since: 1 / 0 }`, `{ since: Math.min() }`;
  - an element of an array literal: `data.range.set(entity, [0, Infinity])`;
  - a call given one, whose result is stored: `{ dash: make(Infinity) }` (`Math.*` and `Number.*` calls are not reported);
  - a `const` declared as one: `const LIMIT = Infinity`, then `{ max: LIMIT }`;
  - a search seed stored unchecked: `{ distance: best }` after `let best = Infinity`. Store it checked: `{ distance: Number.isFinite(best) ? best : null }`. A comparison with `Infinity` or a `Number.isFinite(best)` anywhere in the file counts as the check.
  
  No longer reported: a literal search seed in a `let` (`let nearest = { distance: Infinity, id: -1 }`), a fallback in a function whose fields are only compared (`const hit = sweep ?? { time: Infinity }; if (hit.time < limit) ...`), and values a `for...of` tries (`for (const size of [0, Infinity])`).
- 56d6c13: `ritmo/no-kept-query-values` follows entities and `data` through more forms. Newly reported, with the message saying to keep `entity.id` and resolve it with `queries.x.get(id)`, or to keep plain values from `queries.x.rows()`:
  
  - entities copied or picked into a kept value: `local.list = Array.from(queries.x.each())`, `.map((e) => e)` and `.reduce((best, e) => ...)` results kept in `local` or a module variable, `const [first] = queries.x.each()` then `local.target = first`;
  - `Object.assign(local, { target: queries.x.each()[0] })`;
  - a context destructured or renamed: `({ queries: q })` then `q.x.data`, `({ queries: { x } })` then `x.data`, `({ local: kept })` then `kept.target = ...`, and `(ctx) => { ctx.local.target = ctx.queries.x.each()[0] }`;
  - a system function declared apart and passed to `Game.System(...)` or `Game.Inspector(...)` by name in the same file, keeping an entity in a module variable (`cache.set(1, entity)`).
  
  Ids stay unreported in each form (`Array.from(queries.x.each(), (e) => e.id)`, `first?.id`).
- 7e416f5: New rule `ritmo/no-kept-query-values`: reports an entity from `queries.x.each()` or a query's `data` kept past its run, in `local` state (directly, in a literal, pushed or set into a collection there, or captured by a closure stored there) or in a variable outside the `Game.System` / `Game.Inspector` callback. Kept data throws in the next run, and a kept entity is not checked against its query again. The report says to keep `entity.id` and resolve it with `queries.x.get(id)`, or to keep plain values from `queries.x.rows()`. Add it to `.oxlintrc.json` for every file:
  
  ```jsonc
  "ritmo/no-kept-query-values": "error"
  ```
- 107196f: `ritmo/handle-runtime-result` finds more dropped and misread results. Newly reported:
  
  - a result an arrow returns to a caller that drops it: `updates.forEach((u) => runtime.tick(u))`, `requestAnimationFrame(() => runtime.tick(update))`, also `addEventListener`, `requestIdleCallback`, `setTimeout`, `setInterval`, `setImmediate`, and `queueMicrotask`. Check it in a block body, or write `() => void runtime.tick(update)` to ignore it on purpose;
  - a result left out of a sequence's value: `runtime.tick(update), draw()`;
  - a result tested as a condition, which is always true since a `Result` is an object: `if (!runtime.tick(update))`, `if (runtime.restore(save))`, `runtime.rewind(checkpoint) ? a : b`, the left of `&&` / `||`. Test `.ok` instead: `if (!runtime.tick(update).ok)`;
  - a method destructured from a runtime: `const { tick } = runtime`, then `tick(update)`;
  - a runtime of any name made in the same file: `made.value.tick(update)` and `game.tick(update)` after `const made = Game.Runtime.make(...)` and `const game = made.value`.
- c3bba11: `ritmo/no-state-spread` reports a `_tag` set over a spread only when the file shows the spread value is a state, and reads more ways of writing the same re-tag.
  
  A spread value is a state when it is read from a state machine (`machines.x.get()`, `nextMachines.x.getPending()`) or from an entity state's slot the same function moves (`data.contact.get(entity)` next to `data.contact.transition(...)` or `data.contact.update(entity, { state, data })`), directly or through the variable holding it, or when the same function reads its `_tag` (`if (body._tag === "ground")`, `switch (state._tag)`, `const { _tag } = previous`).
  
  Newly reported, with the message saying to move with `data.x.transition(entity, { from, to, data })` or `nextMachines.x.transition({ from, to, data })`, or to write the new state's fields out:
  
  - `Object.assign({}, ground, { _tag: "air" })`;
  - `{ ...ground, ...{ _tag: "air" } }`;
  - `const { _tag, ...rest } = ground`, then `{ _tag: "air", ...rest }`.
  
  No longer reported: a spread value nothing in the file shows to be a state, such as a plain value tagged for an event (`events.explosion.emit({ ...position, _tag: "Explosion" })`). The compiler already rejects an `update` callback that changes `_tag` and `set` on a state declared with `transitions`.

### Patch Changes

- 51efba5: `ritmo/no-state-spread` names `nextMachines.mode.transition({ from, to, data })` as the way to move a state machine, the compare-and-set move state machines now have.
- d2970e8: The `handle-runtime-result` docs say why `runtime.snapshot()` and `runtime.checksum()` return a `Result`: a schema's `encode` may reject a value, and a save cannot hold commands still queued. No change for games.
- 8db5972: The README's `ritmo/no-brand-cast` example compiles: the random resource is `Descriptor.ConstructedResource(Random.codec)("Game/Rng")`, given `Random.seed(1)` in `Game.Runtime.make`, and the reported line is the raw cast `1 as Random.State`. `Random.resource` never existed.

## 0.22.0

No changes in this release.

## 0.21.0

### Minor Changes

- d1d864d: **Breaking: the packages require Node 22 or newer (Node 20 reached end of life on 2026-04-30).** `engines.node` is `>=22` for `@typeonce/ritmo`, `-browser`, `-render`, `-pixi`, `-math`, and `-netcode`; `>=22.12` for `@typeonce/oxlint-plugin-ritmo` (oxlint's own floor); `>=22.15` for `@typeonce/ritmo-devtools` (unchanged); and `>=22.19` for `@typeonce/ritmo-tools` (what `@effect/platform-node` needs). On Node 20, upgrade Node: `nvm install 22` (or 24), or `"node": ">=22"` in your CI's setup step.

### Patch Changes

- 87466e9: **Breaking: a query's `each()` returns entities, and values are read through `queries.x.data`. Matches, their `data` cells, and `entity.proof` are gone.** Iterating no longer keeps an object per entity and query, so loops over many entities run up to 3x faster, a game-shaped frame about 2x faster, and memory no longer grows with each query.
  
  ```diff
  -for (const { data } of queries.movers.each()) {
  -  const velocity = data.velocity.get()
  -  data.position.update((position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
  -}
  +const { data } = queries.movers
  +for (const entity of queries.movers.each()) {
  +  const velocity = data.velocity.get(entity)
  +  data.position.update(entity, (position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
  +}
  ```
  
  Every slot method takes the entity first. The fix for each old form:
  
  | Before | After |
  |---|---|
  | `match.data.x.get()` | `data.x.get(entity)` |
  | `data.x.set(value)`, `update(f)` | `data.x.set(entity, value)`, `update(entity, f)` |
  | `data.x.setRaw(raw)`, `updateRaw(f)` | `data.x.setRaw(entity, raw)`, `updateRaw(entity, f)` |
  | `data.state.transition({ from, to })` | `data.state.transition(entity, { from, to })` |
  | `data.state.update({ state, data })` | `data.state.update(entity, { state, data })` |
  | `data.sprite?.get()` | `data.sprite.get(entity)`, `undefined` when it lacks the component |
  | `data.note !== undefined` | `data.note.has(entity)` |
  | `commands.despawn(match.entity)` | `commands.despawn(entity)` |
  | `match.entity.id` | `entity.id` |
  | `found.value.data.x.get()` after `queries.q.get(id)` | `queries.q.data.x.get(found.value)` |
  | `QueryMatch<S, Q>` | `QueryEntity<S, Q>`, with `QueryData<Q>` for the slots |
  | `Query.Cells<Q>` | `QueryData<Q>` |
  | `WriteCellForDescriptor<D>` | `WriteSlotOf<D>` |
  | `match.entity.proof.position` | `data.position.get(entity)` |
  
  `single()`, `singleOptional()`, `get`, `getHandle`, `children`, and `descendants` return entities too. `ReadCell` and `WriteCell` remain for resources.
  
  `Entity.EntityRef` now takes `<S, Root, Proves, Lacks, Relates>`. `Entity.EntityMut`, `Entity.ref`, and `Entity.mut` are removed: only a query produces an entity.
  
  The type checks are the same or stricter: a read slot has no `set`, a slot rejects an id or an entity whose query does not prove its component, and entities carry their proofs to `commands`.
  
  **Kept values changed.** `queries.x.data` kept past its run throws, as a kept match did. A kept entity no longer throws by itself: it keeps naming its entity, reading its current value, and throws once the entity no longer holds the component. It never reads another entity, since ids are never reused, but it does not re-check the query, so an entity that left through `without` stays readable. To follow an entity across runs and re-check the query, keep `entity.id` and resolve it with `queries.x.get(id)`, as before.
  
  `RenderSync` callbacks are unchanged: `context.data.x.get()` still works. Lint messages name the new forms.

## 0.20.0

## 0.19.1

## 0.19.0

## 0.18.0

## 0.17.0

### Minor Changes

- 39aeaf4: **Breaking: an optional query slot is the read cell, or `undefined` when the entity does not hold the component.** `Game.Query.optional(X)`, `Game.Query.optionalRelation(R)`, and `Game.Query.optionalRelated(R)` (and `select` slots of `RenderSync.system`) gave a slot that was always an object, so `if (data.hero !== undefined)` compiled and was always true, and there were two ways to read it (`present` then `get()`, or `value()`). The slot is now `ReadCell<T> | undefined`: reading it without a check does not compile (`'data.sprite' is possibly 'undefined'`). `present`, `value()`, and the `OptionalReadCell`, `PresentOptionalReadCell`, and `AbsentOptionalReadCell` types are removed. A component whose own value can be `undefined` stays unambiguous: an `undefined` slot means absent, and `get()` returning `undefined` means present.

  ```diff
  - burning: data.burning.present
  + burning: data.burning !== undefined
  - const parent = !data.parent.present ? undefined : data.parent.get()
  + const parent = data.parent?.get()
  - const stride = data.stride.value()
  + const stride = data.stride?.get()
  - if (data.sprite.present) draw(data.sprite.get())
  + if (data.sprite !== undefined) draw(data.sprite.get())
  - QueryTypes.OptionalReadCell<T>
  + QueryTypes.ReadCell<T> | undefined
  ```

  To match only entities that hold a component ("is this the player?"), list it in the query's `with: [Player]` filter instead of an optional slot.

  `@typeonce/oxlint-plugin-ritmo` removes `ritmo/use-cell-value`: with one way to read an optional slot there is nothing to steer between. Delete `"ritmo/use-cell-value"` from `.oxlintrc.json`: oxlint stops with `Rule 'use-cell-value' not found in plugin 'ritmo'` while the config names it.

### Patch Changes

- 9346953: The `@typeonce/oxlint-plugin-ritmo` README lists built-in oxlint rules that pair well with Ritmo, each with the Ritmo mistake it catches: a `Result` checked with `if` instead of `.ok`, a switch over a closed set that misses a new member, an asset load or upload that is never awaited, `[object Object]` in HUD text, and oxlint's default `correctness` rules. The type-aware ones need `oxlint-tsgolint` and `oxlint --type-aware`.

  The packages' sources pass these rules: unnecessary type assertions and default type arguments are gone, unused imports are removed, and switches over closed sets name every member. The published types are the same types, written without their default arguments.

## 0.16.1

### Patch Changes

- 8918c31: `ritmo/handle-runtime-result` no longer reports a `tick`, `tryTick`, `restore`, or `rewind` result passed to a function: that function is a helper that checks it (`expectOk(runtime.tick(update))`, `orCrash(runtime.tick(setup), "Setup")`). It still reports one passed to `JSON.stringify`, `String`, or `console.*`, and any unchecked `snapshot()` or `checksum()` result, which is data on its way to a save or a log. Spirit Call's 180 reports on 0.16.0 were all checking helpers.

## 0.16.0

### Minor Changes

- be9af72: **Breaking: `ritmo/handle-tick-result` is `ritmo/handle-runtime-result`, and it also catches a `Result` passed on unchecked.** Besides a dropped `tick`, `tryTick`, `restore`, or `rewind`, it reports `runtime.snapshot()` and `runtime.checksum()`, and any of them handed to a function, printed in a template string, put in an object or array, or used as an operand without a check: a save function that takes `unknown` otherwise stores the `{ ok, value }` wrapper instead of the world. A variable, a field, a `return`, `.ok`, and `void` keep the `Result` for the code to check; a helper that takes the `Result` gets it once it is named.

  Fix: rename the rule in `.oxlintrc.json`, then check each new report.

  ```diff
  -"ritmo/handle-tick-result": "error",
  +"ritmo/handle-runtime-result": "error",
  ```

  ```diff
  -persist(runtime.snapshot())
  +const saved = runtime.snapshot()
  +if (saved.ok) persist(saved.value)
  ```

### Patch Changes

- be9af72: `ritmo/no-float-timers` says what to do with a timer that must stop while the world clock runs (hit-stop, a menu over gameplay): measure it against a second clock that holds, `Clock.resource` advanced by `Clock.system(Game, { name, resource, hold })`, so its deadlines wait with it. Only time scaled by a fraction is a real float, kept with a disable comment that gives the reason. The README and the `Clock.system` JSDoc show the pattern.
- 9290521: Docs from upgrading two games across several versions:

  - The skill's state-and-upgrades playbook lists the breaks that still compile, per version, and `SETUP.md` says a new lint rule is off until `.oxlintrc.json` lists it.
  - The 0.13 `Decode` entry has a table from each `Decode` codec to Zod and Effect; handle schemas use `z.unknown().refine(Entity.isHandle(...))`, not `z.custom`.
  - The `Snapshot.version` JSDoc says how to rewrite a format 2 save; `WorldSnapshot.relations` says targets are sorted by id while each target's sources keep their order.
  - `ritmo-devtools lint`'s `uncovered-simulation-module` message names the usual cause: a host module imported at the top of the lint entry instead of inside `lintTarget`. The README shows a debug script reusing `lintTarget`.
  - The `Replay` docs and the 0.15 changelog say how to keep a playtester's save button without the monitor: `recorder.save(reason)` from a key handler.
  - `Touch.Layout` shows how to draw a layout with no `null` zones, and `Pointer.Actions` says to build test doubles with `Pointer.scripted`.
  - The `use-ops-for-math` example uses `Angle.wrap` for a signed turn, and the spatial-grid reference defines its `made` helper.

## 0.15.0

### Minor Changes

- 3a195b7: **Cooldowns and timers are deadlines: the step they end on, exact through saves and rollback.** A timer counted down by `dt` drifts by a rounded float every tick, and the float it saves means nothing once the fixed step changes. `Clock.Deadline<Hz>` is the absolute step a duration ends on, a plain number branded with the clock's rate:

  ```ts
  // ready: Clock.Deadline<60> | null, its schema narrowing with Clock.isDeadline(step)
  const Weapon = Descriptor.ConstructedComponent(
    z.object({ ready: z.unknown().refine(Clock.isDeadline(step)).nullable() })
  )("Game/Weapon");

  const time = resources.time.get();
  const { ready } = data.weapon.get();
  if (ready === null || Clock.reached(time, ready)) {
    fire();
    data.weapon.set({ ready: Clock.deadline(time, Clock.duration(step, 0.5)) });
  }
  ```

  - `Clock.deadline(time, duration)`, `Clock.reached(time, deadline)`, and `Clock.remaining(time, deadline)` (whole steps left, for a readout). A deadline of a 60 Hz clock does not compile against a 30 Hz `Time`, and a raw number is not a deadline.
  - `Clock.isDeadline(step)` is the guard for a game's schema, like `Entity.isHandle`: any whole number of steps, 0 or more.
  - New lint rule `ritmo/no-float-timers` for simulation files: reports `timer -= dt`, `cooldown - time.dt`, and the like, and names `Clock.deadline` / `Clock.reached`. `position.x += velocity.x * dt` is integration and is not reported. Turn it on in the simulation override of `.oxlintrc.json`: `"ritmo/no-float-timers": "error"`.

- c75daff: **`oxlint --fix` does the whole job for `ritmo/use-ops-for-math`.** The rule points at `Ops` from `@typeonce/ritmo` (it moved from `@typeonce/ritmo-math`), and its fix now adds `import { Ops } from "@typeonce/ritmo"` when the file has none, once per file, after the last import (a `const { Ops } = require("@typeonce/ritmo")` in CommonJS, for vendored code). `x **= y` is fixed to `x = Ops.pow(x, y)` when `x` is a variable. `ritmo/use-random-for-randomness` names `Random` from `@typeonce/ritmo` the same way.

  **Aliasing `Math` is reported.** `const { sin } = Math`, `const M = Math`, passing `Math` to a function, `globalThis.Math.sin`, and `Math[name]` with a computed key hid a non-exact call from the rule; each is now reported (without a fix). Exact members (`Math.PI`, `Math.abs`, `const { floor } = Math`) stay valid.

  **New rule `ritmo/no-brand-cast`.** A cast to a branded type (`raw as ItemId` where `ItemId` comes from `.brand()`, `Schema.brand`, `Brand.Branded`, or a Ritmo brand such as `Random.State` or `Clock.Deadline`) skips the check the brand stands for. The rule reports it in simulation code and names the fix: decode through the schema, or the Ritmo constructor (`Random.seed`, `Clock.deadline`, `Game.Entity.handle`). Turn it on in the simulation override:

  ```json
  {
    "files": ["src/simulation/**"],
    "rules": { "ritmo/no-brand-cast": "error" }
  }
  ```

## 0.14.0

### Minor Changes

- 70d054e: **Rewind a runtime in memory, for rollback netcode and client prediction.** `runtime.checkpoint(simulate)` marks the world between ticks, and `runtime.rewind(checkpoint)` puts it back exactly: ticking `simulate` again gives the same results, bit for bit, as a runtime that never rewound (entity ids, values and their change ticks, relations, scopes, resources, machines, queued commands, unread events, and the read positions of `simulate`'s systems). See the `Checkpoint` module, and the skill's new `playbooks/netcode.md`.

  ```ts
  const history = new Map<number, Checkpoint.Checkpoint<typeof Root>>();
  history.set(tick, runtime.checkpoint(simulate));
  runtime.tick(simulate);

  // Real input for an earlier tick differs from the guess: go back and run again.
  const rewound = runtime.rewind(history.get(wrongTick)!);
  if (!rewound.ok) resync(rewound.error); // Released: older than the window
  ```

  - Taking a checkpoint copies only resources, machines, and queues; the first change to a page of values, an entity, a relation, or a scope after it keeps what it replaced. The runtime keeps the last `checkpoints` (a new option of `Game.Runtime.make`, `Checkpoint.defaultWindow` = 16 by default); an older one, one newer than a checkpoint rewound to, and every one taken before a `restore` fail with `Released`. A checkpoint of another runtime fails with `OtherRuntime`.
  - A schedule that would not rewind does not compile, and the error (`__fixCheckpoint__`) names the fix: a service that is neither an input source (`snapshot()`) nor plain data, a system with `local` state (in its state transitions too), or a schedule widened to a schedule type.
  - Systems and inspectors outside the rewound schedule, like renderers, see a rewind as ordinary changes. An entity the rewind took away and the ticks after it brought back under the same id is seen as changed, never as despawned and spawned again, so `RenderSync` keeps its node.
  - **`runtime.checksum()`**: a fingerprint of what `snapshot()` saves, as 16 hex digits, that does not depend on how the world was built (component order, object key order). Peers compare it to catch a desync; gated like `snapshot`, and returns a `Result`.
  - `Schedule.Source<Data>` and `Schedule.IsPlain<T>`: the input-source shape and the plain-data check that replays and checkpoints share. `Schedule.SystemsIn` is exported.

  **Devtools:**

  - **Breaking: `Replay.Source` and `Replay.IsPlain` moved to core**, as `Schedule.Source` and `Schedule.IsPlain`.

    ```diff
    -const Controls = Descriptor.Service<Replay.Source<Input>>()("Game/Controls")
    +import type * as Schedule from "@typeonce/ritmo/Schedule"
    +const Controls = Descriptor.Service<Schedule.Source<Input>>()("Game/Controls")
    ```

  - **Breaking: replay checkpoint hashes are `runtime.checksum()`.** Replays recorded with an earlier version report every checkpoint as diverged; record them again. A runtime passed to `Replay.recorder` or `Replay.session` needs `checksum`, which every runtime with `snapshot` has.

  **Lint:** `handle-tick-result` also reports a dropped `runtime.rewind(...)` result: a released checkpoint changes nothing, and the ticks meant to run again would run on top of the present.

- dbfbd9d: **New package: `@typeonce/ritmo-netcode`, online multiplayer.** A session per peer exchanges inputs over a `NetworkLink` and ticks the simulation with every seat's input: `Netcode.rollback` runs at once on guesses and rolls back with the runtime's checkpoints when real input contradicts one; `Netcode.lockstep` waits for every seat. Seat 0 starts the match and every resync from one save that every peer restores at the same tick; `session.rate` slows the peer that runs ahead; peers compare checksums of confirmed ticks, and a mismatch stops the session with `Desynced` until `resync()`.

  ```ts
  const seats = Netcode.seats(PlayerInput, { count: 2, idle })                       // the simulation's input source
  const session = Netcode.rollback(runtime, { simulate, seats: seats.value, seat, links: [WebSocketNetworkLink.make(socket)], hostClock, step })
  FixedLoop.start({ ..., rate: session.value.rate, update: session.value.update({ input: readInput, onHalted: report }) })
  ```

  - Transports: `WebSocketNetworkLink.make(socket)` (a relay; the browser's, Node's, Deno's, or Bun's WebSocket), `WebRtcNetworkLink.make(channel)` (between peers), `MemoryNetworkLink.make(...)` (seeded latency, jitter, and loss, for headless tests), or any `{ send, receive, status }`.
  - What does not compile: a rollback simulation that cannot be rewound, one whose requirements the runtime does not provide, and a runtime that cannot save. What fails at construction, as a typed `Result`: a seat out of range, seats another session took or the runtime does not provide, and a `maxRollback` beyond the checkpoints the runtime keeps.
  - The skill's `playbooks/netcode.md` now drives the package instead of a hand-written loop.

  **Core:**

  - `FixedLoop.start` takes `rate`, read once per frame, within `FixedLoop.rateRange` (0.9 to 1.1): how fast host time runs into the accumulator, for a networked session's pacing. A value outside the range stops the loop with an `InvalidRate` failure, a new member of `FixedLoop.Failure`.
  - **`runtime.restore` sets the next entity id to the save's**, where it used to keep the higher of the save's and the runtime's own. The same save restored in two runtimes now allocates the same ids afterwards, whatever each held before; peers of a networked game need it. A handle kept from before a restore may now name an entity spawned after it: drop handles across a restore, as their ids could already name restored entities.

  **Lint:** `keep-simulation-headless` reports `WebSocket`, `RTCPeerConnection`, and `RTCDataChannel` with their own message: online play runs the simulation under a netcode session, and remote input goes through `Netcode.seats`, never `runtime.send(...)`.

  **Devtools:** `Desync.compare(mine, theirs)` lists every difference between two saves of a tick, entities by id and values by path: the report for a `Desynced` session made with `keepSnapshots: true`.

## 0.13.0

### Minor Changes

- 791b52a: **`ritmo/no-state-spread`** reports `_tag` set over a spread of the previous state, such as `{ ...ground, _tag: "air", vy: 2 }`: the old state's fields survive at runtime while the new state's type hides them. Move an entity state with `cell.transition({ from, to, data })`, queue a state machine's move with the new state's fields (`nextMachines.x.set({ _tag, ...fields })`), or write the new state's fields out. Spreads that change fields of the same state are not reported. Turn it on for every file:

  ```jsonc
  "ritmo/no-state-spread": "error"
  ```

### Patch Changes

- 835f6ba: `ritmo/no-infinity-in-simulation-data` no longer names `Decode`: its fix is a nullable number schema from the game's schema library.

## 0.12.0

## 0.11.0

### Patch Changes

- e46f284: **Documentation pass over every public module.** Every export has JSDoc saying what it is for and which neighbouring API to use instead; examples that no longer compiled (`Session.make` without `hostClock`, `Replay.session`, the `Pointer` rebind) are fixed; `Debug.Lint` lists every lint code the runtime emits. The `stale-target` lint's fix now names `queries.x.getHandle(handle)`.

## 0.10.0

### Minor Changes

- 388a696: **The Ritmo skill routes each change to a playbook, and simulation code names no renderer type.**

  - **Breaking: `ritmo/keep-simulation-headless` reports type-only renderer imports** (`import type { Container } from "pixi.js"`, `export type ... from "three"`) and subpath imports of `@typeonce/ritmo-render` and `@typeonce/ritmo-pixi`. A schema that names a renderer type ties the simulation to that renderer. Move the renderer service (a `Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()(...)`) and the systems that use it into render code; services are not registered in the schema, so nothing else changes:

    ```diff
    -// src/game/schema.ts
    -import type { Sprite } from "pixi.js"
    -export const Sprites = Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()("Game/Sprites")
    +// src/render/sprites.ts
    +import type { Sprite } from "pixi.js"
    +export const Sprites = Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()("Game/Sprites")
    ```

  - **The skill in `skills/ritmo` now has playbooks**: one per kind of change (a mechanic, content, UI and rendering, a bug fix, a refactor, state and upgrades), each a short list of steps that ends with the check that proves it. `SKILL.md` routes to them and keeps the principles. A game that already links the skill folder gets them on upgrade.

### Patch Changes

- 7002f4d: **Everything a game's agent needs now ships with the packages, and `ritmo-devtools lint` reports simulation modules the lint rules miss.**

  - **Breaking: `ritmo-devtools lint` fails on an uncovered simulation module.** Every module the entry loads that the `ritmo/keep-simulation-headless` override in `.oxlintrc.json` does not cover is reported as `uncovered-simulation-module`, and the command exits 1. Add the module (or its folder) to the simulation override's `"files"`, or stop importing values from it. Modules loaded only inside `lintTarget` are not checked. Requires Node 22.15 or newer (`engines.node` is now `>=22.15`).
  - **An agent skill ships with `@typeonce/ritmo`** in `skills/ritmo/SKILL.md`, for every change: where the docs are, and principles for where a game's code and state belong. Link it into the folder the game's agent reads skills from, for example `ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo .agents/skills/ritmo`. `SETUP.md` in `@typeonce/ritmo` is the one-time setup: the base packages and checks every game uses, the add-ons, and linking the skill.
  - **Every package ships its `CHANGELOG.md`.** The upgrade notes for 0.8.0 and 0.9.0 are in the `@typeonce/ritmo` changelog.
  - **JSDoc corrections.** Examples no longer provide randomness or time as services (use the `Random` resource and `Clock`), the `Command` module example declares its commands, inspector docs state that `added`/`changed` reads report records since the inspector's previous evaluation, and every example uses prefixed names (`"Game/Position"`). Guidance that lived only in the repository's guides (spawn order, `ReadonlyValue` helpers, re-entering a state, `thisTick` and plugin systems, service effects and rollback) is now in the JSDoc.
  - Package READMEs link other packages' READMEs by GitHub URL, so the links work on npm.

## 0.9.0

### Minor Changes

- 003b902: **New package: `@typeonce/oxlint-plugin-ritmo`, oxlint rules for Ritmo games.**

  Types reject wrong calls and devtools lints reject wrong runs; these rules catch the source patterns neither can see. Every report says what goes wrong and the Ritmo API to use instead.

  Simulation files (listed in an `overrides` entry, so host, render, and unrelated files keep using the platform):

  - `ritmo/use-clock-for-time`: `Date.now()`, `performance.now()`, `new Date()`, and timers; read the `Clock` resource.
  - `ritmo/use-random-for-randomness`: `Math.random()` and `crypto` randomness; draw with `Random.draw(resources.rng)`.
  - `ritmo/use-ops-for-math`: `Math.sin`, `Math.hypot`, `a ** b`, and the other functions engines approximate; use `Ops` (fixes itself once `Ops` is imported).
  - `ritmo/keep-simulation-headless`: page globals, host I/O, and renderer or UI imports; take input and data from the host, draw in a render schedule.
  - `ritmo/no-infinity-in-simulation-data`: `Infinity` and `NaN` in object literals, which cannot be saved and loaded; use `null`.

  Every file:

  - `ritmo/handle-tick-result`: a dropped `runtime.tick(...)`, `tryTick(...)`, or `restore(...)` result.
  - `ritmo/prefix-descriptor-and-system-names`: names without a `Game/` prefix.
  - `ritmo/use-cell-value`: `cell.present ? cell.get() : undefined`; use `cell.value()` (fixes itself).

  ```jsonc
  {
    "jsPlugins": ["@typeonce/oxlint-plugin-ritmo"],
    "rules": { "ritmo/handle-tick-result": "error" },
    "overrides": [
      {
        "files": ["src/sim/**"],
        "rules": { "ritmo/use-ops-for-math": "error" }
      }
    ]
  }
  ```
