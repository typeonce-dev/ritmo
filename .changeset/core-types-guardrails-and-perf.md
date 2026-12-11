---
"@typeonce/ritmo": minor
---

Tighten compile-time guardrails, reduce TypeScript checker cost, and eliminate hot-path allocations in `Random` and `Ops`:

- **Breaking:** `Game.Schedule.onTransition(machine, [from, to], plan)` now enforces the machine's declared `transitions` graph at compile time when `transitions` is specified, rejecting impossible `[from, to]` edges and edges out of terminal states (`never`). Machines without `transitions` continue to accept any declared state pair. **Fix:** pass a `[from, to]` pair allowed by the machine's `transitions` map, or add the edge to the machine's `transitions`.
- **Breaking:** `Game.Inspector` now rejects non-inspector spec keys (`commands`, `nextMachines`, `when`, `pauseWhile`, `transitions`, `local`) at compile time even when the spec is passed through a variable or object spread, and `Game.Condition.check` now reports actionable fix messages instead of bare `never` when passed writable queries, `added`/`changed` filters, or unsupported spec keys. **Fix:** remove system-only keys from inspector/check specs and use read-only stateless queries in checks.
- **Type-checker performance:** single-pass indexed schedule ordering validation and indexed property access across `Schedule`, `Runtime`, `System`, and `Command` cut stress-suite type instantiations by 30.8% (`1,556,165` -> `1,076,712`) and total types by 19.4% (`147,456` -> `118,922`).
- **Runtime & allocations:** `Random` stores its Mulberry32 state in a `Uint32Array(1)` and caches a lazy unboxed slot-backed wrapper for `Random.draw(resources.rng)` (backed by `SlotStore.numbers`), cutting `random/next-100k` allocations by 99.8% (and time by 71%) and `random/draw-resource-100k` allocations by 97.3%. `Ops` (`fdlibm`) eliminates `remPio2` HeapNumber allocations and outlines `hypot`'s slow scaling path, cutting `ops/steer-10k` allocations by 37.4% and time by 31%.
