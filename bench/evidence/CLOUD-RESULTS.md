# Cloud performance results

**Keep #258 in draft.** Numeric callback transforms and checkpoint memory
improved. The project still trails direct games and the fastest measured
JS peers. A fast transform is useful only where the update really is
column-wide. The budgets below apply to the simulation on this host.

The reference is the [starting PR](https://github.com/typeonce-dev/ritmo/tree/1423fcf6b6208733ae3154762ac05fa1baff9554).
The [runtime diff](https://github.com/typeonce-dev/ritmo/compare/1423fcf6b6208733ae3154762ac05fa1baff9554...06e65af58d9d5c5faa64361f07e13938ef79ce17)
ends at the final core change. The separate CI control is main
6b11bbd84b11c93845ae78525b15281db0378808. Independent frozen installs,
AMD EPYC 9V74, four-CPU quota, 32 GiB RAM, Debian x64, Node 24.22.3,
pnpm 10.17.1. No absolute comparisons with M1 results. See the
[ledger](CLOUD.md), [manifest](cloud/manifest.json) and
[compressed samples](cloud/measurements.tar.gz). Run
`python3 bench/evidence/verify-cloud.py` from the repository root to check
the digests and regenerate summaries.

## Decision

The numeric update budget is met by transforms. Ordinary per-entity
movement and replacement objects still miss. Every structural edit budget
passed at 1,000 edits. All measured games fit the simulation p95 / p99
targets, with occasional long stalls. **No direct-game or ECS sweep.**

| Same program on this host | PR median → current (ms) | PR p95 → current (ms) |
|---|---:|---:|
| 100k numeric each | 2.750 → 2.533 | 3.767 → 3.160 |
| 100k independent callbacks | 3.082 → .837 | 3.834 → 1.074 |
| 100k independent callbacks in Chromium | 2.100 → .500 | 2.600 → .800 |
| 100k scaled add | .314 → .282 | .448 → .414 |
| 1M scaled add | 8.632 → 5.583 | 11.576 → 6.829 |
| 100k replacement objects | 7.176 → 7.071 | 13.757 → 14.836 |

The first two inline calls below need no migration. On independent axes
the optional scaled form also takes the same arithmetic from 2.533 ms
per entity-loop step to .282 ms in separate six-pair runs. The fastest
Ritmo form still took 1.21× bitECS and 4.00× direct numeric arrays at
100k in longer runs. At 1M, retained heap fell 180 → 156 MiB in the census.
Peak RSS reached 959 MiB in timed runs. Very sparse survivors can retain
4.64 MB of grouped buffers vs .78 MB ungrouped. The worst step in the
360-frame object-transform trials took 262.77 ms.

Node 22 and 24 each passed 2,029 tests with 23 skipped, both package
checks and 1,276 type tests. Builds and the earlier
[GitHub run on the final runtime](https://github.com/typeonce-dev/ritmo/actions/runs/48960532762)
passed. The unchanged historical gate failed one repeat and passed one
on the final runtime. Machine update scored +25.1% then +24.4% against
a 25% tolerance. A single green run is insufficient release evidence.

See [all measurements](CLOUD-MEASUREMENTS.md) for paired ranges, cold costs,
tail losses, the peer table, held-out probes and rejected approaches.
The [ledger](CLOUD.md#reproduce) covers reproduction and rollback.

## What still loses

| Game | Original Node wins | Fresh Node wins | Original vs tuned | Long Chromium |
|---|---:|---:|---:|---:|
| Catch | 0/5 | 0/5 | 0/5 | 0/1 |
| Crowd | 0/5 | 0/5 | 0/5 | 0/1 |
| Arena | 0/5 | 0/5 | 0/5 | 0/1 |

A win requires a clear improvement in both median and p95 without a
material tail, cold or memory regression. Fresh Arena 3 was inconclusive
even after a second six-process comparison. Largest paired median gap
to ordinary direct code was 19.07× for fresh Catch 4 and +.166 ms for
original Crowd 2. Against the separate tuned control, Catch 2 took 21.83×.
Original Crowd's worst step rose from 6.37 to 22.75 ms. No private game
or physical device was available. Local Chromium and remote cross-engine
correctness do not establish mobile or GPU speed.

## What a game changes

Nothing for an existing pair of inline callbacks. The same functions now
run at separate call sites for common destination columns. An ordinal
collision may cost speed. It cannot choose a different callback.

```ts
// Before and after, with independent axes
movers.transform("x", "vx", (x, vx) => x + vx)
movers.transform("y", "vy", (y, vy) => y + vy)
```

An optional change for a genuinely uniform rate uses the existing operation.

```ts
// Before
const { x, y, vx, vy } = movers.data
for (const e of movers.each()) {
  x.set(e, x.get(e) + vx.get(e) * dt)
  y.set(e, y.get(e) + vy.get(e) * dt)
}

// After, if every X can run before every Y
movers.transform("x", "vx", { addScaledBy: dt })
movers.transform("y", "vy", { addScaledBy: dt })
```

The two-axis benchmark uses a unit step. Keep per-actor order for dependent
updates, commands and other effects. The API, declarations, save format,
protocol and explicit schedule boundaries are unchanged. Failed systems
now return unused reservations. A recording that depended on a consumed
ID after failure can differ on retry. Rewinds refresh surviving inspector
slots. Releasing a page during nested inspection now invalidates cached
reads before that storage can pass to another component. Expiry retains
only the information needed to reject a handle
and trace its target tick.
