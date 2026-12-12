# Ordered world scorecard

**[Follow-up on Apple M1](COLUMNS.md)** measures the column transform,
command reuse and ordered reader changes after `8c44b77b`. Use those results
for the new API and current local gates. The earlier VM data below describes
the pre-transform branch and preserves its failures for comparison.

## Earlier VM assessment

**Partial. Keep the PR in draft.** The demonstrated correctness fixes and
faster ordered edits are useful. The evidence does not support a speed
sweep, a win for games written from the published API, or a release of
the entire overhaul.

| Question | Verdict |
|---|---|
| Correct on the tested boundaries? | Yes. The known ID, ownership, lifetime and exhaustion regressions have tests. |
| Release ready? | No. Local timing gates still fail. The typed spawn failure requires migration. |
| Fastest JS ECS? | No. Numeric and object movement both lose. No native or Wasm ranking. |
| Beats tuned games? | No, in all three headless specs. |
| Beats at least 80% of independent pairs? | No. Zero of five in each headless spec. Browser speed stays unranked. |

[Setup and rollback](README.md) · [Implementation and reproduction](CONTINUATION.md) ·
[Test map and changed behavior](PROOFS.md) · [Earlier results](FIRST-PASS.md)

## Machine and checks

Base `6b11bbd84b11c93845ae78525b15281db0378808` was still origin/main
at verification. Local data below used Node 24.22.3 on a shared Debian
x86-64 EPYC VM with four CPUs and 32 GiB. All times are milliseconds.
The [GitHub checks](https://github.com/typeonce-dev/ritmo/actions/runs/48939918237)
at `3204d3d2` passed on Node 22 and 24, including package checks, the
alternating comparison against main and the pinned browser job. The
[website job](https://github.com/typeonce-dev/ritmo/actions/runs/48939918242)
also passed.

* Local `pnpm run check` passed 1,274 type checks and 2,002 Vitest tests,
  with 23 skipped. The original baseline needed the cloud proxy option
  for compiler downloads. The independent generated checks verified 13
  positive inferences and 18 named rejections on each of TS 6 and TS 7.
* 12 seeds × 128 steps × two modes matched the unmodified reference at
  every observed boundary. See [trace hashes](second/traces.jsonl).
  Intentional differences have separate focused tests. Upstream aliased
  1 and 4294967297, missed a changed reader at 2147483648 and allowed
  invalid retained access. Large restore checks cover 100k, 125k and 150k.
* `pnpm pack:check` built and installed nine tarballs together outside
  the workspace, checked public imports under TS 6 and 7, ran the consumer
  and tools, and verified private modules stayed hidden.
* The separate local Node 24 before-file comparison failed
  `query/rows-10k` (+32.2% normalized time). The committed-baseline check
  failed top-down (+33.7%), machine updates (+35.4%), sparse changed
  readers (+26.5%) and two-peer rollback (+32.3%). No allocation or type
  thresholds failed. Some smaller allocation counts increased, including
  the 10k read query from 510 bytes to 1.3 KiB. See [both logs](second/gates.txt)
  and [all samples](second/runtime.json). No thresholds or baselines changed.
* In that run the 5k-entity, 50-system frame took 0.511 median and
  428.5 KiB per update. The top-down case took 0.278 per **60 updates**
  and 289.4 KiB per batch. Rotation of 256 entities took 0.089 and
  194.8 KiB. These figures exclude the screen.

## Changing finite movers and edits

Six fresh-process trials at `bc6e5db9`, 100,000 individually addressable
actors. Each number is the median of the process medians. The paired ratio
uses the median of the six candidate / control ratios. Its range describes
trial uncertainty on this shared machine. See [full ratios](second/paired.txt)
and [raw frames](second/paired.jsonl.gz).

| Layout | Main | Ritmo | Ritmo p95 / p99 | bitECS | Koota | Miniplex | Ritmo / bitECS (range) |
|---|---:|---:|---:|---:|---:|---:|---:|
| Float64 numbers | 2.733 | 2.749 | 3.420 / 5.178 | 0.218 | 0.835 | 0.890 | 12.56 (12.17–12.87) |
| Replacement objects | 6.778 | 6.475 | 12.521 / 21.905 | 1.632 | 2.969 | 2.262 | 4.08 (3.19–4.36) |

The four-array direct loop took 0.139. The object gap to bitECS was
4.844. Neither movement path shows a clear gain over main. Numeric
movement misses the 1.0 / 1.5 checkpoints. The worst observed Ritmo
samples were 72.0 numeric and 49.3 object. No causal attribution to GC
or host scheduling is possible from elapsed time alone.

| Edits | Front main → PR | Spread | Tail | Random |
|---:|---:|---:|---:|---:|
| 1 | 0.643 → 0.642 | 0.634 → 0.634 | 0.592 → 0.618 | 0.620 → 0.623 |
| 511 | 5.570 → 0.563 | 3.308 → 0.702 | 1.725 → 0.505 | 3.156 → 0.796 |
| 512 | 5.489 → 0.547 | 3.243 → 0.731 | 1.803 → 0.496 | 3.410 → 0.804 |
| 513 | 2.996 → 0.525 | 3.146 → 0.675 | 2.847 → 0.497 | 3.032 → 0.789 |
| 1000 | 3.029 → 0.607 | 3.376 → 0.850 | 3.079 → 0.581 | 3.550 → 1.110 |
| 4096 | 3.714 → 1.079 | 4.565 → 1.673 | 3.818 → 1.040 | 4.891 → 2.879 |

At 1,000 edits p95 was 0.778 / 1.111 / 0.680 / 1.402 in table order.
The strongest absolute gain was 5.007 at 511 front edits. The largest
median increase was 0.026 at one tail edit, inside noise. One spread edit
had a 28.98 worst frame. A passing median cannot certify tail behavior.

### Size limits

[Exploratory sweep](second/scale.jsonl.gz) from 12 through 1M entities.
Each cell shows highest pass / first sustained failure. All three 20-step
windows must agree at p95. A dash means no sustained failure up to 1M.
A pass above an ambiguous size cannot certify all smaller sizes.

| Library and layout | 60 Hz | 120 Hz |
|---|---:|---:|
| Ritmo number | 250k / 500k | 10k / 250k |
| Ritmo object | 10k / 100k | 10k / 100k |
| bitECS number | 1M / — | 1M / — |
| bitECS object | 100k / 500k | 100k / 250k |
| Koota number | 500k / 1M | 250k / 500k |
| Koota object | 100k / 500k | 10k / 250k |
| Miniplex number | 500k / 1M | 500k / 1M |
| Miniplex object | 10k / 250k | 10k / 100k |
| Direct arrays | 1M / — | 1M / — |

All 63 cells completed and passed the arithmetic oracle. The 100k numeric
Ritmo case had mixed windows at both refresh rates. The one-million medians
were 39.13 numeric and 102.67 object. This is simulation work alone.

## Game outcomes

The original ten builds at `7a9a09e7` each finished the three games and
matched the functional oracle. Two direct builds needed index assertions
for the repo's strict types and two Ritmo builds needed dropped-result lint
fixes. [Provenance and original trials](README.md#independent-builds).
Keep build hygiene separate from the behavioral score.

The [balanced rerun](second/game-pairs.jsonl.gz) at `3204d3d2` used
the adjusted builds, six tapes per port, upstream and candidate runtimes,
ordinary direct ports and a separate tuned port. All **288/288** game
runs passed. Step timing includes the required digest every 30 Arena
ticks. Validation, detached state reads and rewinds are outside step
time. The [summary](second/game-summary.jsonl) includes paired median,
p95 and p99 ratios with their full trial ranges, setup and sampled RSS.

| Game | Ritmo wins | PR / direct, paired median range | PR / main | PR / tuned | Highest PR p95 / p99 | Worst PR step | Over 120 Hz / 60 Hz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Catch | 0/5 | 9.04–10.99 | 1.27–1.61 | 18.79–21.57 | 0.007 / 0.031 | 1.819 | 0 / 0 |
| Crowd | 0/5 | 10.22–12.20 | 0.80–0.91 | 4.27–5.51 | 0.354 / 0.594 | 10.629 | 2 / 0 |
| Arena | 0/5 | 2.58–12.38 | 0.89–1.13 | 16.46–22.86 | 0.102 / 0.175 | 9.661 | 4 / 0 |

Counts use 36,000 Ritmo steps per game. The largest paired difference
between process-median summaries was 0.182 in Crowd. Arena rewind medians
were 0.020–0.023 with a 1.180 maximum. Tuned medians were 0.000121,
0.036310 and 0.001667. Ordinary direct Crowd ports beat the tuned one.
Catch approaches timer overhead. Five pairs per game give a two-sided
exact 95% interval of 0–52.2% for zero wins under independent sampling.
The same agents worked on all three games and shared a model family.
Neither pooling games nor counting ticks can raise the denominator.

### Presented frames

All 33 ports × game combinations passed the production Chromium smoke
run at `650979b6` (headless Debian Chromium 156.0.8078.79, 1100×720,
seed 41717, 60 warmups and 120 frames). The shared minified Vite build
took 130 ms and emitted 181,398 bytes of JS across every port including
a 161,313-byte shared schema chunk. This measures the shared test build,
not a tree-shaken single game. [Raw frames](second/presented.jsonl.gz).

| Game | Ritmo CPU median / p95 | Direct | Tuned | Longest Ritmo callback gap |
|---|---:|---:|---:|---:|
| Catch | 0.10 / 0.60 | 0.10 / 0.30 | 0.10 / 0.60 | 83.3 |
| Crowd | 0.70 / 1.70 | 0.50 / 0.90 | 0.60 / 2.00 | 33.5 |
| Arena | 0.30 / 1.00 | 0.20 / 0.40 | 0.20 / 0.30 | 100.0 |

CPU submission includes simulation, extraction and drawing. The table
pools five builds per ordinary stack for descriptive timing only. Timer
resolution, shared machine load, headless scheduling and uncontrolled GPU
acceleration rule out ranking. The [demo checks](second/demos.jsonl)
exercised top-down, netcode and rollback canvases. GitHub ran the pinned
Chromium, Firefox and WebKit checks, including replay separately from
actual game rendering. Local pinned downloads were denied with HTTP 403.
Physical phone, desktop GPU and input-to-photon latency remain unverified.

## Persistence, reuse and memory

For 10k numeric actors with 16 marks and 300 steps the [history trial](second/history.json)
measured 0.337 per step, 0.010 per checkpoint, 8.009 per checksum,
0.960 per snapshot, 1.954 stringify, 2.592 parse, 5.959 restore,
0.112 rewind and 0.410 replay. The save was 461,003 bytes. The worst
checksum was 17.239. Every 30th tick included replica and repeated rewind
checks. A [separate canonical traversal](second/checksum.json) passed
generated mixed values and the golden digest. The timing includes the
game's serialization contract. No digest is reused across custom codecs.

The [turnover run](second/recycle.json.gz) cycled 2.56M entities through
256 live positions with four checkpoints. Collected heap was 11.91 MB
at 1,000 frames and 12.04 MB at 10,000. The final RSS was 129.44 MB.
Median / p95 / max were 0.127 / 0.238 / 9.361. This is consistent with
bounded reuse in that workload. A single tenfold run cannot prove a
plateau for arbitrary fragmented lifetimes.

The [100k collective example](second/collective.json) measured 0.330
median, 1.101 p95, 14.405 worst, 0.048 / 0.123 for extraction, 6.209
snapshot and 35.615 checksum. Explicit collection outside timing allowed
138 field buffer reuses. Total field backing allocations still reached
308.8 MB over 300 frames, plus 4.91 MB for the pool. The field missed
the p95 checkpoint. These publications have one collective identity.
No ECS result substitutes them for independently addressable entities.

## Additional peers and isolated storage costs

A second shuffled 100k run on `3204d3d2` adds WolfECS, PIECS and Becsy.
Six processes per cell, 180 timed steps each. Each adapter checked both
coordinates of every entity at the three boundaries. Times are medians of
process medians and process p95s. The raw order, RSS, JS heap, external
buffers and setup samples are in [controls.jsonl.gz](second/controls.jsonl.gz).
See [the summary](second/controls.jsonl) for paired ratios and tails.

| Library | Numeric median / p95 | Object median / p95 |
|---|---:|---:|
| Ritmo | 2.639 / 3.107 | 6.259 / 12.293 |
| bitECS | 0.215 / 0.273 | 1.659 / 4.484 |
| WolfECS | 0.264 / 0.308 | 1.296 / 9.217 |
| PIECS | 0.267 / 0.322 | 1.315 / 8.770 |
| Becsy | 4.464 / 5.368 | 4.369 / 7.531 |

The fastest numeric median was bitECS. The paired median ratio was 12.10
(range 7.35–12.57), an absolute difference of 2.424 between summaries.
WolfECS led object medians by a 4.963 gap to Ritmo. Its paired ratio was
4.79 (3.76–5.55). bitECS led object p95. Ritmo's numeric median beat
Becsy by 1.825, but its worst frame was slower. The repeated numeric
trial had two steps above 16.67 and three above 8.33 out of 1,080.
Object movement had 17 and 227 respectively. The maxima were 142.18
and 227.24. The repeated results preserve the spikes.

| Diagnostic subset | Aligned | Fragmented |
|---|---:|---:|
| Ordered Uint32 index vector | 0.200 | 0.426 |
| Vector plus whole-column undo copy | 0.235 | 0.464 |
| Ordered JS record references | 1.138 | 1.818 |
| Records plus shared first-write mask and originals | 1.632 | 2.764 |

These controls show why a faster arithmetic expression alone is
insufficient. The full runtime must support aliases, identity, mixed
values, readers and failures. Bulk numeric undo alone left the measured
full tick within noise and was removed. A compact address vector can
only help if the loop can consume it without immediately reconstructing
a record on every access. No such compiler transformation has been
verified for arbitrary systems. No raw buffer access was exposed.

## Community continuity

Original harness, single run on 3204d3d2. The lowest peer median was
bitECS in all six cases. These tests include equal swaps and repeated
doubling. They do not establish correctness for the finite moving scenes.
[Pre-change](peers-before.json) · [Post-change](second/community-final.json)

| Case | Ritmo | Fastest peer | Ratio |
|---|---:|---:|---:|
| packed_5 | 0.03769 | 0.00365 | 10.31 |
| simple_iter | 0.08118 | 0.00505 | 16.07 |
| frag_iter | 0.01748 | 0.00173 | 10.13 |
| entity_cycle | 0.27118 | 0.48020 | 0.56 |
| add_remove | 0.22595 | 0.36060 | 0.63 |
| move | 2.83054 | 0.23035 | 12.29 |

Two observed leads, four losses, zero certified wins. Largest gap +2.600
on move. Largest advantage 0.209 on entity_cycle. The three additional
ports in the corrected trials have no result for the full community matrix.

## Remaining engineering limits

* Bypassing the small-selection binding for Catch varied in both
  directions across four trials. Direct private row reads and a computed
  object literal both alternated between fast and slow processes. The
  trials overlapped validation. Neither experiment was promoted.
  Measure specialized row materialization against the same snapshots with
  stable allocation samples before changing it.
* Crowd still pays for ordered publication, commit and entity lifetime
  checks. The [earlier profile](crowd-profile.json) attributes substantial
  work to storage, query refresh and commands. Direct ports can compact
  survivors in one loop. Evaluate incremental publication with multiple
  paused and active readers before moving the commit boundary.
* Canonical hashing still requires a full codec traversal. Separate
  codec validation from page hashing and test codec failure and replay
  equivalence before reusing any digest.
* No validated shipping transformation for arbitrary user loops, complete
  archetype versus sparse storage crossover, full editor latency study,
  adversarial memory ceiling or exhaustive platform sweep. The builds use
  short deterministic specs. There is no physical target evidence, no
  measured native/Wasm boundary, and no five-pair speed result on each
  browser. The scriptable checks cannot fill those gaps.
