"""python3 bench/present-report.py .bench/delivery/present-[0-5].out

Each input is one fresh browser and one seed, one matched pair in all
three games. Milliseconds. A rounded 16.7 ms rAF interval can exceed
1000/60 even at vsync. Keep intervals separate from measured CPU work.
"""
from collections import Counter, defaultdict
import json
from math import ceil, isfinite
from pathlib import Path
from statistics import median
import sys


def elapsed(values, minimum=1200):
    samples = sorted(values)
    assert len(samples) >= minimum and all(isfinite(x) and x >= 0 for x in samples)
    return dict(median=median(samples), p95=samples[ceil(.95 * len(samples)) - 1],
                p99=samples[ceil(.99 * len(samples)) - 1], max=samples[-1],
                over60=sum(x > 1000/60 for x in samples), over120=sum(x > 1000/120 for x in samples))


def span(values):
    return [median(values), min(values), max(values)]


def report(runs):
    return {key: (max if key == 'max' else sum if key.startswith('over') else median)(
        run[key] for run in runs) for key in runs[0]}


def read(path):
    rows = [json.loads(line) for line in Path(path).read_text().splitlines()]
    assert len(rows) == 6
    assert len({(r['engine'], r['version'], r['seed'], len(r['samples']), r['warmup'],
                 r['dpr'], r['userAgent']) for r in rows}) == 1
    assert all(r['visibility'] == 'visible' for r in rows)
    assert [r['kind'] for r in rows] == ['catch'] * 2 + ['crowd'] * 2 + ['arena'] * 2
    assert [r['tag'] for r in rows] == [rows[0]['tag'], rows[1]['tag']] * 3
    for i in range(0, 6, 2):
        assert all(rows[i][k] == rows[i+1][k] for k in ('n', 'score', 'lit'))
    for row in rows:
        for i, sample in enumerate(row['samples'], start=row['warmup']):
            assert sample['rollback'] == (row['kind'] == 'arena' and (i % 79 == 0 or i % 120 == 29))
            assert sample['checksum'] == (row['kind'] == 'arena' and (i + 1) % 30 == 0)
            assert abs(sample['simulation'] + sample['extract'] + sample['draw'] - sample['total']) < 1e-6
    return rows


trials = [read(p) for p in sys.argv[1:]]
assert len(trials) >= 6 and len({r[0]['seed'] for r in trials}) == len(trials)
assert len({(r[0]['engine'], r[0]['version'], len(r[0]['samples']), r[0]['warmup'],
             r[0]['userAgent'], r[0]['dpr']) for r in trials}) == 1
orders = Counter((r[0]['tag'], r[1]['tag']) for r in trials)
left, right = sorted(next(iter(orders)), reverse=True)
assert left.startswith('ritmo') and right == 'direct' + left[5:]
assert orders == Counter({(left, right): len(trials)//2, (right, left): len(trials)//2})
by_game = defaultdict(lambda: defaultdict(list))
for rows in trials:
    for row in rows:
        by_game[row['kind']][row['tag']].append(row)
for kind, runs in by_game.items():
    def measurements(row, metric):
        if metric in ('rollback', 'checksum'):
            return elapsed((s['simulation'] for s in row['samples'] if s[metric]), minimum=20)
        return elapsed(s[metric] for s in row['samples'])

    events = ('rollback', 'checksum') if kind == 'arena' else ()
    for metric in ('simulation', 'extract', 'draw', 'total', 'frame', *events):
        paired = [[measurements(row, metric) for row in runs[tag]] for tag in (left, right)]
        changes = {}
        for key in ('median', 'p95', 'p99'):
            pairs = [(a[key], b[key]) for a, b in zip(*paired)]
            # At coarse resolution a zero denominator means no ratio.
            changes[key] = dict(deltaMs=span([a-b for a, b in pairs]),
                                ratio=span([a/b for a, b in pairs]) if all(b for _, b in pairs) else None)
        print(json.dumps(dict(kind=kind, metric=metric, trials=len(trials), engine=trials[0][0]['engine'],
                              pair=[left, right], ritmo=report(paired[0]), direct=report(paired[1]),
                              pairedMedianMinMax=changes)))
