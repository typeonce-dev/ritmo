---
"@typeonce/oxlint-plugin-ritmo": minor
"@typeonce/ritmo-devtools": minor
---

Enforce oxlint rule completeness in `ritmo-devtools lint` and add seven guardrail rules to `@typeonce/oxlint-plugin-ritmo`:

- **`ritmo-devtools lint`** now checks `.oxlintrc.json` against every rule exported by the installed `@typeonce/oxlint-plugin-ritmo` package and exits with 1 (`missing-oxlint-rule`) if any rule is omitted.
- New simulation rules: `ritmo/no-module-state-in-simulation` (forbids mutating module-level/closed-over state inside systems), `ritmo/no-rows-in-system` (forbids per-tick `queries.x.rows()` inside `Game.System`), `ritmo/check-stream-lagged` (requires `.lagged()` alongside `removed`/`despawned` `.all()`).
- New everywhere rules: `ritmo/no-runtime-call-in-system` (forbids calling runtime methods inside systems or their callbacks), `ritmo/no-object-values-on-input-snapshot` (forbids walking input snapshots with `Object.values/keys/entries`), `ritmo/no-intl-in-function` (forbids constructing `Intl.*` formatters inside functions), `ritmo/no-dom-replace-in-render` (forbids `innerHTML`/`outerHTML`/`replaceChildren` in render/UI updates).
