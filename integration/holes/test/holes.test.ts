/**
 * Stage 1A guardrail harness: runs the full game check (`tsc`, `oxlint` with
 * every `ritmo/*` rule on, and `ritmo-devtools lint`) over each fixture in
 * `integration/holes/*.ts`.
 *
 * - `enforced` fixtures MUST fail the check at their recorded layer with a
 *   message that names the fix.
 * - `enforced` fixtures with `reportedAs: "info"` get the finding, naming the
 *   fix, as an `info` lint, and pass the check (no warning).
 * - `hole` fixtures are marked `it.fails(...)`: they currently pass the check.
 *   Closing a hole flips its test so it must be promoted to `enforced`.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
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
  readonly checkOxlintConfig?: boolean
  /**
   * `"info"` for a devtools finding that is reported but must not fail the
   * check: the fixture gets the finding as `info` and no warning at all.
   */
  readonly reportedAs?: "info"
  readonly fixPattern: RegExp
}

const CASES: ReadonlyArray<CaseSpec> = [
  // ── Enforced baselines (proving all 3 layers work in the harness) ───────
  {
    file: "netcode-no-local-in-rewind.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /local state|resource|component/i
  },
  {
    file: "netcode-lockstep-unvalidated-save.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /needs a schema|Constructed|Transient/i
  },
  {
    file: "netcode-update-forwards-both-args.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /Expected 2 arguments/i
  },
  {
    file: "save-missing-encode-transform.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /~encode/i
  },
  {
    file: "render-plain-relation-as-hierarchy.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /Hierarchy|Descriptor\.Hierarchy|linkedDespawn|ordered/i
  },
  {
    file: "upgrade-013-dump-machine-current-string.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /no overlap|AnyValue|string/i
  },
  {
    file: "core-transition-exit-apply-deferred.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /applyDeferred/i
  },
  {
    file: "core-transition-schedule-apply-state-transitions.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /ApplyStateTransitionsStep|BoundTransitionEntry/i
  },
  {
    file: "enforced-oxlint-float-timer.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /Clock\.deadline|no-float-timers/i
  },
  {
    file: "enforced-oxlint-snapshot-result.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /handle-runtime-result|\.ok/i
  },
  {
    file: "upgrade-013-unchecked-snapshot-result-non-runtime-name.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /handle-runtime-result|\.ok/i
  },
  {
    file: "upgrade-023-kept-entity-from-earlier-run.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /no-kept-query-values|entity\.id/i
  },
  {
    file: "enforced-devtools-event-never-read.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /event-never-read/i
  },

  // ── Closed holes (now enforced at compile time!) ────────────────────────
  {
    file: "netcode-no-manual-checkpoint-rewind.ts",
    status: "enforced",
    layer: "type",
    flag: "2-APIS",
    fixPattern: /Property 'checkpoint' does not exist|Property 'rewind' does not exist/i
  },
  {
    file: "netcode-no-runtime-send.ts",
    status: "enforced",
    layer: "type",
    flag: "2-APIS",
    fixPattern: /Property 'send' does not exist/i
  },
  {
    file: "netcode-no-runtime-events.ts",
    status: "enforced",
    layer: "type",
    flag: "2-APIS",
    fixPattern: /session\.events/i
  },
  {
    file: "netcode-drop-invalid-seat.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /seat must be a whole number 0 or more/i
  },
  {
    file: "netcode-shared-channel-reserved-prefix.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /reserved for session framing/i
  },
  {
    file: "netcode-hidden-omitted.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /hidden is required|Property 'hidden' is missing/i
  },

  {
    file: "save-shape-change-without-migration.ts",
    status: "enforced",
    layer: "devtools",
    flag: "2-PLACES",
    runDevtools: true,
    fixPattern: /save-schema-changed|Snapshot\.migrations/i
  },
  {
    file: "save-ritmo-owned-schemas.ts",
    status: "eliminated",
    runDevtools: true,
    fixPattern: /save-schema-undescribable/i
  },
  {
    file: "save-shape-unpinned.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /save-schema-unpinned|Snapshot\.migrations/i
  },
  {
    file: "save-shape-undescribable-schema.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /save-schema-undescribable|Standard JSON Schema/i
  },
  {
    file: "save-schema-declare-field.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /save-schema-unconstrained Game\/Weapon: .*field "ready".*Schema\.refine\(Clock\.isDeadline\(step\)\)/
  },
  {
    file: "save-zod-custom-instead-of-refine.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /unknown|refine|z\.custom/i
  },
  {
    file: "save-migration-non-literal.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /literal|migration/i
  },

  {
    file: "save-module-variable-state.ts",
    status: "enforced",
    layer: "oxlint",
    runDevtools: true,
    fixPattern: /no-module-state-in-simulation|module|resource|local/i
  },
  {
    file: "core-rewindable-keep-current.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /no-module-state-in-simulation|current|rewindable/i
  },
  {
    file: "setup-missing-oxlint-rule.ts",
    status: "enforced",
    layer: "devtools",
    flag: "2-PLACES",
    runDevtools: true,
    checkOxlintConfig: true,
    fixPattern: /missing-oxlint-rule {2}ritmo\/use-clock-for-time\n.*\n {2}Add "ritmo\/use-clock-for-time": "error" to the "rules" of the overrides entry/
  },
  {
    file: "upgrade-011-object-values-input-snapshot.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /no-object-values-on-input-snapshot|snapshot\.actions|Object\.values/i
  },
  {
    file: "upgrade-023-restore-lagged-unchecked.ts",
    status: "enforced",
    layer: "oxlint",
    runDevtools: true,
    fixPattern: /check-stream-lagged|lagged/i
  },
  {
    file: "core-runtime-call-during-tick.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /no-runtime-call-in-system|tick|schedule|between/i
  },
  {
    file: "core-perf-rows-in-system.ts",
    status: "enforced",
    layer: "oxlint",
    flag: "2-APIS",
    runDevtools: true,
    fixPattern: /no-rows-in-system|rows|each/i
  },

  {
    file: "core-duplicate-system-in-schedule.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /duplicate|twice|once/i
  },
  {
    file: "core-transition-nested-apply-state-transitions.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /applyStateTransitions/i
  },
  {
    file: "core-runtime-checkpoints-invalid.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /checkpoints|positive/i
  },
  {
    file: "core-random-invalid-bounds.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /min|max|range|integer|bound/i
  },
  {
    file: "core-meta-invalid-range-or-empty.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /range|unit|hint|non-empty/i
  },
  {
    file: "core-inspector-returns-query-match.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /plain|query|match|data/i
  },
  {
    file: "core-runtime-services-any.ts",
    status: "enforced",
    layer: "type",
    fixPattern: /RuntimeServices|any/i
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
    file: "upgrade-023-transient-read-before-write.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /read-before-write|transient|restore/i
  },
  {
    file: "core-duplicate-machine-name.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /no-duplicate-name|duplicate|machine/i
  },
  {
    file: "core-duplicate-scope-name.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /no-duplicate-name|duplicate|scope/i
  },
  {
    file: "core-render-writes-saved-world.ts",
    status: "enforced",
    layer: "devtools",
    runDevtools: true,
    fixPattern: /render-writes-saved-world|render|saved|write|Random/i
  },
  {
    file: "core-mutate-world-value-in-place.ts",
    status: "enforced",
    layer: "oxlint",
    fixPattern: /no-mutate-after-write|mutate|set/i
  },
  {
    file: "core-constructed-numeric-record.ts",
    status: "enforced",
    layer: "devtools",
    flag: "2-APIS",
    runDevtools: true,
    reportedAs: "info",
    fixPattern: /^info use-numeric-record .*Descriptor\.NumericRecord.*equal value written again is not a change.*fingerprint changes too: add the next Snapshot\.migration\(n, \(save\) => save\)/i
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
    staleOxlintConfig?: unknown
  }
  const warnings: Array<string> = []
  if (mod.lintTarget) {
    const report = Lint.run(await mod.lintTarget())
    for (const lint of report.data.lints) {
      if (lint.severity === "warning" || spec.reportedAs === "info") {
        warnings.push(`${lint.severity} ${lint.code} ${lint.subject}: ${lint.message} (fix: ${lint.fix})`)
      }
    }
  }
  if (spec.checkOxlintConfig && mod.staleOxlintConfig !== undefined) {
    const tmp = mkdtempSync(join(tmpdir(), "ritmo-hole-oxlint-"))
    try {
      const fakeEntry = join(tmp, "lint.ts")
      writeFileSync(join(tmp, ".oxlintrc.json"), JSON.stringify(mod.staleOxlintConfig, null, 2))
      writeFileSync(
        fakeEntry,
        `import { HostClock, Schema } from "${join(repoRoot, "packages/core/src/index.ts")}"\n` +
        `const Root = Schema.defineRoot("Game")\n` +
        `const Game = Schema.bind(Schema.fragment({}), Root)\n` +
        `const update = Game.Schedule(Game.System("Game/Tick", {}, () => {}))\n` +
        `export const lintTarget = () => ({\n` +
        `  runtime: Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } }).value,\n` +
        `  schedules: { update }\n` +
        `})\n`
      )
      let combined = ""
      try {
        combined = execFileSync(
          join(repoRoot, "node_modules/.bin/tsx"),
          [join(repoRoot, "packages/devtools/src/cli.ts"), "lint", fakeEntry],
          { cwd: tmp, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
        )
      } catch (error) {
        const err = error as { stdout?: string; stderr?: string }
        combined = `${err.stdout ?? ""}\n${err.stderr ?? ""}`
        warnings.push(combined)
      }
      if (/missing-oxlint-rule|uncovered-simulation-module/i.test(combined) && warnings.length === 0) {
        warnings.push(combined)
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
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
        if (spec.reportedAs === "info") {
          expect(messages.filter((message) => !message.startsWith("info ")), `${spec.file} must pass the check`).toEqual([])
        }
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
