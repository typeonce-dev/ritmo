---
"@typeonce/oxlint-plugin-ritmo": patch
---

Recognize `queries.x.eachById((batch, i) => ...)` in the batch rules (`no-kept-query-values`, `no-mutate-after-write`, `no-infinity-in-simulation-data`, and `no-row-index-past-count`), and point `no-rows-in-system` to `eachById(...)` when ascending entity id order matters.
