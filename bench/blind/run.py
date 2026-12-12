"""One fresh pair from BRIEF.md. Pass an absolute path to a packed core tarball.
Run at the repository root after building and installing the workspace.
The text fixtures are verbatim standalone strict TS submissions, outside
the workspace tsconfig and path aliases. Each trial uses the frozen oracle.
"""
import json
from pathlib import Path
from random import Random
from shutil import copyfile
from subprocess import run
import sys
from tempfile import TemporaryDirectory

repo = Path.cwd()
archive = Path(sys.argv[1]).resolve(strict=True)
with TemporaryDirectory(prefix="ritmo-blind-") as folder:
    root = Path(folder)
    (root / "package.json").write_text('{"private":true,"type":"module"}')

    def execute(*args, capture=False):
        return run(args, cwd=root, check=True, text=True, stdout=-1 if capture else sys.stderr).stdout

    execute("npm", "install", "--no-audit", "--no-fund", str(archive))
    execute("node", "--input-type=module", "-e",
            'if (!import.meta.resolve("@typeonce/ritmo").includes("/node_modules/@typeonce/ritmo/dist/")) throw Error("unpacked import")')
    for name in ["oracle.ts", "run.ts"]:
        copyfile(repo / "bench/games" / name, root / name)
    roles = ["ritmo", "direct"]
    for role in roles:
        (root / role).mkdir()
        copyfile(repo / "bench/blind" / (role + ".ts.txt"), root / role / "game.ts")
        execute(repo / "node_modules/.bin/tsc", "--ignoreConfig", "--noEmit", "--strict",
                "--target", "es2022", "--module", "nodenext", role + "/game.ts")
    loader = (repo / "node_modules/tsx/dist/loader.mjs").resolve(strict=True).as_uri()
    orders = [roles, roles[::-1]] * 3
    Random(90719).shuffle(orders)
    for trial, order in enumerate(orders):
        for index, role in enumerate(order):
            lines = execute("node", "--import", loader, "run.ts", role, str(trial), capture=True)
            rows = [json.loads(line) for line in lines.splitlines()]
            assert [r["kind"] for r in rows] == ["catch", "crowd", "arena"]
            for row in rows:
                assert len(row["samples"]) == 1200 and row["tag"] == role
                print(json.dumps(dict(**row, order=index)), flush=True)
