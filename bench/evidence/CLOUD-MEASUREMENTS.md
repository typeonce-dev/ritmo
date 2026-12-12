# Cloud measurement notes

[Decision and examples](CLOUD-RESULTS.md) · [Ledger](CLOUD.md) · [Raw data](cloud/measurements.tar.gz)

## How to read the numbers

All step durations below are ms. For paired cells, aggregate each process
first, then report the median across six independent processes per side.
Ranges give the minimum and maximum paired ratios, with lower favoring the
candidate. Under independent continuous sampling the full six-pair range
covers the population median with 96.875% probability. VM load and timer
quantization limit that interpretation. Keep maxima and sum misses over
all trials. Require a greater than 20% improvement at both median and p95,
paired uncertainty excluding parity, and no material tail, cold-start,
allocation or retention regression. These criteria apply per workload.
Neither repeated frames nor tapes count as distinct implementations.

## Same source against the starting PR

| Case | PR median / p95 | New median / p95 | New p99 / worst | Paired median ratio [range] | Paired p95 ratio [range] |
|---|---:|---:|---:|---:|---:|
| Node 100k inline | 3.082 / 3.834 | .837 / 1.074 | 1.681 / 58.78 | .274 [.250, .304] | .278 [.218, .340] |
| Node 100k shared function | .761 / .957 | .779 / 1.049 | 1.331 / 4.66 | 1.035 [.943, 1.102] | 1.110 [.893, 1.313] |
| Node 100k scaled | .314 / .448 | .282 / .414 | .573 / 3.17 | .904 [.827, 1.048] | .976 [.765, 1.183] |
| Node 1M scaled | 8.632 / 11.576 | 5.583 / 6.829 | 9.720 / 83.17 | .666 [.504, .811] | .627 [.311, .706] |
| Chromium 100k inline | 2.100 / 2.600 | .500 / .800 | 1.150 / 46.50 | .238 [.227, .238] | .302 [.226, .346] |

Node used 360 measured steps per process, Chromium 1,200 in the minified
two-query fixture. The callback change addresses distinct call sites.
A shared callback was already fast. Neither shared nor scaled 100k
shows a decisive change. Node inline cut the median by 2.236 ms per
pair and 60 / 120 Hz misses from 5 / 14 to 2 / 3. At 1M the median
paired saving was 2.784 ms. Misses fell from 64 / 1,368 to 9 / 57 across
2,160 steps. The median setup dropped from 1,151 to 1,051 ms but individual
setup ratios ranged .61–2.56. The separate controls below show different
miss counts for the same production code. Neither run defines capacity.

In Chromium the inline fixture grew from 165,934 to 167,598 bytes.
One Vite build each took 96 and 59 ms in fixed order. Misses fell from
20 / 45 to 3 / 3. Game setup took 114.6 → 118.7 ms. Browser launch through
script injection rose from 288 to 369 ms. This cold observation matters
even though it includes process startup.

A second six-pair Chromium run confirmed 2.10 → .50 median, 2.50 → .65
p95 and 66.8 → 35.4 worst. Startup was 283 → 296 ms this time and game
setup 114 → 133 ms. Cold costs varied and the evidence for an overall
browser win is weaker than for warmed updates. Thirteen local Playwright
and keyboard tests passed with the Chromium preload.

## Ordinary movers and capacity

Six fresh pairs × 360 steps at 100k. These broad paths still miss the
1 / 1.5 ms numeric target or leave significant object costs.

| Case | PR median / p95 | Current median / p95 | Current p99 / worst | Paired median ratio [range] | Misses 60 / 120 Hz, PR → current |
|---|---:|---:|---:|---:|---:|
| Numeric each | 2.750 / 3.767 | 2.533 / 3.160 | 5.996 / 159.72 | .919 [.890, .965] | 17 / 36 → 11 / 25 |
| Object each | 7.176 / 13.757 | 7.071 / 14.836 | 29.777 / 252.29 | 1.066 [.902, 1.259] | 54 / 624 → 95 / 885 |
| Object transform | 5.308 / 10.852 | 5.382 / 10.555 | 21.416 / 262.77 | 1.005 [.893, 1.223] | 45 / 393 → 42 / 404 |

