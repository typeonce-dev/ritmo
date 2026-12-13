---
"@typeonce/ritmo": patch
---

Writes to a column kept from a filtered or relation query's batch are no longer lost. `each()` hands out copies of the rows when a `changed`, `added` or `anyOf` filter (or a relation filter such as `withRelations`) matches only some rows of a chunk, and always when the query has a relation slot. A write column taken out of such a batch once (`const { health } = batch`, or `const { x, y } = batch.pos`) stopped being saved after the system's next query call (`get`, `read`, `write`, `update`, `single`, `singleOptional`, `count`, `rows`, or another `each()`): every later `health[i] = ...` in that run was dropped, with no error, while `batch.health[i] = ...` kept working. Every write is now saved in both forms, and a value read through another query, or from a column of another batch, is the one just written. No code change is needed.

A system that writes many rows of such a batch is also faster: saving 2,000 rows of two columns took about 12 ms per tick and now takes about 0.25 ms.
