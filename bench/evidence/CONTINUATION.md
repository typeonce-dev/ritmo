# Second pass

The immutable comparison tree remains 6b11bbd84b11c93845ae78525b15281db0378808.
Earlier measurements under 912a6125 describe the first pass only. Revert the
whole PR to return to that upstream runtime. Saves and hash format are unchanged.

## Implementation ledger

* 6501b4bd uses a directory of ranked logical blocks. Every new occupant block
  gets a distinct identity. Record removal clears that identity. A cached block
  hit therefore proves both liveness and world membership. Accessors forget their
  blocks when their invocation ends. Rebuilds visit the physical pages sorted
  by logical rank. A vacated page waits until its last possible checkpoint
  expires. The 32-bit bound applies to ranks, never serialized IDs.
* Small selections bind private cells and issue short-lived public slots.
  A one-slot selection without property-name conflicts shares its object with
  its slot. Its sole enumerable key names the slot. Do not persist a data
  view. Keep detached rows instead. Direct handouts for longer scans avoid an
  extra method call per component. Nested inspectors retain independent stamps.
  A cached successful single lookup is immutable and keyed by record identity.
* 3108dee0 reads top-down walls directly for both collision axes. The player
  query still requires every component. Command wrappers now bind methods only
  on use. fa3fd585 transfers the first pending batch without duplicating four
  arrays and appends later batches in order.
* A structural shape retains only the last change-filter result. Reuse needs
  matching membership, filter plan, timeline and absolute log intervals and
  membership versions for every filter dependency. Missing coverage falls
  back to per-slot ticks. External rewind corrections bypass sharing.
* d04f46fe feeds canonical decimal digits and UTF-16 strings without allocating
  prefixed strings. A monotone key sequence skips sorting. No digest is cached
  across arbitrary game codecs. 7df2a0e4 returns a typed failure for exhausted
  spawn reservations, including midway through a batch, and rolls the batch
  back. See the breaking changeset for a migration. fd4744dd derives that
  failure at declaration time. The type stress fixture measured 1,135,819
  instantiations when re-inferring the entire spec, 1,109,460 with indexed
  access and 1,088,521 at declaration against the 1,076,712 baseline.
