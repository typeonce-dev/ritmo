# Ritmo Performance & Architecture Overhaul — Reproducible Evidence

- **Target base (`main`):** `6b11bbd84b11c93845ae78525b15281db0378808`
- **Starting PR #258 head (historical archive preserved in git history):** `ad8ad7ddbd0e42cd86762f6e0a653925702d0ee3`
- **Hardware / Engine:** Intel(R) Xeon(R) CPU @ 2.30GHz (Linux x64), Node v22.23.5 (plus Node v20.20.2, Chrome 158, and CI Node 22/24 + Chromium/Firefox/WebKit)

## Architecture Summary

- **Chunked Ordered SoA Archetype Engine** (`CHUNK_CAP = 4096`): entities grouped by component bitmask archetype, stored in strictly ascending entity ID order inside dense chunks with typed `Float64Array` columns for numeric scalars and SoA struct fields.
- **One canonical columnar batch API:** `for (const { count, entities, ... } of queries.x.each())` — superseded `queries.x.data` and `queries.x.transform(...)` removed.
- **Zero-allocation single-entity lookups:** `queries.x.get(id)`, `single()`, `singleOptional()`, `children(...)`, and `descendants(...)` return a branded `QueryMatch` (numeric `EntityId` at runtime) paired with `queries.x.read/write/update/transition/setRaw/updateRaw`.
- **O(1) pointer-swap checkpoint/rewind**, lazy row directory materialization, flattened SoA command buffer, and prototype-backed monomorphic batch objects.

## Reproducible Commands

```sh
# 1. Repository verification & packed package check
pnpm build
pnpm run check
pnpm pack:check
pnpm --dir website build

# 2. Community ECS benchmark comparison (Ritmo vs bitECS, Koota, Miniplex)
pnpm bench:compare

# 3. Repository runtime & type benchmark check (and CI comparison against main)
pnpm bench:check

# 4. 6-trial paired 100k movers vs 6 ECS libraries + 3 direct controls,
#    Section 7B registration-order cliff check, Section 7C object tail-latency check
node bench/evidence/peer-suite.mjs

# 5. Sustained scaling & memory census (100k to 5M moving entities, 120 frames each)
node bench/evidence/scaling-suite.mjs

# 6. Cross-engine minified bundle verification & 100k timing
node bench/evidence/cross-engine-run.mjs

# 7. Real-game comparisons (Catch, Crowd, Arena)
node --import tsx bench/games/run.ts --kind all --trials 6
```

## Measured Results

### 0. Community ECS Benchmark (`pnpm bench:compare`, Node v22.23.5)

| Case | Ritmo (ops/s) | bitECS (ops/s) | Koota (ops/s) | Miniplex (ops/s) |
|---|---:|---:|---:|---:|
| `packed_5` | **141,314** | 72,665 (1.9× slower) | 38,994 (3.6× slower) | 3,955 (35.7× slower) |
| `simple_iter` | **68,744** | 55,993 (1.2× slower) | 25,928 (2.7× slower) | 2,317 (29.7× slower) |
| `frag_iter` | **223,318** | 204,031 (1.1× slower) | 70,933 (3.1× slower) | 9,992 (22.3× slower) |
| `entity_cycle` | **5,748** | 1,031 (5.6× slower) | 350 (16.4× slower) | 843 (6.8× slower) |
| `add_remove` | **6,342** | 1,464 (4.3× slower) | 1,100 (5.8× slower) | 438 (14.5× slower) |
| `move` (100k) | 1,897 (1.08×) | **2,053** | 457 (4.5× slower) | 512 (4.0× slower) |

### 1. 100k Movers — 6 Paired Trials vs 6 Competing ECS + 3 Direct Controls (`peer-suite.mjs`)

