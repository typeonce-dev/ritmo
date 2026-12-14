# A rule or mechanic

**Goal:** new or changed behaviour lives in a system that reads and writes declared data, is triggered by intents, and is proven by a headless test.

**Principles:** extend what exists before adding; make impossible states unrepresentable; intents in, plain data out; a handle is not proof the entity is alive.

1. Find the systems, components, and resources the behaviour touches. Extend a system when the behaviour is a variant of what it does; add one only for behaviour no system covers.
2. Name the data before the logic: what the system reads and writes, and where each value lives ([`state-and-upgrades.md`](state-and-upgrades.md)). Declare exactly that access in the system spec. A system that would return early on a mode field is gated instead (`Game.Condition.inState` in `when`); data that exists only in one phase of the behaviour lives on that phase's state.
3. When the player triggers it, add or extend a typed intent and validate it in the system, never in UI code. Input is actions, never keys: the `@typeonce/ritmo-browser` README has the controls and input-source setup that replays and the fuzzer rely on.
4. What the system tells the player (news, a failure's reason, a toast) is a tagged value with its ids and numbers, never a sentence: the projection puts it into words ([`ui-and-render.md`](ui-and-render.md), step 1). A sentence in a component, resource, or event is saved and replayed as written, in one language, and UI code ends up reading its meaning back out of the words.
5. Before the simulation calls a library (physics, pathfinding, noise), read [`../references/third-party.md`](../references/third-party.md). Many bodies testing each other need a broad phase: [`../references/spatial-grid.md`](../references/spatial-grid.md).
6. Use `queries.x.each()` when a system's outcome does not depend on entity order across archetypes (batches are grouped by set of components, ascending by id only inside each batch). Whenever order across archetypes matters (spending a shared budget, drawing from `Random`, spawning in order, breaking ties, or summing floats), use `queries.x.eachById((batch, i, stop) => ...)` instead of sorting rows by hand.
7. Place the system in its schedule (the `Schedule` module header explains markers and `thisTick` reads).

**Check:** a headless test scripts the input (scripted devices, or the intents the UI sends), runs the schedule, and asserts what a player would see; a mechanic that uses time or randomness also passes `Determinism.check` over a scripted run; the game's check passes.
