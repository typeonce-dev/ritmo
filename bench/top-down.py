"""python3 bench/top-down.py /path/to/pr-start > top-down.jsonl

Or pass --profile in place of the baseline to sample the candidate's CPU.
One sample is the original 60-update case, including keyboard dispatch.
This supplements the repo's calibrated gate and cannot change its result.
"""
import json
from pathlib import Path
from random import Random
from subprocess import run
import sys

fixture = Path("integration/top-down/bench/frame.bench.ts")
source = f"""
import {{ cases }} from './{fixture}'
import assert from 'node:assert/strict'
const benchmark = cases.find(c => c.name === 'top-down/frame-x60')
const start = performance.now()
const instance = benchmark.setup()
assert.equal(instance.prepare, undefined)
const setupMs = performance.now() - start
for (let i = 0; i < 400; i++) instance.run()
const samples = []
for (let i = 0; i < 1200; i++) {{
    const before = performance.now()
    instance.run()
    samples.push(performance.now() - before)
}}
console.log(JSON.stringify({{ mode: benchmark.name, samples, setupMs, memory: process.memoryUsage() }}))
"""
if sys.argv[1] == "--profile":
    output = Path(".bench/profiles")
    output.mkdir(parents=True, exist_ok=True)
    run(["node", "--cpu-prof", "--cpu-prof-interval=200", "--cpu-prof-dir=" + str(output),
         "--import", "tsx", "--input-type=module", "-"], input=source, text=True, check=True)
else:
    base = Path(sys.argv[1]).resolve(strict=True)
    assert base != Path.cwd()
    assert (base / fixture).read_bytes() == fixture.read_bytes()
    pairs = [False, True] * 3
    Random(17011).shuffle(pairs)
    for trial, reverse in enumerate(pairs):
        sides = [("base", base), ("candidate", Path.cwd())]
        for order, (side, root) in enumerate(reversed(sides) if reverse else sides):
            result = run(["node", "--import", "tsx", "--input-type=module", "-"], input=source,
                         text=True, cwd=root, check=True, stdout=-1)
            row = json.loads(result.stdout)
            assert len(row["samples"]) == 1200
            print(json.dumps(dict(**row, trial=trial, order=order, side=side)), flush=True)
