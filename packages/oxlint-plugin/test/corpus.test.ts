/**
 * The false-positive guarantee of the rules about query batches: they run
 * over the repository's own code, and what they report is exactly the list
 * below. Game code is written by agents for a human who does not read it, so
 * a rule that reports correct code is a bug in the rule. A report this file
 * does not list fails the test; then either the code is wrong (fix it), it is
 * wrong on purpose (list it, with the reason), or the rule is wrong (tighten
 * the rule: a false positive is never listed).
 *
 * The corpus is every tracked `.ts`, `.tsx`, and `.mts` file, the code fences
 * of every tracked `.md` and `.mdx` file, and the fences of JSDoc comments.
 * `oxlint` itself runs the plugin, as a game runs it.
 *
 * The repository alone reads the number of batches five times, so
 * `corpus/correct` adds game systems that are right and that each rule once
 * reported, or could: they compile against `@typeonce/ritmo` with the rest of
 * the tests, the rules must report nothing in them, and the analysis must
 * have seen what they hold. A correct shape a rule is found to report goes
 * there with the fix.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"

import { afterAll, describe, expect, it } from "vitest"

const repo = resolve(import.meta.dirname, "../../..")

/** The rules about batches, each as the corpus holds it. */
const rules = [
  "no-batch-count-as-entity-count",
  "no-row-index-past-count",
  "no-kept-query-values",
  "no-mutate-after-write",
  "no-state-spread",
  "no-infinity-in-simulation-data"
] as const
// `no-rows-in-system` is not here: it does not read batches (it reports every `rows()` in a system, which is slower
// and not wrong), and the repository calls `rows()` on purpose in tests, benches, and type tests.

/**
 * `no-infinity-in-simulation-data` also reads object and array literals,
 * which tests fill with `NaN` on purpose (about fifty times) to see a schema
 * reject it. That check is older than batches and is not what this file
 * guards: only its reports of a write to a column count here, a literal
 * written to one included (`position[i] = { x: NaN }`).
 */
const isCounted = (rule: string, message: string): boolean =>
  rule !== "no-infinity-in-simulation-data" || message.includes("writes Infinity or NaN to a component")

interface Allowed {
  readonly rule: (typeof rules)[number]
  readonly file: string
  /** The reported line, trimmed: a line number would break on every edit above it. */
  readonly line: string
  readonly why: string
}

const readme = "packages/oxlint-plugin/README.md"

