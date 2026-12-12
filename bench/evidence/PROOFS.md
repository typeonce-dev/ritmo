# Verification map

Paths in the table are relative to `packages/core/test` and omit
`.test.ts` unless otherwise stated. These are test witnesses, not a proof
for every program. Run them with `pnpm vitest run packages/core/test`.
Use `pnpm run check` for compiler diagnostics, examples, migration fixtures,
lints and the other workspaces. See [the ledger](CONTINUATION.md) for the
longer differential, device and benchmark procedures.

| Boundary | Tests or independent check |
|---|---|
| Column transforms, aliased reads, rollback, filters and mixed values | Runtime.data, Runtime.numbers, `packages/core/dtslint/Transform.tst.ts`, `bench/column-proof.mjs` |
| Command buffer capacity, rollback and snapshot boundaries | CommandBuffer, Runtime.commands, Runtime.checkpoint |
| Logical ID order, large restore, unsafe IDs and atomic rejection | Runtime.sparse-ids, Runtime.snapshot, Runtime.restore-replaces, SaveSchema.references |
| Migration and partial saves | Runtime.snapshot-migrations, Runtime.snapshot-queued, Runtime.snapshot-scopes, Runtime.transient-never-inserted |
| Capacity, including a caught error after a partial reservation | Runtime.sparse-ids, `packages/core/dtslint/SystemFailures.tst.ts`, `.changeset/breaking/exhausted-entity-ids.ts` |
| Runtime identity, surviving records, stale slots, nested reads and old commands | Runtime.data, Runtime.sparse-ids, Runtime.kept-entity, Runtime.stale-entity, Runtime.stale-target |
| Reused pages, history, unpinned blocks and divergent replay | Runtime.pages, World.pages, Runtime.checkpoint, Runtime.rewind-readers, Runtime.sparse-ids, Checkpoint.graves, `bench/recycle.ts` |
| Optional, aliased and excluded selections, exact changes and reads | Runtime.any-of, Runtime.lifecycle, Runtime.query-lookup, Runtime.storage-model, Runtime.rows, Runtime.resource-changed |
| Ordered structural edits and retained arrays | Runtime.stability, Runtime.storage-model, `bench/churn.ts` against its Set model |
| Value identity, NaN, numeric transitions, writes, failure and defects | Runtime.numbers, Runtime.exact-update, Runtime.immutable, Runtime.storage, Runtime.exit-phase, `bench/trace.ts` |
| Nested schedules, provision, typed failures, explicit flush and transitions | Runtime.scheduling, Runtime.commands, Runtime.provisions, Runtime.machine-transitions, Runtime.sub-states, Runtime.transition-requests |
| Scoped ownership, required components, relations and lifecycle reporting | Runtime.scope-triggers, Runtime.requires, Runtime.requirements, Runtime.relations, Runtime.dropped-relations, Runtime.ownership |
| Per-reader events, loss, pausing, rewind and external observers | Runtime.events, Runtime.host-events, Runtime.stream-loss, Runtime.rewind-readers, Runtime.lifecycle |
| Codecs, hash format and netcode cadence | SchemaLibraries, Runtime.checksum, `bench/checksum-differential.ts`, `bench/persistence.ts`, netcode replay fixture |
| Debug differences, lints, explanations and replay recorder installed late | Runtime.debug-release, Runtime.debug, `packages/devtools/test` including `Replay.test.ts` |
| Injected clock, math, random state and services | Clock, HostClock, Random, Random.resource, Ops, Runtime.host, Runtime.host-events |
| Root, exact constructors, permissions, query proofs and schedule ordering | `packages/core/dtslint` including Roots, CommandEntries, CommandPermissions, ExactUpdate, QueryShape, QueryAnyOf, Schedule and SystemFailures |
| Collective ownership and retention across marks | `bench/collective.ts` with held publications, snapshot restore and divergent rewind |
| Production consumers and engines | `scripts/pack-check.ts`, `bench/demo.mjs`, `bench/present.mjs`, `.github/workflows/ci.yml` |

## Behavior changes and rollback

* The allocator addresses up to 2³² ranks including the initial restored
  records and subsequent reservations. Memory can be exhausted sooner.
  Logical IDs are positive safe integers strictly below
  `Number.MAX_SAFE_INTEGER`. The latter is the exhausted next-ID value.
* A schedule that can spawn now carries a possible `EntityIdExhausted`.
  See [the migration](../../.changeset/exhausted-entity-ids.md). Do not
  force a spawning tick into an infallible type. Branch on `result.ok`.
* Store an ID for durable resolution. Use `query.get(id)` and handle a
  miss. A live reference belongs to its world and occupant. An old slot
  or command method now throws if used past its invocation. Restore
  replaces occupants. Rewind can restore the original occupant. Retaining
  a branch's entity cannot select a later occupant of the same ID.
* Query data is invocation-local. A compact single selection can refer to
  itself. Take detached `rows()` for presentation. Do not serialize accessors.
  The public row and save formats have not changed.
* Sorted structural merging, exact change interval reuse, component page
  recycling, private slot caches, command batch transfer, numeric hashing
  and the top-down wall query are internal optimizations. No schema dialect,
  code-generation step or alternate runtime is required.
* For a uniform update with one required input, a query now accepts
  `transform(target, input, change)`. Existing games keep their semantics.
  To revert a call, restore the corresponding ordered `each()` loop with
  `data` getters and a setter. See [the column results](COLUMNS.md).

To review in order, run
`git log --reverse --oneline 6b11bbd8..perf/ordered-world` and
`git diff 6b11bbd8...perf/ordered-world`. The PR is the complete diff.
Revert the whole PR together. No protocol bump or migration of save
layout is required. Review high-ID saves before attempting to run older
code. Its aliasing and changed-reader defects can lose data.

## Limits of the checks

The differential harness compares emitted events, changed rows, tick
outcomes, inspected rows, saves and digests after each step. It shrinks
a differing prefix by chunk deletion. It does not generate every kind of
relation, transition or diagnostic. Those have targeted tests elsewhere.
The independent games and churn models cover different, narrower behavior.
The evidence does not establish arbitrary external side-effect rollback,
protection against forged internals, exhaustive compiler diagnostics or
platform-independent speed.
