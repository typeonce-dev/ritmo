---
"@typeonce/oxlint-plugin-ritmo": minor
"@typeonce/ritmo-devtools": minor
---

Enforce oxlint rule completeness in `ritmo-devtools lint`, extend `ritmo/handle-runtime-result` to netcode sessions, and add five guardrail rules to `@typeonce/oxlint-plugin-ritmo`:

- **`ritmo-devtools lint`** now checks `.oxlintrc.json` against every rule exported by the installed `@typeonce/oxlint-plugin-ritmo` package and exits with 1 (`missing-oxlint-rule`) if any rule is omitted. Each finding says where the rule goes: the top-level `rules`, or the `overrides` entry that lists the game's simulation files. **Fix:** add each named rule there as `"error"`.
- **`@typeonce/oxlint-plugin-ritmo`** exports `ruleScopes`: for every rule, `"simulation"` or `"everywhere"`, the place it belongs in `.oxlintrc.json`.
- **`ritmo/use-keyboard-for-game-keys`** says that a key listener moved onto an element gets keys only while that element has focus (`tabIndex` and `focus()`).
- **`ritmo/handle-runtime-result`** now also checks every `Result`-returning method on a netcode `Session` or `SyncTest` (`advance`, `drop`, `render`, `snapshot`, `checksum`).
- New simulation rules: `ritmo/no-module-state-in-simulation` (forbids mutating module-level/closed-over state inside systems), `ritmo/no-rows-in-system` (forbids per-tick `queries.x.rows()` inside `Game.System`), `ritmo/check-stream-lagged` (requires `.lagged()` alongside `removed`/`despawned` `.all()`).
- New everywhere rules: `ritmo/no-runtime-call-in-system` (forbids calling runtime methods inside systems or their callbacks), `ritmo/no-object-values-on-input-snapshot` (forbids walking input snapshots with `Object.values/keys/entries`).
