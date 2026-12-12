"""Run from repository root. Each repeated pair reverses the full order."""
from itertools import product
import json
from random import Random
from subprocess import check_output

seed = 73219
rng = Random(seed)
cells = list(product(["ritmo", "direct", "bitecs", "koota", "miniplex"],
                     ["swap", "advance", "equal"]))
for trial in range(6):
    if trial % 2:
        cells.reverse()
    else:
        rng.shuffle(cells)
    for order, (stack, mode) in enumerate(cells):
        result = json.loads(check_output(["node", "--import", "tsx", "bench/compare/src/exchange.ts",
                                          stack, mode, "4099", "1200"]))
        assert result["stack"] == stack and result["mode"] == mode
        assert len(result["samples"]) == 1200
        print(json.dumps(dict(**result, trial=trial, order=order, seed=seed)), flush=True)
