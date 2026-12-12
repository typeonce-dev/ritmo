# Cloud continuation

[Decision and examples](CLOUD-RESULTS.md) · [Measurement notes](CLOUD-MEASUREMENTS.md)

Started 2026-12-12 08:09:38 UTC, deadline 17:09:38 UTC. Debian x64, four CPUs
by quota, 32 GiB RAM. Node 24.22.3, pnpm 10.17.1. PR #258 open in draft.
Frozen archives with independent installs and checked local package links:
PR 1423fcf6b6208733ae3154762ac05fa1baff9554 (/workspace/base),
main 6b11bbd84b11c93845ae78525b15281db0378808 (/workspace/main).
No changes to frozen ports, baselines or tolerances. Use 20% and paired
uncertainty for both median and p95, with tails and memory as vetoes.
Keep separate goals for budgets and peer wins (four of five per genre).

* +3 min. Baseline checks and measurements queued under /workspace/base/.bench/start.
  Test separate numeric callback sites, lazy numeric undo and Arena snapshot costs.
  Playwright CDN denied (403), system Chromium available. Next command from repo:
  `python3 bench/scale.py --base ../base --sizes 100000 --trials 6 --frames 180 --modes ritmo-inline-number`.
* +7 min. The frozen PR passed check (2010 passed, 23 skipped), bench and
  community comparison. Six-process 100k baseline medians in ms were 2.548
  each, 2.932 inline, 0.750 shared, 0.324 scaled, 0.217 bitECS and 0.139 direct.
  CPU sampling put the numeric loop first. Candidate typecheck, lint and
  63 focused tests passed. Paired scaling and game runs started under
  .bench/final. Next run `pnpm run check`. Last full green remains the PR base.
* +14 min. 41a40a85 paired 100k inline median 2.959 → 0.845 ms,
  shared 0.753 → 0.832, scaled 0.307 → 0.291. Rejected the ternary
  dispatch after inspecting the website bundle. Vite folded all four calls
  into one. The switch kept four sites. 288 game results passed, zero of
  five direct wins per genre. Numeric and object checkpoint images now use
  fully saved columns directly. Node 24 check passed 2017 tests, 23 skipped.
  Two blind builds frozen under bench/blind, separate from the original five.
  Next run `node --import ./bench/system-chromium.mjs bench/inline.mjs ../base`.
* +21 min. Runtime a5bf954b passed the frozen comparison. Historical
  gate missed top-down (+28%) and machine update (+26%); both already
  missed on the frozen PR (+38%, +47%). Second game sweep passed the
  oracle and still lost every direct pair. One new blind pair passed
  against packed core, also zero wins. Chromium minified two-query
  median 2.1 → 0.5 ms, 6 pairs × 1,200 frames. A dense undo prediction
  experiment (copy the whole numeric journal when the previous tick had
  full coverage) yielded 2.540 vs 2.575 ms ordinary median and 3.481 vs
  3.312 p95. Discarded inside noise. At 1M scaled updates missed 120 Hz
  on 925/1080 steps. Next measure grouped numeric allocation, then
  `pnpm bench --against /workspace/base --warn-types`. Artifacts under
  .bench/final. Browser CDN additions saved in environment draft only.
* +22 min. Adversarial review found stale reads after a nested scaled
  transform swapped the input page. New test failed on row 128 (257 vs
  385), passed after resolving input.numbers per iteration. Recheck
  callback performance on this fix. The earlier data remains separate.
* +29 min. Restored uncommitted IDs on ordinary failure, thrown defects
  and outer phase rollback. Three new failures reproduced, then 19/19
  focused tests passed. 731497d2 preserves the canonical hash while
  sorting pairs by exchange. The first 10k-row differential dropped from
  5.84 to 3.37 ms median and matched the original digest. Node 24 PR
  alternating gate passed on the preceding iteration. 78 paired mover
  and edit processes completed. 1k front, spread and tail medians 0.542,
  0.737, 0.510 ms. 100k numeric each 2.629 ms, object 6.716 ms.
  Next `pnpm run check` on the integrated tree. All experimental patches
  under .bench/experiments. The separate early sweep process time for
  row 57 includes a verification pause, outside the measured frame loop.
* +31 min. 81bafbfc passed 48 differential traces (seeds 1729–1752,
  128 operations in both normal and debug) and the 600-tick Chromium
  replay. All 91 exploratory scale cells ran. All 90 checked sparse
  exchange processes ran. Next `pnpm pack:check` after Node 24 checks.

