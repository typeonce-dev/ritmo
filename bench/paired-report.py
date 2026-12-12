"""Read paired.py JSON lines on stdin. Each trial contributes one observation."""
from collections import defaultdict
import json
import math
from statistics import median
import sys

cases = defaultdict(lambda: defaultdict(dict))
for line in sys.stdin:
    record = json.loads(line)
    for run in record.get("rows", [record]):
        label = record["mode"]
        if "pattern" in run:
            label += f'-{run["count"]}-{run["pattern"]}'
        samples = sorted(run["samples"])
        assert all(math.isfinite(x) and x > 0 for x in samples)
        values = [median(samples)] + [samples[math.ceil(len(samples)*q)-1] for q in (.95, .99, 1)]
        cases[label][record["side"]][record["trial"]] = values

def summary(case, side):
    runs = cases[case][side]
    assert set(runs) == set(range(6))
    return [median(row[i] for row in runs.values()) for i in range(3)] + [max(row[3] for row in runs.values())]

for case in sorted(cases):
    for side in cases[case]:
        print(case, side, *(round(x, 4) for x in summary(case, side)))
    if "candidate" not in cases[case]:
        continue
    for other, side in [(case, "base")] + ([(case.replace("ritmo", peer), "control") for peer in ("bitecs", "koota", "miniplex") if case.replace("ritmo", peer) in cases] + [("direct", "control")] if case.startswith("ritmo") else []):
        for i, stat in enumerate(["median", "p95"]):
            ratios = [cases[case]["candidate"][j][i] / cases[other][side][j][i] for j in range(6)]
            # Nonparametric 96.875% interval for a population median given
            # six independent continuous paired observations.
            print("  vs", other, side, stat, *(round(x, 3) for x in (median(ratios), min(ratios), max(ratios))))