Object each paired p95 delta +1.651 ms [−1.641, +8.513], ratio 1.112
[.900, 1.690]. Median process peak RSS grew from 343 to 390 MiB.
Individual outliers and deadline misses matter even with wide intervals.
Object transform produced the worst current step here. No object speedup.

The exploratory 91-cell sweep completed without errors. A population
passes if **every** 20-step window p95 is within the budget, fails if
**all** exceed it and is mixed otherwise. One short trial per cell, then
120 steps per additional size above one million, stopping at the first
sustained 60 Hz failure. Highest pass / first failure in thousands of
actors below. A dash means no sustained failure observed.

| Mode | 60 Hz | 120 Hz |
|---|---:|---:|
| Numeric each | 250 / 1000 | 100 / 500 |
| Inline | 500 / — | 250 / 1000 |
| Shared callback | 500 / — | 500 / 1000 |
| Scaled add | 1500 / 2250 | 1000 / 1125 |
| Object each or transform | 10 / 250 | 10 / 100 |
| bitECS numeric or direct | 1000 / — | 1000 / — |

Only two of six longer 1M scaled trials against the controls passed every
120 Hz window. At 1.75M and 2M the 60 Hz result was mixed. At 2.25M,
median / p95 18.51 / 42.64, worst 182.17, 116 / 120 late at 60 Hz, peak
1,909 MiB. Different seeds, workloads and devices can move these bounds.

The unchanged 180-frame paired runner gave 2.501 / 3.086 ms numeric and
7.052 / 13.980 object median / p95. Paired object p95 ratio vs PR 1.062
[.445, 1.164]. Matched numeric / object medians were .219 / 1.784 bitECS,
1.544 / 3.122 Koota 0.6.6 and .923 / 2.529 Miniplex 2.0.0. Direct numeric
was .139. This includes neither hidden history on the controls nor an
assumption that changing object identity is free.

At 100k, the same runner checked all 24 structural cells (1, 511, 512,
513, 1,000, 4,096 edits × four positions). Six pairs of 60 steps per cell.
For 1k edits front / spread / tail medians .563 / .748 / .538 all met the
1.5 / 2.5 / .6 budgets. P95 .852 / .953 / .709. Random median / p95
1.133 / 1.702, worst 19.48. Worst across the 24 cells was 71.75 ms for
513 spread edits. Median ratios vs PR .898 / .871 / .933 / 1.063
respectively. No across-the-board 20% win.

A controlled ablation removed only the full-word reference commit loop.
With the general path as base in experiments/commit-general.out, its
median relative to production was .997 [.972, 1.360], p95 .980 [.861,
1.228], 642 vs 585 late steps at 120 Hz, median process peak 353 vs
398 MiB. The corresponding six-pair game run (candidate experimental)
gave .990, 1.003, 1.010 median ratios for Arena, Catch, Crowd. This
does not establish a timing cause. The higher process peak remains a risk.

## Long numeric runs against controls

At 100k, six trials of 1,200 frames per mode. At 1M, six trials of 360.
Each of three randomized orders ran once forward and once in reverse.
All runs checked finite coordinate updates. Setup excludes process launch.
Peak is the largest process high-water mark across the six runs in MiB.

| Population and mode | Setup | Median | p95 | p99 | Worst | Misses 60 / 120 Hz | Peak |
|---|---:|---:|---:|---:|---:|---:|---:|
| 100k inline | 121.8 | .824 | 1.010 | 1.281 | 147.01 | 6 / 7 | 200 |
| 100k scaled | 162.1 | .281 | .385 | .548 | 4.99 | 0 / 0 | 189 |
| 100k bitECS | 75.2 | .231 | .317 | .444 | 38.93 | 4 / 5 | 133 |
| 100k direct | 4.9 | .070 | .155 | .228 | 2.50 | 0 / 0 | 71 |
| 1M scaled | 1268.8 | 5.587 | 6.740 | 9.897 | 62.41 | 10 / 126 | 959 |
| 1M bitECS | 1092.5 | 2.519 | 3.302 | 4.910 | 121.70 | 6 / 6 | 502 |
| 1M direct | 27.9 | 1.813 | 2.309 | 4.218 | 121.44 | 4 / 9 | 98 |

