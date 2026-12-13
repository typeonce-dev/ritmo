"""Summarize process medians and tails without pooling frames."""
import json, statistics, sys
from collections import defaultdict
from math import ceil

runs = defaultdict(dict)
for line in sys.stdin:
    row = json.loads(line)
    assert 'error' not in row, row
    key = row['kind'], row['tag']
    assert row['trial'] not in runs[key]
    samples = sorted(row['samples'])
    assert len(samples) == 1200
    runs[key][row['trial']] = [samples[ceil(len(samples)*q)-1] for q in (.5, .95, .99, 1)]

print('Game Pair | median ms Ritmo/direct | paired median, p95, p99 ratios | median ratio range')
for kind in ('catch', 'crowd', 'arena'):
    for pair in range(1, 6):
        a, b = (runs[kind, stack+str(pair)] for stack in ('ritmo', 'direct'))
        assert a.keys() == b.keys() == set(map(str, range(6)))
        ratios = [[a[t][i] / b[t][i] for t in a] for i in range(3)]
        print(kind, pair, *(f'{statistics.median(v[0] for v in r.values()):.6f}' for r in (a, b)),
              *(round(statistics.median(x), 2) for x in ratios),
              round(min(ratios[0]), 2), round(max(ratios[0]), 2))
