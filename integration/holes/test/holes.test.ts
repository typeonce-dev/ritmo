/**
 * Stage 1A guardrail harness: runs the full game check (`tsc`, `oxlint` with
 * every `ritmo/*` rule on, and `ritmo-devtools lint`) over each fixture in
 * `integration/holes/*.ts`.
 *
 * - `enforced` fixtures MUST fail the check at their recorded layer with a
 *   message that names the fix.
 * - `hole` fixtures are marked `it.fails(...)`: they currently pass the check.
 *   Closing a hole flips its test so it must be promoted to `enforced`.
 */
import { execFileSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { Lint } from "@typeonce/ritmo-devtools"
import ts from "typescript6"
import { describe, expect, it } from "vitest"

const holesDir = resolve(import.meta.dirname, "..")
const repoRoot = resolve(holesDir, "..", "..")

interface FixtureCheck {
  readonly tsc: ReadonlyArray<string>
  readonly oxlint: ReadonlyArray<string>
  readonly devtools: ReadonlyArray<string>
}

interface CaseSpec {
  readonly file: string
  readonly status: "enforced" | "eliminated" | "hole"
  readonly layer?: "type" | "oxlint" | "devtools"
  readonly flag?: "2-APIS" | "2-PLACES"
  readonly runDevtools?: boolean
  readonly fixPattern: RegExp
}

const CASES: ReadonlyArray<CaseSpec> = [
  // ── Enforced baselines (proving all 3 layers work in the harness) ───────
  {
    file: "upgrade-013-dump-machine-current-string.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /no overlap|AnyValue|string/i
  },
  {
    file: "enforced-oxlint-float-timer.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /Clock\.deadline|no-float-timers/i
  },
  {
    file: "enforced-oxlint-batch-count.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /queries\.enemies\.count\(\)/
  },
  {
    file: "enforced-oxlint-row-past-count.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /test `i < count`/
  },

  // ── Closed holes (now enforced at compile time!) ────────────────────────
  {
    file: "netcode-no-runtime-events.ts",
    status: "enforced",
    layer: "type",
    flag: "2-APIS",
    fixPattern: /session\.events/i
  },

  {
    file: "save-ritmo-owned-schemas.ts",
    status: "eliminated",
    runDevtools: true,
    fixPattern: /save-schema-undescribable/i
  },


  {
    file: "core-inspector-returns-query-match.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /plain|query|match|data/i
  },
  {
    file: "render-attach-two-params.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /move the two-parameter attach\(node, parent\) to attachChild\(node, parent\)/
  },
  {
    file: "render-attach-one-param.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /HierarchicalNodeRegistry|attachChild|hierarchy/i
  },
  {
    file: "browser-whole-device-as-service.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /SourceOf|snapshot|rebind|dispose/i
  },
  {
    file: "devtools-replay-hostclock-page-relative.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /WallClock|wallClockBrand|HostClock/i
  },
  {
    file: "devtools-replay-frozen-source.ts",
    status: "eliminated",
    fixPattern: /frozen|snapshot/i
  },

  {
    file: "upgrade-023-snapshot-queued-commands.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /queued-commands-unapplied|applyDeferred/i
  },
  {
    file: "upgrade-023-rendersync-written-renderable.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /rendersync-written-renderable|renderable|immutable|redrawOn/i
  },
  {
    file: "core-render-writes-saved-world.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /render-writes-saved-world|render|saved|write|Random/i
  },
  {
    file: "core-set-raw-result-dropped.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /schema-failure-unread Game\/LoadHealth: .*Game\/Health rejects.*Game\/Health was not written.*first issue: hp: .*fix: read ok of the Result/
  },
  {
    file: "core-batch-row-past-count.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /write-past-count Game\/Heal: Game\/Heal assigned row 3 of a Game\/Health column in a batch of 3 rows .*fix: in Game\/Heal, loop `for \(let i = 0; i < count; i\+\+\)`/
  },
  {
    file: "core-non-number-write.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /non-number-written Game\/ClearCooldown: Game\/ClearCooldown wrote null to Game\/Cooldown .*so 0 was stored instead.*fix: write a number in Game\/ClearCooldown/
  }
]

// ── Batch check runner (runs tsc once + oxlint once across all fixtures) ──

function runTscBatch(files: ReadonlyArray<string>): Map<string, Array<string>> {
  const configPath = join(repoRoot, "tsconfig.json")
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot)
  const program = ts.createProgram({
    rootNames: files,
    options: { ...parsed.options, noEmit: true, incremental: false, composite: false }
  })
  const byFile = new Map<string, Array<string>>()
  for (const file of files) {
    const sf = program.getSourceFile(file)
    if (!sf) continue
    const diags = [
      ...program.getSyntacticDiagnostics(sf),
      ...program.getSemanticDiagnostics(sf)
    ]
    byFile.set(
      file,
      diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "))
    )
  }
  return byFile
}

