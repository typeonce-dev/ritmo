# Ordered world experiments

See the [Cloud continuation](CLOUD-RESULTS.md) for results after 1423fcf6,
including the [measurement notes](CLOUD-MEASUREMENTS.md) and [raw archive](cloud/measurements.tar.gz).

Start with the [scorecard](SCORECARD.md), [implementation ledger](CONTINUATION.md)
and [verification map](PROOFS.md). The [column follow-up](COLUMNS.md)
and `columns/` contain the newer Apple M1 runs. The original VM data,
including failed gates, remains here and in `second/`.

Base origin/main 6b11bbd84b11c93845ae78525b15281db0378808, clean work branch.
Debian 13 x86-64, AMD EPYC 9V74 VM, 4 CPU quota, 32 GiB, Node 24.22.3,
pnpm 10.17.1, pnpm-lock.yaml SHA256
f41733a833aca82c13e1704aafe0674de5054d37e8bc42188bf76a9b77d43e62.
Use Node default flags except the repository bench script enables exposed GC.

From root, with proxy support on Cloud:

```sh
pnpm install --frozen-lockfile
mkdir -p .bench
NODE_USE_ENV_PROXY=1 pnpm run check
pnpm bench --json .bench/before.json
pnpm bench:compare --json .bench/peers-before.json
node --import tsx bench/churn.ts 100000 30 > .bench/churn-base.json
```

Copy bench/churn.ts to the base for comparison. Each cell alternates removal and insertion
of a tag on independently addressable entities. A tick includes selection, commands,
deferred application and reading the resulting ordered membership. Check every ID
against a Set model after timing. Seed 1729, front, spread, tail and random positions,
1/511/512/513/1000/4096 edits. Ten warmups, even measured step count, milliseconds.
Reserve 125000 entities for a size holdout. The first runs are exploratory, one process
each on a shared VM with other checks running. No ranked results without five balanced
independent pairs, median and p95 outside 20% noise with uncertainty excluding parity,
stable tails and allocation checks. Community results use the original harness.

## Ledger

The initial type test metadata fetch failed without NODE_USE_ENV_PROXY.
The frozen install, proxy-enabled type suite, baseline runtime benchmark, community
comparison and ordered churn oracle completed. Browser downloads returned HTTP 403.

## Candidate and rollback

The [first pass](FIRST-PASS.md) measured fbbb6c29. The current runtime
also reuses blocks, compiles access at binding time, shares exact change
intervals and infers a failure on spawning systems. No baseline or
tolerance was refreshed.

* The restore directory ranks saved logical IDs once in ascending order and
  assigns later reservations a consecutive range. A record carries its physical
  address. Rewind within this timeline can restore the allocator without a
  directory copy. A restore starts a new directory. Logs, journal visits,
  rewind differences, exports and handles use logical IDs. Space for the
  directory scales with the restored population. Empty physical blocks
  become available for reuse when the last mark that could restore an
  occupant expires. Logical ranks still advance on later reservations.
  Exhaustion fails the spawning system with `EntityIdExhausted`. See
  [migration](../../.changeset/exhausted-entity-ids.md).
* Each invocation that requests data or commands has its own token. Closing
  an invocation invalidates the token even when another invocation later uses
  the same query. The world-specific descriptor lookup distinguishes records
  of different runtimes. A dead record cannot address the next occupant.
  A restored ID can resolve again via a fresh fallible lookup. A retained
  reference cannot follow that replacement. Use a new slot in each invocation.
  There is no guarantee against deliberately forged internal JS objects.
* Structural refresh sorts the edits, considers the current occupant once per
  logical ID and writes one new ordered array. One edit uses a copied array.
  When a dependency log is incomplete, relation membership changes or edits
  exceed a quarter of the cached population, use the existing rebuild.
  Per-component tracking remains bounded at 8192 entries. This moves the
  overflow threshold. Churn above that threshold still needs a study.
  Dense anyOf filters decide to scan before copying the candidate IDs.
* Revert the PR as one unit to roll back. No storage migration or protocol
  change is needed. Before reverting, check saves for IDs above 2147483647.
  Older runtimes can lose changes above this boundary and alias IDs differing
  by 4294967296. Keep the original saves for recovery.

The new Runtime.sparse-ids tests exercise two high-ID cases, both debug modes,
stale command access and atomic restore at 100k, 125k and 150k. Runtime.data
and Runtime.storage-model now require expired slots to throw even on query
reacquisition. Runtime.checkpoint covers divergent history. The existing
suite and the differential runner in the ledger cover additional boundaries.
The tests sample behaviors and do not exhaust the space of programs.

## Reproduce from the candidate root

Use a fresh temporary directory for the immutable upstream reference. Each
tree resolves its own workspace packages. The main benchmark uses the same
harness in both trees.

