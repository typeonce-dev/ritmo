"""Verify and summarize the checked-in Cloud samples. Run from the repo root."""
from collections import defaultdict
import tarfile
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

if not __debug__:
    raise RuntimeError("Verification requires assertions. Run Python without -O.")

root = Path(__file__).resolve().parent / 'cloud'
manifest = json.loads((root / 'manifest.json').read_text())
data = {}
archive = root / 'measurements.tar.gz'
assert sha256(archive.read_bytes()).hexdigest() == manifest['archiveSHA256']
with tarfile.open(archive) as tar:
    for member in tar:
        assert member.isfile() and member.name not in data
        raw = tar.extractfile(member).read()
        assert sha256(raw).hexdigest() == manifest['results'][member.name]['sha256'], member.name
        data[member.name] = raw
assert data.keys() == manifest['results'].keys()
print('verified', len(data), 'results for runtime', manifest['runtime'])


def lines(key, directory='delivery'):
    return [json.loads(row) for row in data[directory + '/' + key + '.out'].splitlines()]


def summarize(key, script, *args):
    return subprocess.run([sys.executable, 'bench/' + script, *args], check=True, stdout=-1,
                          input=data['delivery/' + key + '.out']).stdout


def pairs(key):
    output = subprocess.check_output([sys.executable, 'bench/trial-report.py'],
                                     input=data['release/' + key + '.out'])
    return [json.loads(r) for r in output.splitlines()]


# These checks use independent process counts. They never count frames as ports.
for name, count in [('sweep', 91), ('long', 24), ('million-controls', 18)]:
    rows = lines(name)
    assert len(rows) == count
    assert all('failed' not in row and len(row['samples']) == row['frames'] for row in rows)
assert len(lines('smoke')) == 33
for side in ('base', 'candidate'):
    census, = lines('census-' + side, 'cutover')
    assert census['counts']['entities']['count'] == 1_000_000
    assert census['counts']['pages']['count'] == 15_628
for i in range(1, 7):
    field, = lines(f'field-{i}', 'cutover')
    assert field['n'] == 100_000 and len(field['samples']) == len(field['extraction']) == 1200
assert len(lines('trace')) == 48
assert len({(r['mode'], r['seed']) for r in lines('trace')}) == 48
assert len(lines('games')) == 288
assert summarize('games', 'games/summary.py') == data['delivery/summary.out']
assert summarize('paired', 'paired-report.py') == data['delivery/paired-report.out']
assert summarize('diagnostics', 'diagnostic-report.py') == data['delivery/diagnostics-summary.out']
assert summarize('all-blind', 'trial-report.py', 'ritmo', 'direct') == data['delivery/blind-summary.out']
assert len(lines('blind-summary')) == 15
for stage in ('machines', 'cutover'):
    assert len(lines('games', stage)) == 288
    assert len(lines('all-blind', stage)) == 180
    assert len(lines('blind-summary', stage)) == 15
    assert lines('trace', stage) == lines('trace')
    for script, source, report, args in [
        ('games/summary.py', 'games', 'summary', []),
        ('trial-report.py', 'all-blind', 'blind-summary', ['ritmo', 'direct'])
    ]:
        result = subprocess.check_output([sys.executable, 'bench/' + script, *args],
                                         input=data[f'{stage}/{source}.out'])
        assert result == data[f'{stage}/{report}.out']
for stage, script, source, report, *args in [
    ('machines', 'trial-report.py', 'top', 'top-report'),
    ('machines', 'paired-report.py', 'paired', 'paired-report'),
    ('cutover', 'trial-report.py', 'isolated-fixed', 'isolated-fixed-summary'),
    ('cutover', 'trial-report.py', 'browser-repeat', 'browser-report'),
    ('cutover', 'trial-report.py', 'blind3', 'blind3-summary', 'ritmo', 'direct')
]:
    result = subprocess.check_output([sys.executable, 'bench/' + script, *args],
                                     input=data[f'{stage}/{source}.out'])
    assert result == data[f'{stage}/{report}.out']

with TemporaryDirectory() as tmp:
    paths = []
    for i in range(6):
        path = Path(tmp) / str(i)
        path.write_bytes(data[f'delivery/present-{i}.out'])
        paths.append(path)
    result = subprocess.check_output([sys.executable, 'bench/present-report.py', *paths])
    assert result == data['delivery/present-report.out']

race = defaultdict(list)
for r in lines('race'):
    race[r['count'], r['trial']].append(r)
assert len(race) == 12
for a, b in race.values():
    assert {a['side'], b['side']} == {'base', 'candidate'}
    assert all(a[k] == b[k] for k in ('fixture', 'seed', 'digests', 'save', 'lapCount', 'draftCount'))

for key in ('scale-fixed', 'inline-fixed', 'million', 'ordinary'):
    for r in pairs(key):
        print(key, r['case'], 'base/candidate median and p95 ms',
              *(round(r[side][q], 4) for q in ('median', 'p95') for side in ('base', 'candidate')))

print('Ratios below one favor Ritmo. A ratio alone cannot establish a win.')
for kind in ('catch', 'crowd', 'arena'):
    for r in lines('summary', 'cutover'):
        if r['kind'] == kind and r['role'] == 'candidate':
            print(kind, 'original', r['pair'], 'median ratios vs PR, direct, tuned',
                  *(round(r['ratios'][k]['median'][0], 3) for k in ('base', 'direct', 'tuned')))
    for r in lines('blind-summary', 'cutover'):
        if r['case'] == kind:
            print(kind, 'fresh', r['pair'], 'median ratio vs direct', round(r['medianRatio'][0], 3))
