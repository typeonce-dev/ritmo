"""Balanced game trials across the frozen reference, candidate and direct ports."""
import itertools
import json
from pathlib import Path
from random import Random
from subprocess import run
import sys
from time import monotonic

candidate = Path.cwd()
base = Path(sys.argv[1]).resolve()
assert candidate != base
for path in Path("bench/games").rglob("*.ts"):
    assert path.read_bytes() == (base / path).read_bytes(), path

rng = Random(68127)
roles = ["base", "candidate", "direct"]
orders = [list(itertools.permutations(roles)) for _ in range(5)]
for order in orders:
    rng.shuffle(order)

def measure(role, port, trial):
    start = monotonic()
    proc = run(["node", "--import", "tsx", "bench/games/run.ts", port, str(trial)],
               cwd=base if role == "base" else candidate, capture_output=True, text=True)
    elapsed = monotonic() - start
    rows = [json.loads(line) for line in proc.stdout.splitlines()]
    for row in rows:
        print(json.dumps(dict(**row, role=role, processSeconds=elapsed)), flush=True)
    if proc.returncode or len(rows) != 3 or any("error" in row for row in rows):
        raise RuntimeError((role, port, trial, proc.returncode, proc.stderr))

for trial in range(6):
    pairs = list(range(5)) + [None]
    rng.shuffle(pairs)
    for pair in pairs:
        if pair is None:
            measure("tuned", "tuned", trial)
            continue
        for role in orders[pair][trial]:
            port = ("direct" if role == "direct" else "ritmo") + str(pair + 1)
            measure(role, port, trial)
