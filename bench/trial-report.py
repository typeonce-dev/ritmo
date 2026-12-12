"""Summarize six fresh process pairs. Usage: python3 bench/trial-report.py candidate base < rows.jsonl

Accept scale.py, inline.mjs, blind/run.py or compare/exchange.py output.
For scale.py the default pairing compares the same mode across trees.
The range of the six paired ratios is the distribution-free 96.875%
interval for the median under independent continuous sampling. Browser
timer quantization and shared hosts can violate those assumptions. No
per-frame inference or automatic win labels.
"""
from collections import defaultdict
from math import ceil, isfinite
from statistics import median
import json
import sys


def describe(row):
    values = sorted(row["samples"])
    assert values and all(isfinite(t) and t >= 0 for t in values)
    assert len(values) == row.get("frames", 1200)
    return {
        "median": median(values),
        "p95": values[ceil(.95 * len(values)) - 1],
        "p99": values[ceil(.99 * len(values)) - 1],
        "max": values[-1],
        "miss60": sum(t > 1000 / 60 for t in values),
        "miss120": sum(t > 1000 / 120 for t in values),
        "setup": row["setupMs"],
        **({"rss": row["memory"]["rss"]} if "memory" in row else {}),
        **({"peakRss": row["peakRssBytes"]} if "peakRssBytes" in row else {}),
    }


def span(values):
    return [median(values), min(values), max(values)]


def group(trials):
    return {
        key: (max if key == "max" else sum if key.startswith("miss") else median)(
            run[key] for run in trials
        ) for key in trials[0]
    }


first, second = sys.argv[1:] or ["candidate", "base"]
assert first != second
pairs = defaultdict(lambda: defaultdict(dict))
for line in sys.stdin:
    row = json.loads(line)
    side = row.get("side", row.get("tag", row.get("stack")))
    if side not in (first, second):
        continue
    key = row.get("n"), row.get("mode", row.get("kind", row.get("engine"))), row.get("pair")
    t = int(row["trial"])
    assert t not in pairs[key][side]
    pairs[key][side][t] = describe(row)

assert pairs
for key, sides in sorted(pairs.items()):
    a, b = sides[first], sides[second]
    assert set(a) == set(b) == set(range(6))
    result = {"n": key[0], "case": key[1], first: group(list(a.values())), second: group(list(b.values()))}
    if key[2] is not None:
        result["pair"] = key[2]
    for metric in ("median", "p95", "p99", "setup"):
        result[metric + "DeltaMs"] = span([a[i][metric] - b[i][metric] for i in range(6)])
        if all(b[i][metric] > 0 for i in range(6)):
            result[metric + "Ratio"] = span([a[i][metric] / b[i][metric] for i in range(6)])
    print(json.dumps(result))