100k scaled's paired median ratio was 1.212 [1.103, 1.365] vs bitECS
and 4.002 [3.567, 4.460] vs direct. At 1M, 2.227 [2.098, 2.900] and
3.110 [3.041, 3.937]. The ratios compare within trials. A ratio of
the displayed process medians can differ. Direct's short trial median
was about double its long trial median. Frame count and warmup matter.

In a separate 100k inline memory fixture with history 0 / 1 / 4 / 16,
retained heap was 26.33 / 25.32 / 26.45 / 31.01 MiB, buffers 7.89 /
12.47 / 21.63 / 58.29 MiB and sampled RSS 184 / 295 / 310 / 388 MiB.

## JavaScript competitors

A separate diagnostic ran 108 fresh processes (six per cell, 180 measured
frames each at 100k). See [optional installs](CONTINUATION.md). Each row
uses the same two axes, 64-bit coordinates or fresh replacement objects.
PIECS uses external arrays. These stacks differ in how much history,
ordering and access checking they provide. Trials were shuffled, without
guaranteed balanced order in this diagnostic. Use these to locate costs.
No competitor sweep is supported.

| Stack | Numeric median / p95 | Object median / p95 | Setup numeric / object |
|---|---:|---:|---:|
| Ritmo each | 2.594 / 3.360 | 7.206 / 13.414 | 116.5 / 95.7 |
| bitECS 0.4.0 | .219 / .299 | 1.811 / 4.651 | 82.5 / 81.7 |
| Wolf ECS 2.1.3 | .261 / .356 | 1.349 / 7.317 | 27.1 / 35.0 |
| PIECS 0.4.0 | .267 / .386 | 1.477 / 9.039 | 14.7 / 26.8 |
| Becsy 0.16.1 | 4.741 / 5.849 | 4.648 / 8.466 | 74.2 / 93.0 |

Paired numeric median vs bitECS 11.83× [11.31, 12.43], object vs Wolf
5.34× [4.61, 6.16]. Wolf had the lowest replacement median, bitECS the
lowest p95. In separate storage controls, aligned / fragmented median
was .201 / .440 for vectors, .236 / .488 with column copies, 1.149 /
1.882 through record addresses and 1.722 / 2.950 with journaling. The
controls isolate indirection and history without implementing a full ECS.

In the unchanged community harness, the ratio vs the fastest other
measured stack (bitECS here) was .399 for entity cycle, .523 for add/remove,
5.49 for packed five, 6.09 for simple iteration, 1.98 for fragmented
iteration and 15.22 for move. This is an unranked reproduction, including
the original overflow and equal-work limitations. The unchanged 100k
column runner (six × 180) gave .842 / 1.121 inline, .767 / .989 shared,
.291 / .402 scaled, .216 / .280 bitECS and .139 / .184 direct. Object
transform was 5.654 / 11.265 vs 1.874 / 4.869 for bitECS replacement.

## Original games on Node

The frozen oracle accepted all 288 rows across five original pairs and
the tuned controls. Each program has six 1,200-step tapes after 120
warmup steps. Every original Ritmo port was slower at median than its
direct and tuned controls. No ties or invalid ports. Independent direct
builds beat the separately authored tuned control in Crowd.

| Game | Wins | Ritmo median range | Direct median range | Tuned median | Worst Ritmo p95 / p99 | Max | Misses 60 / 120 Hz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Catch | 0/5 | .00207–.00295 | .00023–.00024 | .00013 | .00845 / .02947 | 2.856 | 0 / 0 |
| Crowd | 0/5 | .14388–.18221 | .01495–.01605 | .03637 | .43478 / .94507 | 22.752 | 4 / 5 |
| Arena | 0/5 | .02384–.03313 | .00233–.01452 | .00166 | .09521 / .15521 | 3.985 | 0 / 0 |

