"""Finite mover sweep from the repo root. Save stdout as JSONL.

Default: one exploratory process per cell. Example for balanced comparisons:
python3 bench/scale.py --base ../base --sizes 100000 1000000 --trials 6 \
    --frames 1200 --modes ritmo-inline-number ritmo-scaled-number bitecs-number direct

Samples, windows and quantiles are milliseconds. elapsed includes startup,
verification and shutdown in seconds. memory is Node's post-verification
sample in bytes, not a retained heap measurement. peakRssBytes includes setup.
"""
from argparse import ArgumentParser
import json
from math import ceil, isfinite
from pathlib import Path
from random import Random
from statistics import median
from subprocess import run
from time import monotonic
from urllib.parse import quote

modes = [f'{lib}-{layout}' for lib in ('ritmo', 'bitecs', 'koota', 'miniplex')
         for layout in ('object', 'number')] + [
    'ritmo-scaled-number', 'ritmo-transform-number', 'ritmo-inline-number',
    'ritmo-transform-object', 'direct',
]
runner = Path('bench/compare/src/movers.ts')
# Read the high-water mark at exit, outside timed frames. Keep the frozen
# mover file byte-identical across trees. Node reports maxRSS in KiB.
probe = 'data:text/javascript,' + quote(
    'process.once("exit",()=>console.error("peakRssBytes="+process.resourceUsage().maxRSS*1024))'
)


def percentile(samples, p):
    return sorted(samples)[ceil(len(samples) * p / 100) - 1]


def measure(root, size, mode, frames):
    start = monotonic()
    result = run(['node', '--import', 'tsx', '--import', probe, str(runner),
                  mode, str(size), str(frames)], cwd=root, capture_output=True, text=True)
    elapsed = monotonic() - start
    if result.returncode:
        return dict(elapsed=elapsed, failed=result.returncode, error=result.stderr)
    row = json.loads(result.stdout)
    samples = row.pop('samples')
    if (row.pop('n') != size or row.pop('mode') != mode or row['warmup'] != 60
            or len(samples) != frames or not all(isfinite(ms) and ms >= 0 for ms in samples)):
        raise ValueError('invalid mover result')
    peak, = [int(line.split('=')[1]) for line in result.stderr.splitlines()
             if line.startswith('peakRssBytes=')]
    windows = [percentile(samples[i:i+20], 95) for i in range(0, frames, 20)]
    return dict(**row, elapsed=elapsed, peakRssBytes=peak, samples=samples,
                median=median(samples), p95=percentile(samples, 95),
                p99=percentile(samples, 99), max=max(samples), windows=windows,
                misses60=sum(ms > 1000/60 for ms in samples),
                misses120=sum(ms > 1000/120 for ms in samples),
                pass60=max(windows) <= 1000/60, fail60=min(windows) > 1000/60,
                pass120=max(windows) <= 1000/120, fail120=min(windows) > 1000/120)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--sizes', nargs='+', type=int,
                        default=[12, 1000, 10000, 100000, 250000, 500000, 1000000])
    parser.add_argument('--modes', nargs='+', choices=modes, default=modes)
    parser.add_argument('--trials', type=int, default=1)
    parser.add_argument('--frames', type=int, default=60)
    parser.add_argument('--seed', type=int, default=37081)
    parser.add_argument('--base', type=Path)
    args = parser.parse_args()
    if args.frames < 60 or args.frames % 20 or min(args.sizes) < 1:
        parser.error('use positive sizes and at least three complete 20-frame windows')
    if args.trials < 1 or (args.trials > 1 and args.trials % 2):
        parser.error('use one exploratory trial or an even number of trials')
    if len(set(args.modes)) != len(args.modes) or len(set(args.sizes)) != len(args.sizes):
        parser.error('duplicate cell')
    if args.base and (args.base.resolve() == Path.cwd()
                      or (args.base / runner).read_bytes() != runner.read_bytes()):
        parser.error('use a separate base with identical mover source')

    rng = Random(args.seed)
    failed = False
    for size in args.sizes:
        # Reverse the complete process order every second trial. This balances
        # each port against every other, keeping old/new neighbors throughout.
        for trial in range(args.trials):
            if trial % 2 == 0:
                order = []
                for mode in rng.sample(args.modes, len(args.modes)):
                    sides = ['control']
                    if mode.startswith('ritmo-'):
                        sides = rng.sample(['candidate', 'base'], 2) if args.base else ['candidate']
                    order.extend((mode, side) for side in sides)
            else:
                order.reverse()
            for index, (mode, side) in enumerate(order):
                root = args.base if side == 'base' else Path.cwd()
                try:
                    stats = measure(root, size, mode, args.frames)
                except (ValueError, KeyError, TypeError, OSError) as error:
                    stats = dict(failed=True, error=str(error))
                failed |= 'failed' in stats
                print(json.dumps(dict(n=size, mode=mode, trial=trial, side=side, order=index,
                                      seed=args.seed, frames=args.frames, **stats)), flush=True)
    return int(failed)


if __name__ == '__main__':
    raise SystemExit(main())
