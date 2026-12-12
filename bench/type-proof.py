"""Generate successful inferred declarations and verify named diagnostics without suppressions."""
import json
from pathlib import Path
import re
from subprocess import run
from tempfile import TemporaryDirectory

prelude = """import { Descriptor, Result, Schema } from '@typeonce/ritmo'
import type * as System from '@typeonce/ritmo/System'
const Dot = Descriptor.Tag("Generated/Dot")
const fragment = Schema.fragment({ components: { Dot } })
const Game = Schema.bind(fragment, Schema.defineRoot("Generated"))
const spawn = Game.System("Generated/Spawn", {
  commands: Game.System.commands(Game.System.spawns(Dot))
}, ({commands}) => { commands.spawn(Game.Command.spawn([Dot, {}])) })
const inspect = Game.System("Generated/Inspect", {}, () => {})
const runtime = Game.Runtime.make({services: Game.Runtime.services()}).value
const flush = Game.Schedule.applyDeferred()
type Equal<A, B> = [A, B] extends [B, A] ? true : false
type Assert<T extends true> = T
type Exhausted = System.SystemFailure<"Generated/Spawn", System.EntityIdExhausted>
"""
good = []
bad = {
    'duplicate': ('Game.Schedule(inspect, Game.Schedule(inspect))', 'duplicate system step: Generated/Inspect'),
    'repeated': ('const once = Game.Schedule(spawn, flush); Game.Schedule(once, once)', 'duplicate system step: Generated/Spawn'),
    'no-root': ('Schema.bind(fragment)', "Schema.bind takes the game's root last"),
    'no-permission': ('Game.System("Generated/Hidden", {}, ({commands}) => { commands.spawn(Game.Command.spawn([Dot, {}])) })',
                      'commands are not declared for this system'),
    'foreign': ('Schema.bind(fragment, Schema.defineRoot("Foreign")).Schedule(spawn, flush)', 'Foreign'),
    'wrong-return': ('Game.System("Generated/Value", {}, () => 42)', 'a system returns nothing'),
}
for i, part in enumerate(['spawn, flush', 'spawn, flush, inspect', 'inspect, spawn, flush']):
    for depth in [0, 1, 3, 6]:
        term = f'Game.Schedule({part})'
        for _ in range(depth):
            term = f'Game.Schedule({term})'
        name = f'spawn{i}depth{depth}'
        good.append(f'const {name} = runtime.tick({term})')
        good.append(f'type Proof{name} = Assert<Equal<typeof {name}, Result.Result<void, Exhausted>>>')
        bad[name] = (f'const result: Result.Result<void, never> = runtime.tick({term})', 'EntityIdExhausted')
good.extend(['const read = runtime.tick(Game.Schedule(Game.Schedule(inspect)))',
             'type ReadProof = Assert<Equal<typeof read, Result.Result<void, never>>>'])

Path('.bench').mkdir(exist_ok=True)
with TemporaryDirectory(dir='.bench') as work:
    root = Path(work)
    config = dict(extends='../../packages/core/bench/types/tsconfig.json', files=['good.ts', *[f'{k}.ts' for k in bad]])
    (root / 'tsconfig.json').write_text(json.dumps(config))
    (root / 'good.ts').write_text(prelude + '\n'.join(good))
    for name, (code, _) in bad.items():
        (root / (name + '.ts')).write_text(prelude + code)
    for version, cmd in [('6', ['node', 'node_modules/typescript6/lib/tsc.js']), ('7', ['node_modules/.bin/tsc'])]:
        result = run([*cmd, '-p', work, '--pretty', 'false', '--noErrorTruncation'], text=True, capture_output=True)
        assert result.returncode in (1, 2), (version, result.returncode, result.stderr[-400:])
        errors = re.split(r'(?=^.*?\.ts\(\d+,\d+\): error TS\d+:)', result.stdout, flags=re.M)
        seen = set()
        for message in errors:
            if not message.strip():
                continue
            match = re.search(r'([^/]+)\.ts\((\d+),\d+\): error (TS\d+):', message)
            assert match, message[:400]
            key, line, diagnostic = match.groups()
            assert int(line) == prelude.count('\n') + 1 and key in bad, message[-800:]
            assert bad[key][1] in message, (key, message[-800:])
            assert key not in seen
            seen.add(key)
            print(json.dumps(dict(compiler=version, case=key, diagnostic=diagnostic, fragment=bad[key][1])))
        assert seen == bad.keys(), (bad.keys() - seen)
