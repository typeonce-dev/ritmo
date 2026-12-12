"""Exploratory size sweep. One process per cell, no ranked comparisons."""
import json
from math import ceil, isfinite
from random import Random
from statistics import median
from subprocess import run
from time import monotonic

rng = Random(37081)
modes = [f'{lib}-{layout}' for lib in ('ritmo', 'bitecs', 'koota', 'miniplex') for layout in ('object', 'number')] + ['direct']
for size in [12, 1000, 10000, 100000, 250000, 500000, 1000000]:
    rng.shuffle(modes)
    for mode in modes:
        start = monotonic()
        result = run(['node', '--import', 'tsx', 'bench/compare/src/movers.ts', mode, str(size), '60'], capture_output=True, text=True)
        elapsed = monotonic() - start
        if result.returncode:
            print(json.dumps(dict(n=size, mode=mode, failed=result.returncode, error=result.stderr[-800:])), flush=True)
            continue
        row = json.loads(result.stdout)
        samples = row['samples']
        assert len(samples) == 60 and all(isfinite(ms) and ms >= 0 for ms in samples)
        windows = [sorted(samples[i:i+20])[ceil(20 * .95) - 1] for i in range(0, 60, 20)]
        print(json.dumps(dict(**row, elapsed=elapsed, median=median(samples), windows=windows,
              pass60=max(windows) <= 1000/60, fail60=min(windows) > 1000/60,
              pass120=max(windows) <= 1000/120, fail120=min(windows) > 1000/120)), flush=True)