The largest paired slowdown vs direct was Catch 2 by ratio (12.04×) and
Crowd 2 by time (+.16616 ms). Against tuned, Catch 2 had the highest
ratio (21.83×) and Crowd 2 the largest deficit (+.14584 ms). Median
setup across ports was 7.25 / 3.69 / 1.27 ms for Ritmo and .085 / .260 /
.063 for direct in table order. Ratios at sub-microsecond resolution
are sensitive to overhead.

Against the starting PR, Arena 1–5 had paired median ratios of .777, .853,
.906, .776 and .858. All five p95 ratio ranges contained parity. Typical
rewinds took .019–.022 ms with a 3.00 ms outlier. Crowd's median ratios
were .962–.992, but worst step rose from 6.37 to 22.75 ms. The largest
median regressions were Catch 3 by paired ratio (1.138×, range .708–2.005)
and Catch 2 by difference of medians (+.000601 ms). An earlier run on
2b656d65 reached 57.21 ms for one Arena step. No reliable whole-game
win follows from these runs.

## Fresh docs-only builds on Node

[Ten standalone submissions](../blind/README.md) came from different
contexts of the same model family, with the same time, compile and smoke
budgets. The packed core, public declarations and shipped material were
available to the Ritmo authors. No internal sources, oracle, cross-port
code or performance tuning feedback. All ten compiled under strict TS and
all 180 rows passed the original oracle. This is a second track, with no
new tuned controls.

| Game | Wins | Paired median ratios, submissions 1 through 5 | Worst Ritmo p95 / p99 | Max | Misses 60 / 120 Hz |
|---|---:|---|---:|---:|---:|
| Catch | 0/5 | 11.13, 14.51, 10.88, 19.07, 9.61 | .00823 / .03056 | 2.37 | 0 / 0 |
| Crowd | 0/5 | 9.67, 3.74, 5.11, 13.84, 4.87 | .29390 / .60161 | 14.36 | 0 / 1 |
| Arena | 0/5 | 4.66, 2.62, .946, 9.74, 4.29 | .07095 / .14687 | 1.68 | 0 / 0 |

Catch 4 lost by the highest ratio (19.07×). Crowd 4 lost the most time
(+.1526 ms). Arena 3 was inconclusive, with ratios .946 [.794, 1.092]
at median and .644 [.496, .977] at p95. Setup cost 1.060 vs .047 ms.
Another six pairs of processes with those same two programs confirmed
the uncertainty (.920 [.762, 1.077] at median, .721 [.144, .945] at
p95). An earlier build had .807 [.755, 1.020] at median. The other 14
were slower. No invalid or missing Node pairs.

## Presented games

Six fresh Chromium 156.0.8078.79 processes ran original pair 1 on six
seeds, reversing order in three trials. Each port had 60 warmup and
1,200 measured frames per game, 43,200 measured frames overall. Visible
headless pages, 1100×720 viewport, 1024×576 canvas. End scores and all
ordered rows passed the independent oracle. Lit actor pixels matched.
Every build emitted the same 186,342 bytes of JS chunks across all ports
including shared code (median build 130 ms). This is build output, not
the transfer size for one port.

| Game | Simulation p95 / p99 | Extraction p95 | Draw p95 | CPU total median / p95 / p99 | Direct total median / p95 / p99 | Worst CPU | CPU misses 60 / 120 Hz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Catch | .1 / .3 | .1 | .2 | .1 / .25 / .65 | .1 / .2 / .4 | 16.1 | 0 / 4 |
| Crowd | .4 / .7 | .2 | .6 | .7 / 1.1 / 1.85 | .5 / .7 / 1.25 | 13.5 | 0 / 6 |
| Arena | .2 / .4 | .1 | .3 | .3 / .4 / .8 | .2 / .3 / .5 | 15.7 | 0 / 2 |

