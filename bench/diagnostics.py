"""Repeat the ambiguous 100k scale cell and matched storage cost controls."""
import json
from itertools import product
from random import Random
from subprocess import check_output

rng = Random(99203)
cells = list(product(["vector", "copy", "records", "journal"], ["aligned", "fragmented"]))
cells.extend((lib + "-" + layout, "ecs") for lib, layout in product(
    ["ritmo", "bitecs", "wolf", "piecs", "becsy"], ["number", "object"]))
for trial in range(6):
    rng.shuffle(cells)
    for mode, layout in cells:
        args = ["--import", "tsx", "bench/compare/src/movers.ts", mode, "100000", "180"] if layout == "ecs" else [
            "bench/columns.mjs", mode, "100000", layout]
        if mode.startswith(("wolf-", "piecs-", "becsy-")):
            args = ["bench/peers.mjs", mode, "100000"]
        row = json.loads(check_output(["node", *args]))
        assert len(row["samples"]) == 180
        row.update(layout=layout, trial=trial)
        print(json.dumps(row), flush=True)