/** Every report the rules make over the corpus. Each is wrong on purpose; none is correct code. */
const allowed: ReadonlyArray<Allowed> = [
  // The README's own examples of what each rule reports.
  { rule: "no-batch-count-as-entity-count", file: readme, line: "resources.alive.set(queries.enemies.each().length)          // reported", why: "The rule's example: a number of batches stored as a number of enemies." },
  { rule: "no-batch-count-as-entity-count", file: readme, line: "if (queries.enemies.each().length >= limit) spawnBoss()     // reported", why: "The rule's example: a number of batches compared with a number of enemies." },
  { rule: "no-batch-count-as-entity-count", file: readme, line: "const perEnemy = budget / batches.length                    // reported", why: "The rule's example: a share per enemy divided by the number of batches." },
  { rule: "no-row-index-past-count", file: readme, line: "for (let i = 0; i <= count; i++) hp[i] = 0                // reported: `i === count` is past the batch", why: "The rule's example: a loop that reaches row `count`." },
  { rule: "no-row-index-past-count", file: readme, line: "for (let i = count; i >= 0; i--) hp[i] = 0                // reported: starts past the batch", why: "The rule's example: a loop that starts at row `count`." },
  { rule: "no-row-index-past-count", file: readme, line: "for (let j = 0; j < b.count; j++) hit(a.box[i]!, b.box[i]!)   // reported: `b.box` at a row of `a`", why: "The rule's example: one batch's column at the row of another." },
  { rule: "no-kept-query-values", file: readme, line: "local.batch = queries.targets.each()[0]            // reported", why: "The rule's example: a batch stored in `local`." },
  { rule: "no-infinity-in-simulation-data", file: readme, line: "for (let i = 0; i < count; i++) range[i] = Infinity            // reported", why: "The rule's example: Infinity written to a batch's column." },

  // The fixtures `integration/holes` runs to see a game's check fail on each rule.
  { rule: "no-batch-count-as-entity-count", file: "integration/holes/enforced-oxlint-batch-count.ts", line: "const alive = queries.enemies.each().length", why: "The fixture that proves a game's lint reports this rule." },
  { rule: "no-row-index-past-count", file: "integration/holes/enforced-oxlint-row-past-count.ts", line: "for (let i = 0; i <= count; i++) {", why: "The fixture that proves a game's lint reports this rule." },

  // Core's tests of what the runtime does with a batch kept past its run: the mistake is the subject of each test.
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.batch.test.ts", line: "keptBatch = batch", why: "Keeps a batch to check that reading it after the run throws." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.batch.test.ts", line: "for (const batch of queries.all.each()) leaked = batch", why: "Leaks a batch to check that it is rejected once its run is over." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.data.test.ts", line: "kept = queries.h.each()[0]!", why: "Captures a batch for another system to use, which the runtime must reject." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.data.test.ts", line: "keptBatch ??= first", why: "Keeps a batch from an earlier run to exercise the stale-run check." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.each-by-id.test.ts", line: "leaked = batch", why: "Keeps a batch `eachById` handed out, to exercise the stale-run check after the run." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.kept-entity.test.ts", line: "local.batch = first", why: "Keeps a batch in `local` to show what a later run reads through it." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.kept-entity.test.ts", line: "batch = first", why: "Keeps a batch in a closure across a restore to show what a later run reads through it." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.sparse-ids.test.ts", line: "expiredBatch = () => batch.value[0]!", why: "Keeps a closure over a batch to check that an expired one is rejected." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.staged-writes.test.ts", line: "kept.push({ hp: batch.hp, note: batch.note, x: batch.pos.x, count: batch.count })", why: "Keeps the columns of a staged batch to check that a later run's assignments into them write nothing." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.storage-model.test.ts", line: "keptBatchRead = () => batch.x[0]!", why: "Keeps a closure over a batch (in `Keep`) that the model test expects to go stale." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.storage-model.test.ts", line: "keptBatchRead = () => batch.x[0]!", why: "The same closure, kept again by `UseKept` after each check." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.storage.test.ts", line: "batches.push(batch)", why: "Collects the batch of every run to check that the runtime hands the same object out again." },

  // Tests that write NaN to a column on purpose: to see the transaction restore it, and to see devtools warn of it.
  { rule: "no-infinity-in-simulation-data", file: "packages/core/test/Runtime.data.test.ts", line: "for (let i = 0; i < count; i++) health[i] = NaN", why: "Writes NaN to a column so that the update fails and its chunks are restored." },
  { rule: "no-infinity-in-simulation-data", file: "packages/devtools/test/Labels.test.ts", line: "for (let i = 0; i < count; i++) position[i] = { x: Number.NaN }", why: "Writes NaN to a component so that the session's `non-finite-value` warning names the entity." },
  { rule: "no-infinity-in-simulation-data", file: "packages/devtools/test/SaveBreakingValue.test.ts", line: "for (let i = 0; i < count; i++) health[i] = Number.NaN", why: "Writes NaN to a saved component to check that the session reports it once, as `non-finite-value` and not also as `save-breaking-value`." },
  { rule: "no-infinity-in-simulation-data", file: "packages/devtools/test/Session.test.ts", line: "for (let i = 0; i < count; i++) velocity[i] = { x: 0 / 0 }", why: "Writes NaN to a component to count the session's `non-finite-value` warnings." },

  // Tests of the debug runtime's `write-past-count` lint and of the entity state index defect: the row past `count`
  // is the subject of each. The loops written the way this rule reads are the ones the lint must also find when run.
  { rule: "no-row-index-past-count", file: "packages/core/test/Runtime.past-count.test.ts", line: "for (let i = 0; i <= count; i++) hp[i] = hp[i]! + 10", why: "Assigns row `count` of a number column to check that the debug runtime lists the system." },
  { rule: "no-row-index-past-count", file: "packages/core/test/Runtime.past-count.test.ts", line: "for (let i = 0; i <= count; i++) y[i] = 5", why: "Assigns row `count` of a struct field's column to check that the lint names the field." },
  { rule: "no-row-index-past-count", file: "packages/core/test/Runtime.past-count.test.ts", line: "for (let i = 0; i <= count; i++) note[i] = { hits: pass }", why: "Assigns row `count` of an array column in a filtered query's copy, three times in one run, to check that the lint lists it once." },
  { rule: "no-row-index-past-count", file: "packages/core/test/Runtime.past-count.test.ts", line: "for (let i = 0; i <= count; i++) hp[i] = 7", why: "Assigns row `count` of a number column whose storage is full, which the typed array drops: a write the lint is documented not to see." },
  { rule: "no-row-index-past-count", file: "packages/devtools/test/ColumnWrites.test.ts", line: "for (let i = 0; i <= count; i++) hp[i] = hp[i]! + 1", why: "Assigns row `count` so that a session's report and `Lint.run` carry the `write-past-count` lint." },
  { rule: "no-infinity-in-simulation-data", file: "packages/core/test/Runtime.past-count.test.ts", line: "for (const { count, hp } of queries.units.each()) hp[count] = Number.NaN", why: "Writes NaN to row `count` to check that the lint tells a NaN that was written from one that was there." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.past-count.test.ts", line: "kept = note", why: "Keeps a column so that a later run writes past `count` through it, which the lint must not blame on the next system that takes the column." },
  { rule: "no-kept-query-values", file: "packages/core/test/Runtime.entity-state-rows.test.ts", line: "for (const { mode } of queries.direct.each()) kept = mode", why: "Keeps an entity state column to check that the stale-run defect comes before the one for an index outside the rows." }
]

interface Diagnostic {
  readonly message: string
  readonly code?: string
  readonly filename: string
  readonly labels?: ReadonlyArray<{ readonly span: { readonly line: number } }>
}

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter((file) => file !== "")
const sources = tracked.filter((file) => /\.(ts|tsx|mts)$/.test(file) && !file.endsWith(".d.ts"))
const documents = tracked.filter((file) => /\.(md|mdx)$/.test(file))

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "ritmo-corpus-")))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