CPU includes submission through the last canvas call. Arena simulation
p95 was .4 on wrong-input/rewind frames and .3 on every 30th scoring
frame. These events can overlap. Median setup was 10.1 / 19.4 / 15.05 ms
for Ritmo vs .25 / 1 / 1.5 direct. A coarse clock rounds some direct
medians to zero. No ratio in those cases. Catch tied at median resolution,
Crowd and Arena lost. **0/1 per game** with four original pairs missing
from long runs. No fresh or tuned browser ranking.

Median animation-frame interval was 16.7 ms on both sides. At this
resolution 16.7 exceeds 1000/60 even at vsync. Observed intervals over
25 ms numbered 29 / 4 / 4 for Ritmo and 14 / 3 / 4 direct. Worst 50.1 ms
in Crowd vs 33.4 direct. These intervals cannot establish GPU throughput,
phone performance or 120 Hz presentation. No native or Wasm ranking.

All 33 shorter combinations (120 frames × eleven original or tuned builds
× three games) passed in Chromium. Playwright downloads failed with HTTP
403, including separate retries. The local runs used Debian Chromium via
[the preload](../system-chromium.mjs). GitHub's multi-engine determinism
job passed. Local Firefox and WebKit throughput, physical devices and the
private game remain unmeasured.

Both clean local column-proof attempts matched all Chromium values, IDs
and rewinds before exiting 1 at the missing Firefox executable. A separate
600-tick netcode replay compared Node and Chromium on every tick. The
GitHub job installs pinned Chromium, WebKit and Firefox, checks replay,
the minified column proof, demos and short presentation smoke runs.

## Public race and persistence

These runs used 2b656d65, before the identity transition optimization.
No private game checkout was supplied. A new headless public fixture
checks all distances, speeds, lanes, lap events and order on every step
against an independent integer model. Each of six process pairs per size
restores a JSON save from the opposite revision on the second side.
The direction reverses across pairs. All 24 processes matched the saves,
44 periodic digests per process, 60 steps after loading and the results of
wrong-input branches followed by rewind. The 1,200 measured steps per
trial include a checkpoint. Timing of view extraction, digest and the
speculative step plus rewind is separate.

| Cars | PR median / p95 | Current median / p95 | View p95 | Speculative work p95 | Digest p95 | Worst current step |
|---|---:|---:|---:|---:|---:|---:|
| 1 | .00856 / .03689 | .00736 / .03132 | .00339 | 1.037 | .098 | 5.44 |
| 6 | .00961 / .03433 | .00803 / .03579 | .00394 | 1.062 | .162 | 32.02 |

No significant race win. The six-car worst step was 2.37 ms on the
reference. These results do not predict a specific private game or device.

Six isolated 10k-row canonical hashing runs returned the same
`57fcf0f0a7e6aa34` digest. Median 5.75 → 3.24 ms and p95 9.76 → 5.24.
The differential also checks 10,000 generated values per run. Full
persistence remains expensive. In a separate unranked 300-tick check
with a 461,003-byte save every 30th tick, median snapshot, stringify,
parse, restore and checksum took 1.31, 2.00, 2.86, 5.46 and 5.02 ms.
The 10 periodic checksums reached 15.63 ms and restore reached 18.44 ms.
Two replays per save agreed. This is not a per-frame persistence budget.

The owned field and pool fixture passed its intermediate step budget in
one run (.337 median, .893 p95, .140 p95 extraction). A retained field
stayed valid through updates. Field storage allocated 308.8 MB cumulatively
and reused 138 buffers. Snapshot and checksum took 6.80 and 26.54 ms.
Keep targetable actors individually identifiable.