function runOxlintBatch(files: ReadonlyArray<string>): Map<string, Array<string>> {
  const byFile = new Map<string, Array<string>>(files.map((f) => [f, []]))
  let stdout = ""
  try {
    stdout = execFileSync(
      join(repoRoot, "node_modules/.bin/oxlint"),
      ["-c", join(holesDir, ".oxlintrc.json"), "--format", "json", ...files],
      { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
    )
  } catch (error) {
    stdout = (error as { stdout?: string }).stdout ?? ""
  }
  const parsed = JSON.parse(stdout || "{}") as {
    diagnostics?: ReadonlyArray<{ filename?: string; code?: string; message?: string }>
  }
  for (const diag of parsed.diagnostics ?? []) {
    if (!diag.filename) continue
    const abs = resolve(repoRoot, diag.filename)
    const list = byFile.get(abs)
    if (list) list.push(`${diag.code ?? ""}: ${diag.message ?? ""}`)
  }
  return byFile
}

async function runDevtoolsCheck(spec: CaseSpec, absFile: string): Promise<Array<string>> {
  if (!spec.runDevtools) return []
  const mod = (await import(pathToFileURL(absFile).href)) as {
    lintTarget?: () => Lint.Target<any, any> | Promise<Lint.Target<any, any>>
  }
  const warnings: Array<string> = []
  if (mod.lintTarget) {
    const report = Lint.run(await mod.lintTarget())
    for (const lint of report.data.lints) {
      if (lint.severity === "warning") {
        warnings.push(`${lint.code} ${lint.subject}: ${lint.message} (fix: ${lint.fix})`)
      }
    }
  }
  return warnings
}

const fixtureFiles = CASES.map((c) => join(holesDir, c.file))
const tscByFile = runTscBatch(fixtureFiles)
const oxlintByFile = runOxlintBatch(fixtureFiles)

describe("Stage 1A prose-rule guardrails and holes", () => {
  it("every fixture file in integration/holes/ is registered in CASES", () => {
    const onDisk = readdirSync(holesDir).filter((f) => f.endsWith(".ts")).sort()
    const registered = CASES.map((c) => c.file).sort()
    expect(onDisk).toEqual(registered)
  })

  for (const spec of CASES) {
    const absFile = join(holesDir, spec.file)
    const run = async (): Promise<FixtureCheck> => ({
      tsc: tscByFile.get(absFile) ?? [],
      oxlint: oxlintByFile.get(absFile) ?? [],
      devtools: await runDevtoolsCheck(spec, absFile)
    })

    if (spec.status === "enforced") {
      it(`enforced [${spec.layer}]: ${spec.file}`, async () => {
        const result = await run()
        const messages =
          spec.layer === "type" ? result.tsc
          : spec.layer === "oxlint" ? result.oxlint
          : result.devtools
        expect(messages.length, `expected ${spec.layer} diagnostic for ${spec.file}`).toBeGreaterThan(0)
        expect(messages.join("\n")).toMatch(spec.fixPattern)
      })
    } else if (spec.status === "eliminated") {
      it(`eliminated (restriction removed; now valid & works): ${spec.file}`, async () => {
        const result = await run()
        expect([...result.tsc, ...result.oxlint, ...result.devtools]).toEqual([])
        // Import and verify the fixture runs cleanly without throwing.
        await expect(import(pathToFileURL(absFile).href)).resolves.toBeDefined()
      })
    } else {
      it(`clean hole fixture (no unintended diagnostics): ${spec.file}`, async () => {
        const result = await run()
        const all = [...result.tsc, ...result.oxlint, ...result.devtools]
        for (const msg of all) {
          expect(msg, `unintended diagnostic in ${spec.file}`).toMatch(spec.fixPattern)
        }
      })
      it.fails(`hole${spec.flag ? ` [${spec.flag}]` : ""}: ${spec.file}`, async () => {
        const result = await run()
        const all = [...result.tsc, ...result.oxlint, ...result.devtools]
        expect(all.length, `hole ${spec.file} passed tsc, oxlint, and ritmo-devtools lint`).toBeGreaterThan(0)
        expect(all.join("\n")).toMatch(spec.fixPattern)
      })
    }
  }
})
