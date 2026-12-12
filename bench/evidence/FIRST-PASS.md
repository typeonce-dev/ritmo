# Ordered world scorecard

**Partial. Do not ship.** Production fixes and tests are on one branch.
The runtime fails the repository performance gates. No platform sweep or
ordinary-agent advantage was established. [Reproduction and rollback](README.md).

## Correctness and release checks

* The upstream runtime lost the second of IDs 1 and 4294967297, missed a
  change to 2147483648 and revived retained slots. All four original regression
  tests failed upstream. Ten focused tests pass on the candidate, including
  rewind, foreign entities, commands, exhaustion and three large restores.
* Node 24.22.3 and 22.24.0 each passed pnpm run check on the measured
  runtime (1272 type tests, 1994 Vitest passes and 23 skips). The last two
  regression tests were added after those runs. The suite with the two new
  cases passed separately. The Node 22 proxy option injected a warning into
  five CLI stderr checks. Running without that option after populating the
  compiler cache resolved all five.
* pnpm pack:check built and installed the nine packed packages in a clean
  external consumer. TypeScript 6 and 7, production imports, tools and
  private export checks passed. The packed arena port also reproduced its
  60th tick after rewind (512 rows, digest 134342862).
* Astro and Pagefind built successfully. System Chromium and Node agreed
  with the recorded world at all 600 ticks. All 13 targeted PlaywrightEngine
  and KeyboardWalk tests passed with system Chromium. Top-down, netcode and
  rollback changed canvas output with zero page errors. The longest observed
  frame interval was 200.1 ms in top-down. Headless smoke data is in
  demo.jsonl. GPU acceleration, throttling and input-to-display latency were
  not controlled. Download policy denied the pinned browser CDN with HTTP 403.

## Gate failures

The same-machine alternating CI comparison failed the following cases.
Other work ran on this VM during the gate, so retain the allocation signals
and remeasure timing on a quiet host before ranking. No threshold changes.

| Case | Base | Candidate | Measure |
|---|---:|---:|---|
| top-down/frame-x60 | 304.0 | 562.8 | KB per 60 updates |
| query/single-in-20k-x1000 | 78.4 | 383.1 | KB per 1000 runs |
| netcode/rollback-frame-2-peers | 144.5 | 167.7 | KB per frame |
| top-down/frame-x60 | 0.251 | 0.392 | fastest ms |
| query/iterate-read-10k-of-20k | 0.066 | 0.094 | fastest ms |

The separate before.json comparison and committed-baseline gate also failed.
See gates.txt for every reported regression. In final.json the mixed 5k frame
took 0.585 ms median and allocated 428.2 KB. It was slower than the local
base despite staying below the provisional budget.

Fresh public slots prevent stale access but add per-invocation objects.
Sharing raw-write functions reduced measured object-write allocations from
1.3 MB to 391.9 KB per 10k update. The next experiment should share
immutable accessor plans behind smaller invocation-bound views. Reusing
the mutable public slots would reintroduce the observed failure.

## Community continuity

Single run medians in ms. The fastest other library was bitECS for every
row. This harness includes equal swaps and repeated doubling, so it cannot
establish correctness of changing simulations. The two lower Ritmo medians
are observations only. There are no ranked wins.

| Workload | Ritmo | Peer | Ratio |
|---|---:|---:|---:|
| packed_5 | 0.04335 | 0.00365 | 11.86 |
| simple_iter | 0.11510 | 0.01387 | 8.30 |
| frag_iter | 0.02257 | 0.00170 | 13.28 |
| entity_cycle | 0.29115 | 0.49148 | 0.59 |
| add_remove | 0.25523 | 0.37446 | 0.68 |
| move | 4.44748 | 0.24188 | 18.39 |

Worst median gap +4.206 ms on move. Largest advantage 0.200 ms on
entity_cycle. See peers-before.json and peers-after.json for all four ports.

## Games

Ten original builds completed and matched the behavioral model in all
180 game runs. Local type and lint results for the original outputs are
listed in the ledger. The table counts functional pairs once per game.
Ritmo was slower in every pair by the median. Even pooling all seeds
cannot increase the independent build count. For 0/5 observed wins the
two-sided exact 95% binomial interval is 0–52.2% if independent. All builds
used the same model family and compact specs, limiting generalization.