* 650979b6 passed both Node lines, package checks, website, performance and
  browser checks on GitHub Actions. The determinism job ran the pinned replay,
  Playwright tests, actual canvas demos and minified paired game builds in
  Chromium, Firefox and WebKit. [Run](https://github.com/typeonce-dev/ritmo/actions/runs/48938817813).
* bc6e5db9 is the paired movement and turnover runtime. A dense numeric
  undo experiment copied every number on the first write following full
  coverage. Three 100k process medians before were 2.789, 2.661 and 2.769 ms.
  With bulk undo they were 2.728, 2.678 and 2.691 ms. This was inside noise.
  The experiment was removed. A direct page directory read also lost to the
  cached block design. The sparse first-write journal remains in production.

## Reproduction

Start in the repository root with the separate frozen base tree described
in README.md. Copy the new neutral fixtures into that tree only.

```sh
cp bench/trace.ts bench/churn.ts "$base/bench/"
cp bench/compare/src/movers.ts "$base/bench/compare/src/"
python3 bench/trace.py "$base" 12 > .bench/traces.jsonl
node --import tsx bench/checksum-differential.ts "$base" > .bench/checksum.json
node --expose-gc --import tsx bench/recycle.ts 10000 > .bench/recycle.json
node --expose-gc --import tsx bench/collective.ts 100000 300 > .bench/collective.json
python3 bench/scale.py > .bench/scale.jsonl
python3 bench/paired.py "$base" > .bench/paired.jsonl
python3 bench/paired-report.py < .bench/paired.jsonl
pnpm exec tsc -p packages/core/bench/types/tsconfig.json --extendedDiagnostics --generateTrace .bench/trace
```

The scale sweep uses 60 warmups and three 20-step windows. All three p95s
must pass for a passing size and all three must exceed budget for a sustained
failure. A mixed outcome stays unresolved. The short sweep is exploratory.
The collective test uses a 24-publication weak-reference ring and 16
checkpoints. A buffer can be reused only after the old publication dies.
A missed reuse allocates. The test yields and explicitly collects every ten
frames outside timing, so allocation and latency do not describe a continuous
headless loop without yields. Output versions and detached saves are verified
after rewind. Retained old publications must remain unchanged.

For the production trials, use the pinned Playwright engines. The scripts
start temporary loopback servers and close them on exit.

```sh
pnpm --dir website build
for engine in chromium firefox webkit; do
  node bench/demo.mjs "$engine"
  node bench/present.mjs "$engine" 120 ritmo1,direct1,direct2,ritmo2,ritmo3,direct3,direct4,ritmo4,ritmo5,direct5,tuned 41717
done
```

Prefix either Chromium command with `node --import ./bench/system-chromium.mjs`
in place of `node` only for the Debian fallback. Use the emitted static game
build in .bench/present on a trusted device network. Serve that directory on
the host LAN interface, then load
`/?kind=arena&tag=ritmo1&seed=41717&frames=1200&warmup=60` on the device.
Repeat for each tag, catch and crowd. Record power state, refresh rate,
thermal throttling, browser version, device, GPU and OS separately. Capture
the JSON below the canvas. Frame intervals are animation callback spacing.
CPU time ends when drawing is submitted and excludes display latency.

## Later runs

870265cd gives command producers the only lazy queue getters. The
resource-only schedule went from a failing local comparison to within
noise. The first exhaustion implementation could commit a partial batch
when the game caught the private signal. The two new regression tests
failed on that implementation. fdaf8b52 keeps a failed reservation on the
transaction until rollback. An unrelated defect still unwinds and is
rethrown. 42ec738d moved diagnostic names to the block identity, removing
one reference per entity. Dead entities have a separate diagnostic block.
An unbound cache uses a distinct symbol. This also validates an entity
before running the state component's raw decoder.

3204d3d2 runs all six orders of the same port on the frozen runtime, the
candidate and its direct counterpart, once per pair. The tuned reference
runs once per trial in a shuffled position. Seed 68127 randomizes orders,
independently from the six input tapes. The adjusted source files are
compared byte for byte before execution. The other ports do not receive
the current implementation as input.

```sh
cp -R bench/games "$base/bench/"
python3 bench/games/paired.py "$base" > .bench/games-all.jsonl
python3 bench/games/summary.py < .bench/games-all.jsonl
```

### Extra JavaScript peers and storage controls

Use the repository dependencies for the continuity suite. Install the
three optional peers into a disposable prefix, outside the workspace graph.
The lock contains exact versions and tarball hashes. The scripts never
touch the root dependency manifest.

```sh
mkdir -p .bench/peers
cp bench/evidence/second/peers-lock.json .bench/peers/package-lock.json
node -e 'const l=require("./.bench/peers/package-lock.json");require("node:fs").writeFileSync(".bench/peers/package.json",JSON.stringify(l.packages[""]))'
npm ci --prefix .bench/peers --ignore-scripts --no-audit --no-fund
python3 bench/diagnostics.py > .bench/diagnostics.jsonl
```

WolfECS 2.1.3 recommends iterating its query's archetypes directly in
reverse entity order. PIECS 0.4.0 supplies membership and system execution
with application-owned stores. Becsy 0.16.1 uses its performance build,
one system, the current query and a completed frame per sample, including
its asynchronous boundary. All three use ordinary replacement objects
and double precision for numeric movement. Order does not affect this
independent movement workload. Each process checks every position before
warmup, after 60 steps and after 180 more timed steps.

The separate storage controls repeat the same arithmetic with an ordered
index vector, object records, a two-column undo copy or one first-write
mask covering both columns. Fragmentation shuffles addresses with seed
37081. All modes allocate the same supporting arrays and records. The
controls omit dynamic queries, failures, per-reader ticks and live handles.
They measure subsets of the work and cannot be counted as ECS results.
Six fresh processes per cell, shuffled with seed 99203.

Use `python3 bench/diagnostic-report.py < .bench/diagnostics.jsonl` for
the medians, p95s, p99s, maxima, missed budgets, memory samples and
Ritmo / peer trial ratio ranges. Run `python3 bench/type-proof.py` to
generate the nested scheduling fixtures under .bench. It requires the
inferred types to compile and each deliberate misuse to fail on its
own line with the expected diagnostic fragment under both installed
compilers. No suppression directives are used in those generated files.

## Traceability

* `second/runtime.json`, `gates.txt`, `traces.jsonl`, `game-pairs.jsonl.gz`
  and `game-summary.jsonl` describe the implementation at 3204d3d2.
* `second/paired*` describe bc6e5db9. The exploratory scale and first
  trace sweep used the context shape in 870265cd. Rerunning all traces on
  3204d3d2 gave identical hashes.
* `second/games.jsonl.gz`, `games.txt` and `tuned.jsonl.gz` retain the
  earlier unbalanced-with-respect-to-upstream trials. Their spikes remain
  evidence. The later balanced headless trials have their own files.
* `second/against-node22.txt` predates the final runtime. See the linked
  GitHub jobs for the final Node 22 base comparison and the pinned engines.
  The first-pass logs under the parent directory remain historical.