The final 300-frame field check gave .336 / 1.130, missing the 1 ms p95
budget. Six extended 1,200-frame runs gave .330 / .652 / 1.085 median /
p95 / p99, worst 36.18 ms and 3 / 3 late steps at 60 / 120 Hz. Each
extended run met the intermediate target (p95 range .585–.695). Extraction
p95 .142, snapshot 6.24 and checksum 20.77 median. Each run allocated
1.173 GB cumulatively for fields with 588 reuses. The field and pool are
collective. None of the entity benchmarks use them to collapse actors.

## Where the memory goes

The [heap census](../heap-census.mjs) counts V8 shallow sizes from the
complete public numeric fixture after 60 warmup and 60 measured updates.
A forced collection, an increased heap ceiling and the snapshot disturb
timing. Memory samples precede snapshot creation. Both builds verified
all coordinates again after capture. The first detector overcounted by
one at 10k. The final one follows entries of the published selection.

| 1M movers, four components | PR bytes | Current bytes |
|---|---:|---:|
| 1,000,000 entity records | 72,000,000 | 72,000,000 |
| One ordered query backing array | 10,433,688 | 10,433,688 |
| 15,628 page objects | 2,750,528 | 2,750,528 |
| Value marker array elements | 45,008,640 | 45,008,640 |
| Undo reference array elements | 22,504,320 | 0 |
| Current + undo numeric backing stores | 48,009,216 | 48,103,424 |
| Added ticks | 32,006,144 | 32,006,144 |
| ArrayBuffer headers reached through pages | 5,251,104 | 3,077,088 |

The four columns leave 768 unoccupied slots. Current and undo views swap,
so their unique backing stores are combined. Grouping reduced their count
from 23,442 to 796. Heap used after collection fell 180.15 → 156.39 MiB.
Buffer bytes grew 76.51 → 76.60 MiB. Process RSS barely changed (844.61
→ 843.71 MiB, setup peak 879.01 → 876.09). Counts exclude several smaller
indexes, metadata and loader costs. External includes ArrayBuffers. Never
sum heap, external, buffers and RSS.

The tradeoff is visible when pages empty unevenly. With one survivor per
8,192 of 262,144, an earlier run retained 4.64 MB of buffers vs .78 MB
ungrouped. Eager trimming can invalidate cached views and copy nearly every
page at once. No such trimming ships. Under a fixed two-mark window at
50k, retaining 128 handles formerly kept 104,265,123 buffer bytes alive.
Detaching released marks reduced this to 3,791,195. The handles themselves
remain allocated while callers hold them. In a separate six-pair experiment,
sharing numeric checkpoint markers at depth 16 cut retained heap 55.93 →
30.99 MiB at 100k. Buffers stayed at 58.29 MiB.

The census suggested copying fixed-length marker templates to avoid array
growth. This cut marker elements to 32,256,192 bytes and heap to 144.37 MiB,
but total RSS was 858.63 MiB. Six paired trials found a numeric each p95
ratio of 1.255 and an Arena 2 median ratio of 1.174 [1.037, 1.355].
Rejected. In experiments/template.out, base is the experimental revision.
In template-games.out the candidate is experimental.

On the final runtime, the separate default-heap 1M memory fixture peaked
at 869.25 MiB during setup. After 180 steps and forced collection it held
154.31 MiB heap, 76.61 MiB buffers and 839.47 MiB RSS. Holding 8 / 640 /
1,280 handles at 50k retained 3,446,171 buffer bytes each. A 100,000-frame
256-live-entity run with four checkpoints retained 103.86 / 106.94 /
107.77 MB RSS at frames 10k / 50k / 100k. Heap rose 13.90 → 14.99 MB
including the growing sample log. Worst step 18.74 ms, 1 / 9 late at
60 / 120 Hz. Sparse rewind returned buffers to 218,523 bytes, the exact
empty sample. This supports bounded storage for these workloads only.

## Type and package checks