| Game | Ritmo wins | Median ratio range across pairs | Slowest Ritmo step (ms) | Ritmo steps over 16.67 ms / 36000 |
|---|---:|---:|---:|---:|
| Catch | 0/5 | 6.25–14.71 | 36.20 | 9 |
| Crowd | 0/5 | 10.51–12.93 | 155.48 | 256 |
| Arena | 0/5 | 2.56–15.33 | 71.43 | 84 |

The hand-tuned direct control passed all 18 runs. Median step times were
0.000121, 0.036244 and 0.001703 ms respectively. The ordinary direct crowd
ports were faster than this control. Short timings approach timer overhead.
The original-build rerun overlapped other checks. The earlier adjusted run
also showed zero Ritmo wins. Tail measurements are especially load-sensitive.

The crowd 2 CPU profile outside timing (15000 steps, seed 3571, input
step index modulo 32) attributed 901 samples to game code, 665 to world
storage, 426 to queries, 170 to command despawn and 164 to GC. The
transpiler collapsed line numbers. See crowd-profile.json for the counts.
Direct code compacts survivors while moving. Ritmo stages object changes,
commits the transaction, applies ordered removals and then restores query
order. Try merging membership on publication for this pattern and measure
the cost with multiple readers before switching.

## Persistence

For 10k independent numeric actors, 16 retained checkpoints and 300 steps,
the snapshot reached 461003 bytes. Median step 0.323 ms, checkpoint 0.012,
checksum 13.549, snapshot 1.084, stringify 2.796, parse 2.890, restore 8.510,
rewind 0.147 and replay 0.451. Every 30th tick verified replica checksum
and two rewinds. See history.json. A digest alone nearly consumed the
60 Hz budget. Profile canonical encoding separately before caching anything
that could hide a game codec error.

## Missing evidence

No full engine cutover, adaptive physical recycling, generation-safe reuse
plateau, new typed spawn exhaustion result, collective field and pool
implementation, shipping-code generation comparison, proof redesign or
complete persistence optimization. No full multi-scale stress sweep,
presented paired games, new native or Wasm peers, phone tests, Firefox or
WebKit evidence. The new specs cover headless mechanics. They cannot
substitute for full games on target devices. Keep the existing public
comparison claims unchanged until comparable data supports a change.

## Paired membership and movement

Six fresh trials on Node 24.22.3, 100000 actors. Each entry is the
median of process medians in milliseconds. Ratios in paired.txt use the
median of paired ratios, so they can differ from ratios of these entries.

| Edits | Front base → candidate | Spread | Tail | Random |
|---:|---:|---:|---:|---:|
| 1 | 0.666 → 0.692 | 0.628 → 0.652 | 0.666 → 0.637 | 0.607 → 0.618 |
| 511 | 5.545 → 0.613 | 3.398 → 0.785 | 2.277 → 0.537 | 3.674 → 0.919 |
| 512 | 5.576 → 0.565 | 3.422 → 0.774 | 1.921 → 0.526 | 3.623 → 0.869 |
| 513 | 3.456 → 0.546 | 3.546 → 0.695 | 3.806 → 0.511 | 3.956 → 0.810 |
| 1000 | 3.260 → 0.634 | 3.547 → 0.869 | 3.332 → 0.608 | 3.496 → 1.113 |
| 4096 | 3.642 → 1.131 | 4.480 → 1.713 | 3.928 → 1.080 | 5.338 → 3.159 |

| Mover layout | Base | Candidate | bitECS | Candidate / bitECS |
|---|---:|---:|---:|---:|
| object | 7.915 | 8.409 | 1.737 | 4.81 |
| number | 2.916 | 4.868 | 0.217 | 22.43 |

The direct array loop took 0.139 ms. Both movement
layouts still trail upstream and the corresponding peer. Ordered merging
helps structural work. It does not remove the per-entity slot ownership
check, transaction journal or commit traversal. A candidate for the next
experiment is to bind ordered record vectors to pages once, keeping
lifetime checks at the binding boundary wherever the type and runtime
semantics permit. Compare both ordinary replacement objects and numeric
columns again. No numeric ECS milestone or memory plateau is established.
