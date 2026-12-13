"""Summarize games/paired.py without treating individual steps as trials."""
from math import ceil
from statistics import median
from collections import defaultdict
import json
import sys


def quantile(values, fraction):
    return sorted(values)[ceil(len(values) * fraction) - 1]


runs = defaultdict(dict)
for line in sys.stdin:
    r = json.loads(line)
    assert 'error' not in r and len(r['samples']) == 1200
    pair = 0 if r['role'] == 'tuned' else int(r['tag'][-1])
    ports = runs[r['kind'], r['role'], pair]
    t = int(r['trial'])
    assert t not in ports
    ports[t] = r


def report(kind, role, pair):
    trials = runs[kind, role, pair]
    assert sorted(trials) == list(range(6))
    samples = [trials[t]['samples'] for t in range(6)]
    out = {}
    for label, q in [('median', .5), ('p95', .95), ('p99', .99)]:
        out[label] = [quantile(s, q) for s in samples]
    return out


def relative(current, reference):
    result = {}
    for metric in current:
        ratios = [a/b for a, b in zip(current[metric], reference[metric])]
        result[metric] = [median(ratios), min(ratios), max(ratios)]
    return result


assert len(runs) == 48
for kind in ['catch', 'crowd', 'arena']:
    for role, pair_count in [('candidate', 5), ('base', 5), ('direct', 5), ('tuned', 1)]:
        for pair in range(1, pair_count + 1):
            pair = 0 if role == 'tuned' else pair
            rows = list(runs[kind, role, pair].values())
            samples = [ms for row in rows for ms in row['samples']]
            rollback = [ms for row in rows for ms in row['rollback']]
            times = report(kind, role, pair)
            result = dict(kind=kind, role=role, pair=pair, frames=len(samples),
                          setupMs=median(row['setupMs'] for row in rows),
                          peakSampledRSS=max(row['memory']['rss'] for row in rows),
                          medianMs=median(times['median']), p95Ms=median(times['p95']),
                          p99Ms=median(times['p99']), maxMs=max(samples),
                          missed60=sum(ms > 1000/60 for ms in samples),
                          missed120=sum(ms > 1000/120 for ms in samples))
            if rollback:
                result.update(rewindMs=median(rollback), worstRewindMs=max(rollback))
            if role == 'candidate':
                result['ratios'] = {r: relative(times, report(kind, r, 0 if r == 'tuned' else pair))
                                    for r in ['base', 'direct', 'tuned']}
            print(json.dumps(result))
