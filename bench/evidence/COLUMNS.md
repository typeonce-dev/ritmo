# Column updates on Apple M1

The 100k numeric mover budget now passes through a typed query operation.
The ambition to win every ECS case and most game pairs remains unmet. Keep
the overhaul in draft. The [older VM report](SCORECARD.md) covers the
identity, restore and structural work up to the previous revision.

## What changed after 8c44b77b

* A system can call `q.transform("x", "vx", { addScaledBy: dt })` when
  its query declares a writable number and a required numeric input.
  This is the ordered operation `x = x + vx * dt`. A callback can instead
  return the next value for each matching row. Neither hands out storage.
  The type tests reject optional inputs, read-only and state destinations,
  narrowed arithmetic destinations, uncertain output keys and extra fields.
* Full 256-slot pages journal once. Scaled updates can compute into the
  spare buffer and keep the original for rollback. If a system has already
  borrowed slots, the current array stays in place. Partial pages, earlier
  writes, mixed representations and debug mode keep their normal safeguards.
  Uniform object callbacks still allocate every replacement. See the
  [verification map](PROOFS.md) for coverage.
* Ordered sparse change logs skip a deduplication set only after proving
  strict order. Deferred commands retain capacity for normal batches, clear
  payload references, snapshot only active commands and trim large batches.
  The accessor change keeps a distinct tombstone identity for dead handles.

## Finite movement

Apple M1, macOS, Node 24.16.0, pnpm 10.17.1. Six fresh processes per mode
in rotating forward and reverse order. Each runs 60 warmups and 180 timed
steps on 100,000 individually addressable movers with two changing
coordinates. The direct control uses four arrays without ECS services.
Every coordinate is checked at setup, after warmup and at the end. Times
are ms per two-axis step. Each percentile is the median of six process
percentiles. Max is the single slowest step. [Raw samples including setup
and memory](columns/movers.json.gz).

| Method | Median | p95 | p99 | Max |
|---|---:|---:|---:|---:|
| Ritmo numeric each | 2.264 | 2.502 | 2.683 | 3.106 |
| Ritmo numeric scaled add | 0.263 | 0.285 | 0.337 | 0.590 |
| Ritmo numeric shared callback | 0.619 | 0.799 | 1.103 | 1.895 |
| Ritmo numeric separate inline callbacks | 2.914 | 3.608 | 4.137 | 8.916 |
| bitECS 0.4 numeric | 0.154 | 0.182 | 0.280 | 2.316 |
| Direct numeric | 0.127 | 0.134 | 0.177 | 0.473 |
| Ritmo object each | 5.234 | 7.945 | 11.157 | 56.020 |
| Ritmo object transform | 3.967 | 6.755 | 11.911 | 20.688 |
| bitECS 0.4 object | 1.046 | 2.526 | 2.860 | 4.470 |

The numeric budget was 1.0 median and 1.5 p95. The ordinary loop takes
8.6× as long as scaled add in the same build (paired median ratios
8.40–8.81×). Existing loops do not gain this automatically. Arithmetic
through two different callbacks actually lost to the ordinary loop here.
For the scaled path the median gap remains 0.109 ms to bitECS (1.71×)
and 0.136 ms to raw arrays (2.07×). Object transform trails like-for-like
bitECS by 2.921 ms (3.79×) and has a long tail. These gaps include work
such as journaling. They cannot isolate a cost of TypeScript types.

The [community comparison](columns/peers.json) uses each adapter's usual
layout. Ritmo had the fastest samples in entity cycle and add/remove.
The worst ratio was 24.2× in move, which compares replacement objects to
typed arrays. The swap case was 11.4× behind. Treat these as diagnostics.
Some community swaps exchange equal values and repeated doubling can
reach Infinity. The changing-value cases above control for those problems.

## Game results

[Six paired tapes per port](columns/games.jsonl.gz) and [trial ratios,
timings, setup and memory](columns/games-summary.jsonl). All 288 runs
passed the functional oracle. The same five existing pairs per spec play
on the revised runtime. These measure how existing games fare without
changing their systems. They cannot establish what new agents would write
with the revised guidance. Intervals below are ranges across the five
paired ratios, each the median over six trials. The timing columns show
the highest process-summary percentiles across those five candidate ports.

| Game | Wins | Median / direct | Median / tuned | p95 | p99 | Max | Missed 120 / 60 Hz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Catch | 0/5 | 5.01–7.97× | 9.26–13.54× | .006 | .018 | 6.216 | 0 / 0 |
| Crowd | 0/5 | 9.81–12.10× | 3.29–4.31× | .381 | .882 | 49.274 | 62 / 11 |
| Arena | 0/5 | 2.95–11.17× | 18.79–26.10× | .114 | .167 | 39.428 | 14 / 2 |

At 36,000 timed steps per game the largest median difference to an
ordinary direct port was 0.162 ms in Crowd. The highest paired p95 ratio
was 20.82× in Arena. The target is at least four wins per game. No game
meets it. Direct Crowd ports also beat the separate tuned port.

The machine was shared. The original PR also had stalls (38 steps over
8.33 ms, 10 over 16.67 ms, worst 57.050 ms). The candidate had 76 and
13 respectively. This is an unresolved tail risk. Do not attribute
individual spikes to GC, the library or the host from wall time alone.
The representative game checkpoints of 4 ms p95 and 8 ms p99 pass for
these headless samples. A passing percentile can conceal a missed frame.

### Repeat on the same machine