const texts = new Map<string, ReadonlyArray<string>>()
const linesOf = (file: string): ReadonlyArray<string> => {
  let lines = texts.get(file)
  if (lines === undefined) {
    lines = readFileSync(join(repo, file), "utf8").split("\n")
    texts.set(file, lines)
  }
  return lines
}

/** Fences written out as files, by the path `oxlint` reports them under. */
const fences = new Map<string, string>()
const opening = /^\s*```(ts|tsx|typescript|js|javascript)\b/
const closing = /^\s*```\s*$/

/**
 * Writes the fences of `file` out, one file each, padded so that a line of
 * the fence has the number it has in `file`. In a source file only comment
 * lines (` * ...`) are read, which is where JSDoc examples are.
 */
const extract = (file: string, comment: boolean): void => {
  let block: { readonly start: number; readonly tsx: boolean; readonly lines: Array<string> } | undefined
  for (const [index, raw] of linesOf(file).entries()) {
    const line = comment ? /^\s*\*\s?(.*)$/.exec(raw)?.[1] : raw
    if (line === undefined) {
      block = undefined
      continue
    }
    if (block === undefined) {
      const lang = opening.exec(line)?.[1]
      if (lang !== undefined) block = { start: index + 1, tsx: lang === "tsx", lines: [] }
    } else if (closing.test(line)) {
      const to = join(scratch, `${file}__L${block.start}.${block.tsx ? "tsx" : "ts"}`)
      mkdirSync(dirname(to), { recursive: true })
      writeFileSync(to, `${"\n".repeat(block.start)}${block.lines.join("\n")}\n`)
      fences.set(to, file)
      block = undefined
    } else block.lines.push(line)
  }
}
for (const file of documents) extract(file, false)
for (const file of sources) extract(file, true)

const config = join(scratch, "oxlintrc.json")
writeFileSync(config, JSON.stringify({
  jsPlugins: [join(repo, "packages/oxlint-plugin/src/index.ts"), join(import.meta.dirname, "corpus/seen.ts")],
  categories: { correctness: "off" },
  rules: { ...Object.fromEntries(rules.map((rule) => [`ritmo/${rule}`, "error"])), "corpus/seen": "error" }
}))

const run = (): ReadonlyArray<Diagnostic> => {
  let stdout: string
  try {
    stdout = execFileSync(
      join(repo, "node_modules/.bin/oxlint"),
      ["-c", config, "--disable-nested-config", "--format", "json", ...sources, ...(fences.size > 0 ? [scratch] : [])],
      { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] }
    )
  } catch (error) {
    // oxlint exits with 1 when it reports anything, and `corpus/seen` always does.
    stdout = (error as { stdout?: string }).stdout ?? ""
  }
  return (JSON.parse(stdout) as { readonly diagnostics: ReadonlyArray<Diagnostic> }).diagnostics
}

const started = Date.now()
const diagnostics = run()
const elapsed = Date.now() - started

/** The fixtures of correct code, written for the rules: `corpus/correct`. */
const correct = "packages/oxlint-plugin/test/corpus/correct/"

const seen: Record<string, number> = {}
/** What the analysis recognised in the fixtures of correct code alone. */
const seenInCorrect: Record<string, number> = {}
const reports: Array<string> = []
const unparsedFences = new Set<string>()
const unparsedSources = new Set<string>()
const show = (rule: string, file: string, line: string): string => `${rule} | ${file} | ${line}`

