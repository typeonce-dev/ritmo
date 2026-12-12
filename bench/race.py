"""python3 bench/race.py /absolute/path/to/pr-start > race.jsonl

Node 24. The same TS input is evaluated from each install, including the
same independent model. First side writes the save the second side must
restore. Swap direction three times per cell. Do not mix model checks,
extraction, periodic checksums or speculative rewind into simulation time.
"""
import hashlib
import json
from pathlib import Path
from random import Random
from subprocess import run
import sys

program = Path('bench/race.ts').read_bytes()
candidate = Path.cwd()
base = Path(sys.argv[1]).resolve(strict=True)
assert candidate != base
rng = Random(37891)
for count in (1, 6):
    order = [True, False] * 3
    rng.shuffle(order)
    for t, reverse in enumerate(order):
        seed = rng.randrange(1, 65536)
        first = None
        sides = [('candidate', candidate), ('base', base)]
        for index, (side, root) in enumerate(reversed(sides) if reverse else sides):
            command = ['node', '--import', 'tsx', '--input-type=module-typescript', '-', str(count), str(seed)]
            if first:
                command.append(first['save'])
            row = json.loads(run(command, input=program, cwd=root, stdout=-1, check=True).stdout)
            assert len(row['samples']) == len(row['extract']) == 1200
            assert len(row['digests']) == len(row['periodic']) == 44
            if first is None:
                first = row
            else:
                assert all(row[k] == first[k] for k in ['digests', 'lapCount', 'draftCount', 'save'])
            print(json.dumps(dict(**row, side=side, order=index, trial=t,
                                  fixture=hashlib.sha256(program).hexdigest())), flush=True)