```sh
base=$(mktemp -d)
git archive 6b11bbd84b11c93845ae78525b15281db0378808 | tar -x -C "$base"
cp bench/churn.ts "$base/bench/"
cp bench/compare/src/movers.ts "$base/bench/compare/src/"
(cd "$base" && pnpm install --frozen-lockfile)
pnpm bench --against "$base" --warn-types
pnpm bench --compare .bench/before.json --json .bench/final.json
pnpm bench:check
pnpm bench:compare --json .bench/peers-after.json
python3 bench/paired.py "$base" 100000 > .bench/paired.jsonl
python3 bench/paired-report.py < .bench/paired.jsonl
node --import tsx bench/churn.ts 125000 60 > .bench/holdout.json
node --expose-gc --import tsx bench/persistence.ts 10000 300 > .bench/history.json
```

Run gate commands independently to retain failures. The earlier baseline file
comes from running the baseline commands in the base directory. For the
checked-in sample use bench/evidence/before.json instead. The paired runner
uses seed 6703 and six fresh-process trials with balanced order, 60 measured
churn frames and 180 measured mover steps after 60 mover warmups. Position
and velocity are exactly representable binary fractions. Check both coordinates
of every actor initially, after warmup and at completion. Compare object
replacement with object replacement and four scalar descriptors with bitECS
Float64 stores. The direct control is four arrays without ECS services.
The report prints per-process median, p95 and p99 summarized by median and the
worst maximum in ms. Ratios are candidate divided by comparator. The range of
six paired ratios is a distribution-free interval for the median under
independent continuous sampling. This shared VM cannot guarantee independence.
Use these short trials to diagnose losses. They cannot establish tail safety.

### Independent builds

[The brief](../games/BRIEF.md) went to ten fresh agents with no parent
history, inherited model/settings, one stack per agent, three games per
agent, assigned directories, six minutes, two typecheck and two smoke attempts.
The runtime group could read shipped package docs, skills and public
declarations. The direct group got only the brief and its own work.
These are separate prompts in a shared filesystem, with no technical
isolation. Pairs use their assigned number. The same agent contributes to
all three games on one side. Do not pool the games as independent samples.

The original outputs are frozen at 7a9a09e7. Direct 1 and 3 failed the
repository's unchecked-index checks. Ritmo 3 and 5 failed the dropped-result
lint. All ten reached the functional oracle. Commit 9dec7231 added index
assertions and explicit tick failure handling to the runnable copies.
The primary sample games.jsonl.gz uses the original outputs on fbbb6c29.
games-early.jsonl.gz records the adjusted copies on 815c45d0. The two runs
also differed in machine load. They cannot isolate any one change.

```sh
mkdir -p .bench/frozen
git archive 7a9a09e7 bench/games | tar -x -C .bench/frozen
cp bench/games/{run,oracle}.ts .bench/frozen/bench/games/
node --import tsx .bench/frozen/bench/games/run.ts > .bench/frozen.jsonl
python3 bench/games/report.py < .bench/frozen.jsonl
for t in 0 1 2 3 4 5; do node --import tsx bench/games/run.ts tuned "$t"; done > .bench/tuned.jsonl
gzip -dc bench/evidence/games.jsonl.gz | python3 bench/games/report.py
```

Six seeds (3571, 59009, 23743, 40577, 9199, 49999), alternating stack
order, 120 warmups and 1200 timed steps per game per process. The three
games share one process per implementation and seed. Simulated steps include
the digest every 30 ticks. Rewind, state checks and reference stepping are
outside step timing. Every initial row and score, detached row behavior, the
first 60 steps, every 60th step, rollback and final states are checked.
Memory samples include the oracle. The tuned control uses integer columns
within the brief's exact ranges and two buffers for arena. It ran separately.
Rows were verified headlessly. Browser presentation was tested separately
on the repository demos.

### Browser and production checks

```sh
pnpm pack:check
ASTRO_TELEMETRY_DISABLED=1 pnpm --dir website build
pnpm --dir packages/devtools exec playwright install --with-deps chromium webkit firefox
pnpm --dir integration/netcode exec ritmo-devtools verify replay/target.ts replay/match.json --engines node,chromium,webkit,firefox
pnpm vitest run packages/devtools/test/PlaywrightEngine.test.ts packages/devtools/test/KeyboardWalk.test.ts
```

The local fallback uses Debian Chromium 156.0.8078.79. It explicitly redirects
Playwright launch and executable discovery to /usr/bin/chromium for that
process. Remove NODE_OPTIONS when running the pinned suite. Both smoke
checks start their own loopback server.

```sh
NODE_OPTIONS="--import=$PWD/bench/system-chromium.mjs" pnpm --dir integration/netcode exec ritmo-devtools verify replay/target.ts replay/match.json --engines node,chromium
NODE_OPTIONS="--import=$PWD/bench/system-chromium.mjs" pnpm vitest run packages/devtools/test/PlaywrightEngine.test.ts packages/devtools/test/KeyboardWalk.test.ts
node --import ./bench/system-chromium.mjs bench/demo.mjs chromium
node --import ./bench/system-chromium.mjs bench/present.mjs chromium
```

For a physical phone on a trusted development network, serve `website/dist` on the development machine's LAN address, open /play/top-down/,
 /play/netcode/ and /play/rollback/ on the device, start each game and record
input, presented frames and long tasks using the device's remote profiler.
Record device, OS, browser, refresh rate, thermal and power state. Repeat
cold and warm sessions. No physical phone or hardware GPU was verified here.
