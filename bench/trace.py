"""Differential replay and chunk deletion minimization. Pass the base directory and seed count."""
from pathlib import Path
from subprocess import check_output
from random import Random
from hashlib import sha256
import json
import sys

base = Path(sys.argv[1]).resolve()
candidate = Path.cwd()
assert base != candidate
assert (base / 'bench/trace.ts').read_bytes() == (candidate / 'bench/trace.ts').read_bytes()

def replay(path, program, mode):
    result = check_output(['node', '--import', 'tsx', 'bench/trace.ts', json.dumps(program), mode], cwd=path)
    assert len(result.splitlines()) == len(program)
    return result

def differs(program, mode):
    return replay(base, program, mode) != replay(candidate, program, mode)

def minimize(program, mode):
    width = max(1, len(program)//2)
    while width:
        start = 0
        while start < len(program):
            trial = program[:start] + program[start + width:]
            if trial and differs(trial, mode):
                program = trial
            else:
                start += width
        width //= 2
    return program

for seed in range(1729, 1729 + int(sys.argv[2])):
    rng = Random(seed)
    program = [rng.getrandbits(32) for _ in range(128)]
    for mode in ('normal', 'debug'):
        expected = replay(base, program, mode)
        actual = replay(candidate, program, mode)
        if actual != expected:
            prefix = next(i for i, (a,b) in enumerate(zip(actual.splitlines(), expected.splitlines())) if a != b)
            small = minimize(program[:prefix + 1], mode)
            print(json.dumps(dict(seed=seed, mode=mode, minimized=small)), flush=True)
            sys.exit(1)
        print(json.dumps(dict(seed=seed, mode=mode, steps=len(program), sha256=sha256(actual).hexdigest())), flush=True)