The Node 22.24.0 archive passed 2,029 tests with 23 skipped, 1,276 type
tests with 2,204 assertions across two compiler targets, 201 examples
with 21 excluded by the repository runner, the breaking fixture and
package checks. The CI-style comparison used a clean main archive with
the CI harness. Top-down .258 → .199 per 60 updates and 302.2 → 138.8 KiB.
Mixed frame .515 → .543 and 436.8 → 389.9 KiB. Type counts vs main +1.0%
and instantiations +1.0%. That comparison passed. TypeScript 7.0.2
reported 1,087,422 instantiations vs 1,087,292 on the starting PR.

The [editor probe](../editor.mjs) used TypeScript 6.0.3 on the same stress
schedule, three incremental literal edits per fresh process, six processes
per revision. No UI or filesystem watcher involved. Median first semantic
diagnostics took 3,171 → 3,125 ms, post-edit diagnostics 2,350 → 2,293,
hover 7.55 → 8.39 and completion 8.29 → 9.30. Paired edit ratio 1.008
[.916, 1.060], hover 1.215 [.900, 2.316] and completion 1.273 [.359,
3.077]. RSS 860 → 868 MiB. No reliable improvement. No public constraint
or inferred schedule change. The TS7 trace before the final runtime fixes
recorded 1.357 s checking and 165,908 KiB in a single pass.

Node 24.22.3 matched the Node 22 test counts and passed build, site
and pack on d75620c9. The packed consumer ran outside the workspace
and checked both TypeScript versions with skipLibCheck disabled, Node,
the published CLI tools, lint plugin and internal export boundaries.
The packed blind games and the separate cross-version race tests cover
different contracts. See the [fresh build instructions](../blind/README.md).

All 36 isolated compiler diagnostics passed. The 48 normal/debug trace
rows (24 seeds, 128 operations each) compared against the frozen PR
and matched earlier runs byte for byte. The original game sources,
briefs, direct code, oracles, paired and trace runners and mover fixture
remain byte-identical to the starting PR.

## Gate history

The historical gate compares normalized scores with a checked-in
baseline and 25% runtime tolerance. It is **not consistently green**.
Neither the baseline nor any tolerance changed.

| Revision | Top-down | Machine update | Full gate |
|---|---:|---:|---|
| Starting PR, first run | +38.4% | +46.9% | Failed |
| Starting PR, clean repeat | +27.5% | +26.2% | Failed |
| 771341fe | within limit | +31.1% | Failed |
| 06e65af5, first repeat | −5.5% | +25.1% | Failed |
| 06e65af5, second repeat | +4.9% | +24.4% | Passed |

An isolated machine retry at 771341fe passed at +18.9%. The earlier
top-down failure on 2b656d65 (+30.7%, focused retry +26%) preceded the
transition fix. Keep both failures and retries. GitHub's performance job
compares critical timing and all tracked allocations against main, so it
can pass when the historical gate fails. The broader 20% paired win test
is separate again.

Both final Node 24 comparisons passed. The fixed JSON reference gave
.538 ms and 404,000 allocated bytes for 50 systems over 5k entities.
Largest raw median increases among 43 common rows were descendants of
100 roots by ratio (.101 → .172, +70.7%) and the 10k JSON round trip
by elapsed time (19.325 → 22.303, +2.977 ms). The calibrated relation
score moved only +1.5%. Largest allocation increase was 8,297 bytes
on a batch spawning 10k (+.10%). This comparison is a single suite
run. It does not satisfy the paired uncertainty requirement.

The alternating comparison against the actual starting PR gave .266 →
.179 for top-down, .483 → .471 mixed, 2.526 → 2.311 for rollback of
eight ticks at 5k, .090 → .085 per two-peer rollback frame, .191 →
.202 for syncing 1k changed of 10k and .247 → .251 for interpolating
10k. The benchmark harness gates critical times and all allocations.
It does not certify every timing row or a peer ranking.

[Isolated repeats](../isolated-cases.py) kept the original cases and
balanced six fresh process pairs per cell. Descendants median .101 → .095,
ratio 1.013 [.571, 1.054], p95 ratio .966 [.697, 1.123]. JSON 17.410 →
16.917, ratio .983 [.940, 1.004], p95 .904 [.750, 1.097]. Machine update
3.921 → 4.020, ratio 1.028 [.978, 1.047], p95 1.100 [.985, 1.290].
No stable explanation for the largest single-run losses. The first
summary rejected an omitted frame-count field. Raw data remains under
cutover/isolated.out. The corrected full repeat is isolated-fixed.out.

