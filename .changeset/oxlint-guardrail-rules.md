---
"@typeonce/oxlint-plugin-ritmo": minor
"@typeonce/ritmo-devtools": minor
---

Enforce oxlint rule completeness in `ritmo-devtools lint`, extend `ritmo/handle-runtime-result` to netcode sessions, and add six guardrail rules to `@typeonce/oxlint-plugin-ritmo`:

- **`ritmo-devtools lint`** now checks `.oxlintrc.json` against every rule exported by the installed `@typeonce/oxlint-plugin-ritmo` package and exits with 1 (`missing-oxlint-rule`) if any rule is omitted.
- **`ritmo/handle-runtime-result`** now also checks every `Result`-returning method on a netcode `Session` or `SyncTest` (`advance`, `drop`, `render`, `snapshot`, `checksum`).
- New simulation rules: `ritmo/no-module-state-in-simulation` (forbids mutating module-level/closed-over state inside systems), `ritmo/no-rows-in-system` (forbids per-tick `queries.x.rows()` inside `Game.System`), `ritmo/check-stream-lagged` (requires `.lagged()` alongside `removed`/`despawned` `.all()`).
- New everywhere rules: `ritmo/no-runtime-call-in-system` (forbids calling runtime methods inside systems or their callbacks), `ritmo/no-object-values-on-input-snapshot` (forbids walking input snapshots with `Object.values/keys/entries`), `ritmo/no-intl-in-function` (forbids constructing `Intl.*` formatters inside functions).