* +34 min. Last integrated Node 24 green 81bafbfc, runtime 731497d2.
  2,021 Vitest passes and 23 skips, 1,276 TSTyche passes, 200 examples
  compiled and 21 excluded by the runner. Package check passed, including
  TypeScript 6 and 7 consumers, plain Node, packed CLI and replay. The
  draft stays open. Next measure Node 22 against the CI main archive.

* +41 min. On 7c9ceea0 both GitHub checks passed. In the slab experiment
  **base is the experimental side**, candidate is 7c9ceea0. Six pairs,
  180 steps at 1M. Grouping 32 pages cut scaled median/p95 from
  8.479/10.363 to 5.865/7.805 ms. Max still 113 ms. Integrate with
  a separate small-column path and prevent recycling subarrays across
  columns. 12 focused tests passed. Node 22.24.0 first run failed five
  CLI stderr checks due to NODE_USE_ENV_PROXY adding UNDICI-EHPA warnings.
  Retry without the optional proxy after install. Next `pnpm run check`
  followed by the longer comparison in .bench/delivery.

* +44 min. d55cd777 compared with sharing numeric checkpoint markers,
  six fresh processes per side. At 100k inline movers and depth 16,
  retained heap 55.93 → 30.99 MiB, buffers unchanged at 58.29 MiB,
  RSS 412.48 → 354.13 MiB. Restore clones the markers before any
  mutation. 13 focused tests passed including a representation change
  across older checkpoints. A separate machine update spread experiment
  moved median by only 3.5% and changed setter semantics. Rejected.
  Both trials under .bench/experiments, slab suffix means experimental.
  Node 22 CI comparison passed on 7c9ceea0. All five GitHub checks
  passed on that revision. Next run `pnpm bench --filter checkpoint/numeric`.

* +49 min. f0201033 passed Node 24 (2,023 Vitest passes, 23 skipped),
  build and pack. Holding 128 expired or active handles at window 2 and
  50k movers pinned 104,265,123 buffer bytes. The new expiry regression
  failed before detaching the payload, then passed along with 23 related
  tests. The same run retained 3,791,195 bytes. A separate 10× run had
  3,446,171 bytes at handles 8, 640 and 1280. RSS rose from 91 to 217 MB
  and leveled off after 640. The public handles still take space.
  Next command `node --expose-gc --import tsx bench/retained.ts 50000 1280`.
  Compare dense universal membership publication in .bench/experiments.

* +57 min. 6ebbbeb4670f93f6e1d9152c58ac23c9acd07efe passed Node 24
  check, build, pack, website, 48 differential traces and GitHub's
  cross-engine determinism and alternating performance jobs. Two Crowd
  universal-membership trials reduced median 14–16%, but neither cleared
  noise and second p99 worsened. Rejected both. One million scaled
  movers, 6 × 360 steps per side, median 8.184 → 6.575 ms, p95
  9.931 → 8.146, p99 18.027 → 10.793. 120 Hz misses 1,128 → 151,
  60 Hz 25 → 11. Peak 870 MiB RSS in the separate memory fixture.
  Chromium inline 2.10 → 0.50, p95 2.95 → 0.70, worst 102.3 → 119.7.
  Next `python3 bench/race.py ../base` and fresh packed game builds.
  Logs under .bench/delivery. The site.cmd end time includes a pause
  before recording the command status. Use complete-site.cmd instead.

* +67 min. Node 22.24 passed the check, pack and main comparison without
  the optional proxy at 6ebbbeb4. All five remote checks passed. Frozen
  fresh submissions now total five pairs. Four new pairs passed strict
  packed typechecking. Found a stale numeric and object read after a
  nested inspector rewound the surviving record. Both 1 and 513 rows
  failed, then 26 focused tests passed after invalidating live caches.
  The temporary sparse page trimming patch also risks stale caches, and
  copies all pages for some survivor distributions. Rejected. Leaving
  one survivor per 8,192 entities at 262,144 retained 4.64 MB of buffers
  against 0.78 MB ungrouped. Rewinding the empty branch reduced buffer
  bytes to the initial level (284,067). Next `pnpm run check`, logs in
  .bench/release, followed by the game and comparison suites.

* +78 min. Runtime 2b656d6590b20db86ab4221758b9b8fa77d70fb1 passed all
  five GitHub checks, 2,025 tests on both Node lines, 1,276 type tests
  and a repeat 48 differential traces. README and playbook 999c88df
  compile with 201 examples checked. Fresh Node 24 paired samples show
  2.577 ms numeric each and 8.217 object replacement, p95 3.230 and
  14.920 ms. Object median ratio 1.112 [0.957, 1.608] vs starting PR.
  GC traces include setup and validation, about 2.75 GB allocated on
  both sides. Slowest object step 205.29 ms. No object win. TS 6
  language service smoke passed with incremental one-character edits.
  Next `node bench/editor.mjs ../base`. Results pending in .bench/release.
  Browser and game comparisons are serialized with the CPU measurements.