## What the profiles ruled out

* In the original top-down integration, the transition marker accounted
  for 408 of 2,935 CPU samples. Identity-only batches now skip the sort.
  With tracing, mixed requests or a condition on the source state, the
  original application path still runs. On 771341fe the marker accounted
  for 62 of 2,338 samples. Six pairs of 1,200 windows of 60 updates each
  gave .251 → .177 median (paired ratio .711 [.699, .725]) and .451 →
  .320 p95 (.693 [.496, 1.761]). Worst 4.15 → 14.18 ms. No tail win.
* In machine/update-10k, the loader's generated name helper took 4,247 of
  11,477 samples. [Compiling just the caller](../machine-caller.mjs)
  with esbuild name preservation on vs off gave medians 4.020 vs .607
  and p95 4.822 vs .814 (six pairs × 500). This changes the benchmarked
  caller, so neither variant counts as a gate result. Three disposable
  object construction variants gained under 8% and risked changing
  setter behavior. The gate still exercises the original caller.
* For 100k replacement objects, GC logs including setup and checking
  recorded 2.74 vs 2.75 GB across the run and 79.9 vs 98.7 ms of pauses
  (PR vs 2b656d65). Fresh equal objects still have distinct identities.
  Erasing those allocations or flattening accessors would change behavior.
  The Node optimization traces recorded 21 deoptimizations each for
  ordinary numeric and inline runs. The Chromium trace across both builds
  recorded 74 deoptimizations and 43 scavenges. These include setup.
* The most promising rejected approach rebuilt universal query membership
  by scanning physical pages. Two variants saved 14–16% at Crowd's median,
  short of the noise criterion, and one worsened p99. Physical order also
  needs a proof after reuse. Retained ordered publication instead. Direct
  page indexing raised numeric each from 2.651 to 3.604. Eager dense undo
  yielded 2.540 vs 2.575 and worsened p95. Four-way unrolling regressed
  million-row p99 from 8.73 to 18.94. The accepted grouped storage
  experiment is recorded as **base** in final/slab.out. Later comparisons
  use the PR as base.
* The sparse exchange control (6ebbbeb4, 4,099 actors, six processes per
  cell × 1,200 steps) checked changing finite values, distinct swaps
  and equal writes independently. Advance / swap / equal medians were
  .00463 / .00676 / .00681 for Ritmo, .00153 / .00158 / .00164 for
  bitECS and .00050 / .00058 / .00051 for direct. Koota and Miniplex
  beat Ritmo in all three. Equal writes are a control. Overflow and
  equal-value community results cannot establish a movement win.
* Two exploratory held-out processes per cell on 2b656d65 gave scaled
  medians .327 at 125,003 and 4.158 at 750k. Inline rose from 1.086 to
  8.272, missing 120 Hz on 154 of 360 steps at 750k.

A [separate CPU sample](../game-profile.mjs) on 06e65af5 ran pair 2 for
6,000 Crowd, 300,000 Catch and 30,000 Arena updates. Final scores and
ordered rows matched the independent model on both sides. In Crowd,
the game callback took 2,040 self hits, the data getter 575, destruction
480 and the ordered merge 349. Arena's game callback took 2,464, preserving
pages 536 and the getter 519. The direct Crowd loop took 877 hits and
had no schedule, query or command machinery. Inlining can charge work
to callers. Counts are diagnostic, not comparisons of elapsed time.

Moving the cached invocation check into the getter on an experimental
branch changed pair 2 median ratios to 1.102 (Catch), .904 (Crowd) and
.853 (Arena). Every p95 range included parity. Crowd p99 worsened
18.7%. Rejected. See experiments/bind.patch and bind-report.out.