Running the identical commands with less host contention gave [288 more
correct runs](columns/game-pairs-repeat.jsonl.gz). These are the same
ports and tapes. The denominator stays five per game. The [repeat
summary](columns/games-summary-repeat.jsonl) still shows zero speed wins.
The largest paired median ratio to direct was 12.02×. Crowd peaked at
1.310 ms. Arena had one 19.442 ms step, the only candidate miss at either
budget. This variation is why the first run's misses remain in the report.

Arena port 3 showed a possible regression against the received branch
(1.24× median, 2.01× p95 in the repeat). [Twelve extra alternating pairs](columns/arena3-repeat.json.gz)
gave 0.99× median and 0.93× p95, with ranges of 0.65–1.25× and 0.52–2.31×.
Treat that difference as unresolved. For each trial 0–11, run
`node --import tsx bench/games/run.ts ritmo3 <trial modulo 6>` in both
trees, reference first on even trials, and compare the Arena rows.

## Local gates

* [Before](columns/before.json) and [after](columns/after.json) are
  same-machine Node 24 runs against the received PR. The 5,000-entity
  mixed frame came in at 0.414 ms and 438,138 bytes per update, within
  1.2 ms and 2 MB. Sparse changed readers fell from 275,530 to 168,873
  bytes, insert/remove from 325,899 to 210,642 and rotation from 199,432
  to 153,516. Object iteration writes went from 1,361,685 to 401,432
  bytes, checkpoint plus tick from 1,464,572 to 503,167. Treat these last
  two as V8-sensitive. Node 22 did not show the same large reductions.
* [Committed gates](columns/bench-check.txt), the before-file comparison
  and [Node 22.24 alternating comparison](columns/node22.txt) passed.
  No tolerance or baseline updates. The new single-axis scaled-add and
  callback cases have no historical baseline. They measure one column,
  unlike the two-axis mover controls.
* `pnpm run check` passed 2,033 runtime tests and 1,276 type cases on
  the two TypeScript targets combined. `pnpm pack:check` passed against
  nine published packages installed together outside the workspace.
* The website built. The netcode replay matched all 600 ticks across
  Node, Chromium 156, Firefox 157 and WebKit 27.2. A second check bundles
  the column example with Vite, verifies every visible ID and value against
  a formula, and replays all 30 updates through checkpoints with structural
  edits. CI runs both checks. The [differential trace](columns/traces.jsonl)
  matched the received branch for 12 seeds × 128 steps × normal and debug.

## Scale and limits

* One [ordered edit run](columns/churn.json) on 100k entities with 1,000
  edits took 0.514 / 1.217 / 0.522 ms median for front / spread / tail,
  within 1.5 / 2.5 / 0.6. Random edits took 2.466 ms with a 30.679 ms p95.
  The [collective wind and sparks](columns/collective.json) case took
  0.518 ms median and 1.475 ms p95, missing the 0.5 / 1.0 budget in that
  run. The [repeat](columns/collective-repeat.json) took 0.250 / 0.483 ms
  and [repeat edit medians](columns/churn-repeat.json) were 0.431 / 0.742 /
  0.390 ms. These single-process checks do not establish a stable limit.
* An exploratory run with one million entities (three processes per
  adapter, 60 warmup steps and 180 timed steps each) exposed a limit.
  Scaled add process medians were about 14–16 ms and p95s 22–30 ms.
  bitECS medians were around 2–3 ms. This sample was under high host load.
  A [six-pair repeat](columns/million.json.gz) under lighter load yielded
  7.790 / 8.585 ms median / p95 against 1.571 / 1.632 for bitECS. The
  simulation alone exceeded 8.33 ms on 118 of 1,080 steps versus zero.
  The median process RSS sampled after verification was 966 versus
  503 MiB. This includes runtime and setup costs and does not estimate
  retained bytes per entity. Neither run establishes a hard entity cap.
  Run `node --import tsx bench/compare/src/movers.ts ritmo-scaled-number 1000000 180`
  and repeat with `bitecs-number`. Check setup and memory too.

## Recommendation

Keep typed access, ordering, fail-and-rewind behavior and the diagnostic
tooling. Give priority to reducing work in the ordinary entity loop.
Measure sparse queries and object replacement with active readers, then
compare compiled traversal and transaction plans on Crowd and Arena.
Profile long frames with GC and retained-memory traces before treating any
isolated median win as a frame-rate win. Keep the direct controls unchanged.

## How to rerun

Use the repo's frozen install. Place a separate copy of `8c44b77b` with
the same frozen install in `.bench/reference`. Capture the before file
there and use absolute paths if you keep the reference elsewhere. Run
timings serially. Install the Playwright engines per the CI workflow.

```sh
pnpm install --frozen-lockfile
(cd .bench/reference && pnpm bench --json ../before.json)
pnpm run check
pnpm pack:check
pnpm --dir website build
pnpm bench:check
pnpm bench --compare .bench/before.json --json .bench/after.json
pnpm --package=node@22.24.0 dlx node --expose-gc --import tsx scripts/bench.ts --against .bench/reference --warn-types
pnpm bench:compare --json .bench/peers.json
node bench/column-trials.mjs 100000 6 180
node --import tsx bench/churn.ts 100000 30
node --expose-gc --import tsx bench/collective.ts 100000 180
python3 bench/games/paired.py .bench/reference > .bench/games.jsonl
python3 bench/games/summary.py < .bench/games.jsonl
python3 bench/trace.py .bench/reference 12
node --import tsx bench/column-proof.mjs
pnpm --dir integration/netcode exec ritmo-devtools verify replay/target.ts replay/match.json --engines node,chromium,webkit,firefox
```

The default game ports and oracle are byte-identical to the reference.
Do not rewrite them after looking at their scores. Repeat any future
agent evaluation with new blind pairs and held-out tapes. The current
results establish neither browser throughput nor physical phone, native
or Wasm rankings.
