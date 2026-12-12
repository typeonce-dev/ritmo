"""python3 bench/isolated-cases.py /path/to/pr-start > isolated.jsonl

Recheck the largest raw timing losses separately from calibration and
allocation checks. Run prepare outside timing, as in the repo harness.
"""
import json
from pathlib import Path
from random import Random
from subprocess import check_output
import sys

base = Path(sys.argv[1]).resolve(strict=True)
assert base != Path.cwd()
fixture = Path('packages/core/bench/runtime.bench.ts')
cases = [
    ('relations/descendants-100x100', 250, 1200),
    ('snapshot/json-roundtrip-10k', 30, 180),
    ('machine/update-10k', 100, 360)
]
rng = Random(33739)
for name, warmup, frames in cases:
    # Other benchmarks were added in this file. The selected benchmark
    # bodies must still be identical.
    def body(root):
        text = (root / fixture).read_text()
        start = text.index(f'name: "{name}"')
        return text[start:text.index('\n}', start) + 2]

    assert body(base) == body(Path.cwd())
    source = f"""
import {{ cases }} from './{fixture}'
const bench = cases.find(c => c.name === {json.dumps(name)})
const start = performance.now()
const instance = bench.setup()
const setupMs = performance.now() - start
const samples = []
for (let i = -{warmup}; i < {frames}; i++) {{
    instance.prepare?.()
    const before = performance.now()
    instance.run()
    const elapsed = performance.now() - before
    if (i >= 0) samples.push(elapsed)
}}
console.log(JSON.stringify({{ mode: bench.name, samples, setupMs, memory: process.memoryUsage() }}))
"""
    orders = [('base', 'candidate'), ('candidate', 'base')] * 3
    rng.shuffle(orders)
    for trial, order in enumerate(orders):
        for index, side in enumerate(order):
            raw = check_output(['node', '--import', 'tsx', '--input-type=module', '-'],
                               text=True, input=source, cwd=base if side == 'base' else Path.cwd())
            row = json.loads(raw)
            assert len(row['samples']) == frames
            print(json.dumps(dict(**row, frames=frames, warmup=warmup, trial=trial, side=side, order=index)), flush=True)
