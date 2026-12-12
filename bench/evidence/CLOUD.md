# Cloud continuation

Started 2026-12-12 08:09 UTC, deadline 17:09 UTC. Debian x64, four CPUs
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
