"""Run with python3 bench/paired.py <base-dir> [population] from the candidate root."""
import json
from pathlib import Path
from random import Random
from subprocess import check_output
import sys

candidate = Path.cwd()
base = Path(sys.argv[1]).resolve()
assert base != candidate
size = int(sys.argv[2]) if len(sys.argv) > 2 else 100000
churn = "bench/churn.ts"
movers = "bench/compare/src/movers.ts"
for script in [churn, movers]:
    assert (base / script).read_bytes() == (candidate / script).read_bytes()
rng = Random(6703)
modes = ["churn", "ritmo-object", "ritmo-number", "bitecs-object", "bitecs-number", "koota-object", "koota-number", "miniplex-object", "miniplex-number", "direct"]
# Three AB and three BA trials for each cell. Randomize both orientation
# and workload order. Keep every frame, including outliers.
orders = {}
for mode in modes:
    choices = [True, False] * 3
    rng.shuffle(choices)
    orders[mode] = choices
for trial in range(6):
    rng.shuffle(modes)
    for mode in modes:
        sides = ["base", "candidate"] if mode.startswith("ritmo") or mode == "churn" else ["control"]
        if orders[mode][trial]:
            sides.reverse()
        for side in sides:
            args = [churn, str(size), "60"] if mode == "churn" else [movers, mode, str(size), "180"]
            raw = check_output(["node", "--import", "tsx", *args], cwd=base if side == "base" else candidate)
            print(json.dumps(dict(json.loads(raw), trial=trial, side=side, mode=mode)), flush=True)
