---
"@typeonce/oxlint-plugin-ritmo": patch
---

Update `no-kept-query-values`, `no-mutate-after-write`, `no-rows-in-system`, and `no-state-spread` lint rules to match the columnar batch query API (`queries.x.each()` batches/columns, indexed column writes, `queries.x.write(match, slot, value)`, and `state.transition(i, ...)`).