for (const diagnostic of diagnostics) {
  const path = resolve(repo, diagnostic.filename)
  const fence = fences.get(path)
  const file = fence ?? relative(repo, path)
  // A diagnostic with no rule is the parser's: the file was not linted.
  if (diagnostic.code === undefined) {
    if (fence === undefined) unparsedSources.add(file)
    else unparsedFences.add(relative(scratch, path))
    continue
  }
  if (diagnostic.code === "corpus(seen)") {
    seen[diagnostic.message] = (seen[diagnostic.message] ?? 0) + 1
    if (file.startsWith(correct)) seenInCorrect[diagnostic.message] = (seenInCorrect[diagnostic.message] ?? 0) + 1
    continue
  }
  const rule = /^ritmo\((.*)\)$/.exec(diagnostic.code)?.[1] ?? diagnostic.code
  if (!isCounted(rule, diagnostic.message)) continue
  const line = diagnostic.labels?.[0]?.span.line ?? 0
  reports.push(show(rule, file, (linesOf(file)[line - 1] ?? "").replace(/^\s*\*\s?/, "").trim()))
}

/** What to do about a report set that is not the list, said where the failure is read. */
const explain = (): string => {
  const listed = allowed.map(({ rule, file, line }) => show(rule, file, line))
  const left = [...listed]
  const unlisted = reports.filter((report) => {
    const at = left.indexOf(report)
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
  return [
    "The rules about batches report something this file does not list, or no longer report something it lists.",
    ...unlisted.map((report) => `  reported, not listed: ${report}`),
    ...left.map((report) => `  listed, not reported: ${report}`),
    "For each line reported and not listed, decide which of three it is:",
    "  1. The code is wrong (a true bug): fix the code.",
    "  2. The code is wrong on purpose (a test of the mistake, a rule's own example): add it to `allowed` with the reason.",
    "  3. The code is right (a false positive): the rule is wrong. Tighten the rule, add the shape to its test's `valid` cases",
    "     and to `test/corpus/correct`, and never add it to `allowed`.",
    "For a line listed and not reported: the code changed (update or remove the entry), or the rule stopped catching it",
    "(decide whether that miss is meant)."
  ].join("\n")
}

describe("the rules about batches, over the repository's own code", () => {
  it("report exactly the listed lines", () => {
    expect([...reports].sort(), explain()).toEqual(allowed.map(({ rule, file, line }) => show(rule, file, line)).sort())
  })

  it("report nothing in the fixtures of correct code", () => {
    // Every report is in `reports`, and none of `allowed` is in `corpus/correct`: this names the guarantee by itself.
    expect(reports.filter((report) => report.includes(` | ${correct}`)), explain()).toEqual([])
    expect(allowed.filter((entry) => entry.file.startsWith(correct))).toEqual([])
  })

  it("saw the fixtures of correct code: what each rule judges is there", () => {
    // Floors under what `corpus/correct` holds today (printed below). `batches-length` is the read
    // `no-batch-count-as-entity-count` judges; the repository's own code has about five.
    console.log(`corpus/correct: seen ${JSON.stringify(seenInCorrect)}`)
    expect(seenInCorrect["batches-length"]).toBeGreaterThanOrEqual(30)
    expect(seenInCorrect["each"]).toBeGreaterThanOrEqual(40)
    expect(seenInCorrect["count-loop"]).toBeGreaterThanOrEqual(15)
    expect(seenInCorrect["loop-to-count"]).toBeGreaterThanOrEqual(1)
    expect(seenInCorrect["column-write"]).toBeGreaterThanOrEqual(8)
    expect(seenInCorrect["non-finite"]).toBeGreaterThanOrEqual(7)
    expect(seenInCorrect["spread-tag"]).toBeGreaterThanOrEqual(5)
  })

  it("list every report with its reason", () => {
    for (const entry of allowed) expect(entry.why.length, show(entry.rule, entry.file, entry.line)).toBeGreaterThan(20)
  })

  it("saw the corpus: the analysis under the rules recognised its batches", () => {
    // Floors, well under what the repository holds today (printed below): reporting nothing must not mean seeing nothing.
    console.log(`corpus: ${sources.length} files, ${fences.size} fences (${unparsedFences.size} not parsed), seen ${JSON.stringify(seen)}, ${reports.length} reports, oxlint ${elapsed} ms`)
    expect(sources.length).toBeGreaterThan(500)
    expect(fences.size).toBeGreaterThan(250)
    expect(seen["each"]).toBeGreaterThan(300)
    expect(seen["count-loop"]).toBeGreaterThan(200)
    expect(seen["column-read"]).toBeGreaterThan(200)
    expect(seen["column-write"]).toBeGreaterThan(100)
  })

  it("parsed the corpus: every source file, and all but a few fences", () => {
    expect([...unparsedSources]).toEqual([])
    // A fence that does not parse is not linted. Those are fragments (a line of JSON, a diff, two alternatives that
    // declare one name twice); the count is held down so that a change cannot hide the fences from the rules.
    expect(unparsedFences.size).toBeLessThan(40)
  })
})
