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