* +93 min. The PR-start alternating comparison passed, but the historical
  gate missed top-down by 30.7% (retry 26%). Profiling identified the
  transition marker. Reference-equal setIfChanged batches now finish at
  the marker without sorting when no trace is active. Earlier marker,
  pending reads, mixed batch and trace semantics stay intact. Six pairs
  of 1,200 windows on the original 60-update fixture yielded .258 → .182
  ms median, paired ratio .703 [.554, .747]. P95 .488 → .342 with a
  wide interval across parity. Focused gate passed at .043 vs .050 with
  156.6 KiB allocated. 56 targeted tests passed. All 288 original and
  180 independent fresh Node rows passed their oracles on the preceding
  build. Zero qualifying wins. Direct indexed reads slowed numeric each
  2.651 → 3.604 ms. Four-way loop unrolling improved 100k inside noise
  but worsened 1M p99 8.73 → 18.94 ms. Rejected both. Next
  `pnpm bench:check` on integrated code. Logs under .bench/machines.

* +105 min. Runtime 771341fea663cd75de7af8c24f3f39f2d8233355 with
  test lint fix 7acdbf196c120425e5f7fa5874f10eb92b6280d4 passed all
  five GitHub jobs. Local Node 24 check, package, site, PR comparison,
  48 traces, 600-tick replay, demos and 288 frozen game rows passed.
  No game beat direct. Crowd 2 lost 11.48× (+.17149 ms). Top-down
  .251 → .177 ms median but a 14.18 ms spike. Historical full gate
  missed machine/update-10k at +31.1%, filtered retry passed at +18.9%.
  Compiling just the caller with esbuild keepNames on vs off gave
  4.02 vs .61 ms median. Kept the original gate. Next run
  `pnpm bench:check` twice more after capacity, retaining all results.

* +108 min. Two regression cases failed on 771341fe. During inspection a
  nested tick removed X and recycled the page into Y while the record
  survived. Reading X should reject the missing component. It returned
  a value. 06e65af58d9d5c5faa64361f07e13938ef79ce17 now invalidates
  borrowed page references on release. Both tests, 21 related checks,
  lint and types passed. Node 22 runs under .bench/machines from this
  point. Earlier fresh Arena 3 was inconclusive (.807 median ratio,
  .755–1.020). Next repeat all pairs using the rebuilt tarball under
  .bench/cutover with `python3 bench/blind/run.py "$TARBALL" 1 2 3 4 5`.

* +122 min. All five GitHub jobs and Node 22 local check, package and
  CI main comparison passed on 06e65af5. 2,029 tests passed, 23 skipped.
  Extended scores and ordered rows matched in the isolated CPU profiles.
  Rejected a shorter query.data path (Crowd median −9.6%, p99 +18.7%).
  A V8 census found exactly 1M reachable entity records and 15,628
  pages. Heap 180.15 → 156.39 MiB, RSS nearly flat. Rejected a fixed-size
  template saving another 12 MiB due to Arena +17.4% and numeric each
  p95 +25.5%. See experiments/template* and cutover/census*. Next
  `python3 bench/present-report.py .bench/delivery/present-[0-5].out`
  after six Chromium trials. Historical gate and broad peer wins unresolved.

* +150 min. On 06e65af5 the historical gate failed machine/update by
  +25.1% then passed at +24.4%. Earlier 771341fe failed at +31.1%.
  All 43,200 presented frames and 33 smoke combinations completed. One
  million scaled median 8.63 → 5.58 ms, p95 11.58 → 6.83. First sustained
  60 Hz failure 2.25M, exploratory. Ordinary objects missed 120 Hz on
  885 vs 624 of 2,160 steps. Isolate the reference-only commit loop.
  Next run `python3 bench/paired.py ../base` and repeat the owned field
  check for 1,200 frames. See .bench/release, .bench/machines and
  .bench/cutover. Last remote green 06e65af5.

* +168 min. Final runtime 06e65af58d9d5c5faa64361f07e13938ef79ce17
  passed all five remote jobs. Local d75620c9 passed check on Node 24,
  build, pack, website, PR-start comparisons, 48 traces, replay, 13 local
  browser tests, type diagnostics and all game oracles. The local full
  column proof stops after Chromium because Firefox is unavailable.
  0/5 original and 0/5 fresh wins per game. Six extended owned-field runs
  met the budget. The object commit ablation did not reproduce a reliable
  difference. Historical gate still marginal. Evidence sealed under
  bench/evidence/cloud, full logs and profiles in .bench/cloud-evidence.tar.gz.
  Next verify with `python3 bench/evidence/verify-cloud.py` and check the
  pushed documentation revision in draft PR #258.

