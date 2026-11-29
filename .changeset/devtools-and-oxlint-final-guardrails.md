---
"@typeonce/ritmo": minor
"@typeonce/ritmo-render": minor
"@typeonce/ritmo-devtools": minor
"@typeonce/oxlint-plugin-ritmo": minor
---

Add static schedule/render devtools lints and two oxlint rules to close the remaining guardrail gaps:

- **`@typeonce/ritmo` & `@typeonce/ritmo-devtools` & `@typeonce/ritmo-render`:**
  - `debug.describe()` / `ritmo-devtools lint` now warns on `queued-commands-unapplied` (schedule queues commands without trailing `applyDeferred()` / `applyStateTransitions()`), `rendersync-written-renderable` (a simulation system writes a component used as `RenderSync`'s renderable), and `render-writes-saved-world` (a `describe`-only render schedule writes saved components/resources/machines), and promotes `read-before-write` on transient resources to a warning. It also reports, as an `info` finding that never fails the check, `use-numeric-record`: a `Descriptor.ConstructedComponent` whose Standard JSON Schema describes a flat record of 1–8 required plain numbers and no other saved properties (Zod's `z.number()`, Effect's `Schema.Number` / `Schema.Finite` through the `codec` helper), which `Descriptor.NumericRecord` could store in typed-array columns. Converting is the game's choice, made by timing its tick: each `get()` of a NumericRecord builds a new object, so it pays in loops over thousands of entities and can slow a game with few entities or one that keeps or passes on the values. It also changes what the game observes: an equal value written again is then not a change, `NaN` and infinities stop saving, and the save fingerprint moves, so the game adds a migration step that returns the save unchanged.
- **`@typeonce/oxlint-plugin-ritmo`:**
  - `ritmo/no-duplicate-name`: reports duplicate literal `Game.StateMachine` / `Game.EntityScope` names in the same scope.
  - `ritmo/no-mutate-after-write`: reports mutating a local object/array after passing it to `set`, `setRaw`, `emit`, or spawn/insert commands.
