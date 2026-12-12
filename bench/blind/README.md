# Fresh builds

These are separate observations from the unchanged ports in ../games.
Each author received only the [brief](../games/BRIEF.md), its assigned
stack and directory, plus the same two typecheck, two smoke run, six
minute budget. Distinct agent contexts used the same model family.
Independent authorship here does not imply independent model families.
The Ritmo authors could read the packed package's shipped docs and
public declarations. There were no performance hints, runtime source,
oracle access, timing runs or cross-port edits in their assignments.
The first pair used an earlier packed build during the continuation.
Pairs 2–5 had the package built from 6ebbbeb4. Evaluation of all pairs
uses the same final package.

Keep submissions as standalone text to prevent path aliases or workspace
configuration from changing the author's program. The runner installs
the tarball in a temporary project, verifies package resolution, compiles
each file under strict TypeScript, then exercises the original oracle and
timing harness. The six held-out tapes are never six new builds. Each
game is one observation per pair. Run pairs individually to isolate an
invalid submission. Preserve any failures separately from timing.

```sh
pnpm build
mkdir -p .bench
pnpm --dir packages/core pack --pack-destination "$PWD/.bench"
python3 bench/blind/run.py .bench/typeonce-ritmo-0.29.0.tgz 1 2 3 4 5 > .bench/fresh.jsonl
python3 bench/trial-report.py ritmo direct < .bench/fresh.jsonl
```
