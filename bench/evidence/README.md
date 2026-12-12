# Ordered world experiments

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