## Why these changes are safe

The callback sites depend on the destination ordinal modulo four. They
do not memoize a function, inspect its source or compare arguments. Two
closures can collide, which can cost time but cannot change the callback
used. Numeric writes still protect the exact original before entering user
code. A nested transform can replace an input column, so each iteration
reads the current input array. The output page has already been touched
and cannot be swapped out by another transform in the same transaction.

The numeric journal omits the object array until a reference is saved.
Missing entries mean the same PRESENT marker that used to fill a new
journal. Checkpoint capture uses the original column directly only when
all saved bits are set and the representation is homogeneous. The image
is copied before clearing the journal. In particular a partial, mixed or
sparsely written page still reconstructs every saved slot. Released marks
can donate only fixed-size numeric buffers. They never donate their
handles, live references or stream positions still needed by a live mark.
Service restore callbacks disable pooling because they can reenter.

A membership bump either appends exactly one record or drops coverage.
This makes the retained suffix addressable by version subtraction. Changes
from several components still resolve the final occupant in ID order.
Already ordered changes skip sorting. The published selection always
owns its array. The exchange fixtures verify both odd and even steps, all
IDs and values, including actors outside the sparse selection.

No generated game code, alternate runtime, schema assumptions or migration
of save data. Automatic conversion of arbitrary objects to numeric records
would lose identity, prototypes or accessor behavior. The runtime still
stores the actual objects and pays their replacement cost. No digest is
reused across calls to arbitrary codecs. The two-key hash optimization
exchanges key names before it reads either value.

## Reproduce

Use Node 24 with pnpm 10.17.1. From the repo root, set BASE to a clean
archive of the frozen PR revision with its own frozen install. Both trees
must resolve their own workspace packages. Run the commands in
[CONTINUATION.md](CONTINUATION.md) for the existing fixtures, with the
PR as BASE. The archived PR already contains the unchanged game sources.
Extra checks use the following commands.

```sh
mkdir -p .bench
python3 bench/scale.py --base "$BASE" --sizes 100000 --trials 6 --frames 180 --modes ritmo-inline-number ritmo-transform-number ritmo-scaled-number > .bench/inline.jsonl
python3 bench/trial-report.py < .bench/inline.jsonl
node --import ./bench/system-chromium.mjs bench/inline.mjs "$BASE" chromium 6 1200 > .bench/browser.jsonl
python3 bench/trial-report.py < .bench/browser.jsonl
node --expose-gc --import tsx bench/memory.ts 1000000 180 ritmo-scaled-number 0
node --expose-gc --import tsx bench/recycle.ts 100000
python3 bench/compare/exchange.py > .bench/exchange.jsonl
python3 bench/trial-report.py ritmo bitecs < .bench/exchange.jsonl
pnpm build
pnpm --dir packages/core pack --pack-destination "$PWD/.bench"
python3 bench/blind/run.py .bench/typeonce-ritmo-0.29.0.tgz > .bench/blind.jsonl
python3 bench/trial-report.py ritmo direct < .bench/blind.jsonl
node --expose-gc --import tsx bench/retained.ts 50000 1280
node --expose-gc --import tsx bench/fragmentation.ts 262144 8192 cull
node --expose-gc --import tsx bench/fragmentation.ts 262144 8192 rewind
python3 bench/race.py "$BASE" > .bench/race.jsonl
node bench/heap-census.mjs . 1000000
node bench/heap-census.mjs "$BASE" 1000000
node --enable-source-maps --import tsx bench/game-profile.mjs ritmo2 crowd
node bench/machine-caller.mjs > .bench/caller.jsonl
python3 bench/isolated-cases.py "$BASE" > .bench/isolated.jsonl
node bench/editor.mjs "$BASE" > .bench/editor.jsonl
```

The Chromium preload uses Debian's installed browser. Omit it for a
Playwright-managed browser. Raw durations are milliseconds unless the
field specifies seconds. Memory is in bytes. Trial reports give the
median, minimum and maximum paired differences and ratios. They do not
classify a win. Six processes per side can still miss rare stalls.

To undo this continuation, revert its commits newest first back to
1423fcf6. That also restores the nested callback and reservation defects.
A failed spawn attempt will then consume an ID again. Do not compare
newly recorded failed-attempt histories across that boundary.