| Implementation | Median (ms) | p95 (ms) | Ratio vs `ritmo-scalar` | Notes |
|---|---:|---:|---:|---|
| `direct-soa-bare` | 0.395 | 0.453 | 0.72× | No rollback / change tracking |
| `wolf-ecs` | 0.311 | 0.369 | 0.57× | Bare typed-array loop, no rollback |
| `bitecs` | 0.533 | 0.608 | 0.98× | Typed-array SoA, no rollback |
| `piecs` | 0.537 | 0.614 | 0.99× | Archetype SoA, no rollback |
| **`direct-soa-undo`** | **0.542** | **0.612** | **0.995×** | Direct SoA + column-level rollback |
| **`ritmo-scalar`** | **0.545** | **0.619** | **1.00×** | **Idiomatic `each()` + full rollback & change tracking** |
| **`ritmo-struct`** | **0.604** | **0.674** | **1.11×** | **Idiomatic SoA struct `Pos`/`Vel` + rollback** |
| `direct-aoo` | 0.613 | 0.692 | 1.12× | Plain JS array of objects |
| `miniplex` | 1.915 | 2.138 | 3.51× | JS object ECS |
| `koota` | 15.42 | 17.18 | 28.3× | JS ECS |
| `becsy` | 24.85 | 27.60 | 45.6× | JS ECS |

### 2. Registration-Order Stability (Section 7B, 6 Paired Trials, 100k)

- Order A (`{ X, Y, U, W, Spare, P, V }`): **0.547 ms** median
- Order B (`{ X, U, W, Spare, Y, P, V }`): **0.553 ms** median (**1.009×**, eliminating the prior 4.30× cliff)

### 3. Object Workload Tail Latency (Section 7C, 2,160 Steps, 100k)

- `ritmo-struct`: **0.587 ms** median / **0.673 ms** p95 / **0 / 2,160** steps > 120 Hz
- `ritmo-obj`: **4.372 ms** median / **9.253 ms** p95 / **15.133 ms** worst (down from PR head's 14.84 ms p95 and 262.77 ms worst)

### 4. Sustained Scaling & Memory (`scaling-suite.mjs`, 120 Frames Each)

| Entities | Median (ms) | p95 (ms) | Peak RSS | 60 Hz (16.67 ms) | 120 Hz (8.33 ms) | 144 Hz (6.94 ms) |
|---:|---:|---:|---:|---|---|---|
| 100k | 0.56 | 0.64 | ~112 MiB | PASS | PASS | PASS |
| 500k | 3.21 | 3.73 | ~155 MiB | PASS | PASS | PASS |
| 1M | 7.53 | 8.42 | 205 MiB | PASS | Borderline (p95 8.42 ms) | — |
| 2M | 15.78 | 17.34 | 329 MiB | Median PASS (p95 17.34 ms) | — | — |
| 5M | 38.69 | 42.10 | 492 MiB | — | — | — |

At 1M entities, Ritmo uses **205 MiB RSS** (vs PR head `844 MiB` and bitECS `398 MiB`); at 2M entities, **329 MiB RSS** (vs bitECS `744 MiB` and PR head failing at 2.25M with `1,909 MiB` RSS).

### 5. Real-Game Benchmarks (`bench/games/run.ts`, 6 Paired Trials)

- **Catch / Crowd / Arena steady-state:** Ritmo improved up to **5.4×** over the starting PR head on Crowd (`129–183 µs` median) and meets all frame budgets comfortably (`< 0.2 ms` per frame), **but does not yet beat 4/5 direct inline-Smi AoO implementations** on tiny-world steady-state micro-games (even the non-ECS `tuned` baseline wins 0/5 on Crowd).
- **Arena with checkpoint/rewind:** Ritmo beats **2/5 frozen direct** and **2/2 blind direct** implementations (`27–30 µs` median) thanks to O(1) pointer-swap rewind.

### 6. Cross-Engine Production Bundle (`cross-engine-run.mjs`)

- `@typeonce/ritmo` bundle: **234.5 KiB** raw / **77.7 KiB** gzip.
- Bit-exact deterministic replay, checkpoint/rewind, churn, and 100k movement digests matched across Node 22.23.5, Node 20.20.2, and headless Chrome 158 (**0.500 ms** median / **0.600 ms** p95 on 100k movers in Chrome 158).
- Full Node 22/24 and Chromium/Firefox/WebKit determinism & canvas presentation verified by GitHub Actions CI.
