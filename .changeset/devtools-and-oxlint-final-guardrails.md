---
"@typeonce/ritmo": minor
"@typeonce/ritmo-render": minor
"@typeonce/ritmo-devtools": minor
"@typeonce/oxlint-plugin-ritmo": minor
---

Add static schedule/render devtools lints and two oxlint rules to close the remaining guardrail gaps:

- **`@typeonce/ritmo` & `@typeonce/ritmo-devtools` & `@typeonce/ritmo-render`:**
  - `debug.describe()` / `ritmo-devtools lint` now warns on `queued-commands-unapplied` (schedule queues commands without trailing `applyDeferred()` / `applyStateTransitions()`), `rendersync-written-renderable` (a simulation system writes a component used as `RenderSync`'s renderable), `render-writes-saved-world` (a `describe`-only render schedule writes saved components/resources/machines), `use-numeric-record` (a `Descriptor.ConstructedComponent` whose Standard JSON Schema describes a flat record of 1–8 required plain numbers and no other saved properties, from Zod's `z.number()` or Effect's `Schema.Number` / `Schema.Finite` through the `codec` helper, suggesting `Descriptor.NumericRecord`, noting that an equal value written again is not a change, and, for Effect's `Schema.Number`, that `NaN` and infinities stop saving), and promotes `read-before-write` on transient resources to a warning.
- **`@typeonce/oxlint-plugin-ritmo`:**
  - `ritmo/no-duplicate-name`: reports duplicate literal `Game.StateMachine` / `Game.EntityScope` names in the same scope.
  - `ritmo/no-mutate-after-write`: reports mutating a local object/array after passing it to `set`, `setRaw`, `emit`, or spawn/insert commands.
