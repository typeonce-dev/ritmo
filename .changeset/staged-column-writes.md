---
"@typeonce/ritmo": patch
---

Writes to a column kept from a filtered or relation query's batch are no longer lost. `each()` hands out copies of the rows it matched when the query has a relation slot, and when a `changed`, `added` or `anyOf` filter, or a relation filter such as `withRelations`, leaves an archetype with matching rows that are not exactly one whole chunk: some rows of a chunk, or rows in more than one chunk (an archetype of over 4,096 entities, even when every row matches). A write column taken out of such a batch once (`const { health } = batch`, or `const { x, y } = batch.pos`) stopped being saved after the system's next query call (`get`, `read`, `write`, `update`, `single`, `singleOptional`, `count`, `rows`, or another `each()`): every later `health[i] = ...` in that run was dropped, with no error, while `batch.health[i] = ...` kept working. Every write is now saved in both forms. A value read through another query's `read`, `update` or `rows()`, or from a batch that a later `each()` returns, is the one just written, and a value written through another query's `write`, `update`, `transition`, `setRaw` or `updateRaw` is the one the kept column then reads. No code change is needed.

One limit stays, now in the JSDoc of `each()`: two batches that hold the same entity may not share writes. A column taken from a batch before another batch's column wrote the same component of the same entity can still read the older value, and when both are written in one run either write can be the one kept. In one run, write a component of an entity through one batch.

An entity that several systems changed in one frame is in a `changed`, `added` or `anyOf` query once. When those systems did not write in ascending entity id order, `each()` and `rows()` could hold the entity in two rows and `count()` could count it twice, so a system handled it twice in that run (a write to it through the batch could then replace a newer value). A system that relied on the second row runs once per entity now.

A system that writes many rows of such a batch is also faster: saving 2,000 rows of two columns took about 12 ms per tick and now takes about 0.25 ms.
