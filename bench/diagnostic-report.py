"""Read diagnostics.py output. Each interval uses all six independent process pairs."""
import json
import sys
from math import ceil
from statistics import median
from collections import defaultdict

runs = defaultdict(dict)
for line in sys.stdin:
    r = json.loads(line)
    data = sorted(r['samples'])
    assert len(data) == 180 and r['n'] == 100000
    cell = runs[r['mode'], r['layout']]
    assert r['trial'] not in cell
    cell[r['trial']] = dict(setup=r['setupMs'], rss=r['memory']['rss'], heap=r['memory']['heapUsed'],
                            buffers=r['memory']['arrayBuffers'], p50=median(data),
                            p95=data[ceil(.95 * len(data)) - 1], p99=data[ceil(.99 * len(data)) - 1],
                            worst=data[-1], late60=sum(t > 1000/60 for t in data),
                            late120=sum(t > 1000/120 for t in data))

assert len(runs) == 18
for (mode, layout), trials in sorted(runs.items()):
    assert sorted(trials) == list(range(6))
    out = {'mode': mode, 'layout': layout}
    for key in trials[0]:
        reduce = sum if key.startswith('late') else max if key == 'worst' else median
        out[key] = reduce(row[key] for row in trials.values())
    if layout == 'ecs':
        ref = runs['ritmo-' + mode.split('-')[1], 'ecs']
        for key in ['p50', 'p95', 'p99']:
            ratios = [ref[t][key] / trials[t][key] for t in trials]
            out[key + 'Ratios'] = [median(ratios), min(ratios), max(ratios)]
    print(json.dumps(out))
