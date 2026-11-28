/**
 * Standing breaking-changeset gate:
 *
 * Every changeset in `.changeset/*.md` whose body announces a breaking change
 * must carry a matching old-usage fixture in `.changeset/breaking/<slug>.ts`
 * (or an explicit `<!-- breaking-check: skip <reason> -->` directive for a
 * runtime-only change that cannot be caught by TypeScript).
 *
 * Each fixture file is compiled against the workspace packages by name
 * (resolved through `package.json` `exports`, as a game compiles it). Sections
 * separated by `// ---case <label>---` (or the whole file when unsplit) are
 * each required to FAIL type-checking; if any old usage still compiles cleanly,
 * this script exits with 1.
 *
 *   node --import tsx scripts/check-breaking-changesets.ts
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import ts from "typescript6"

const root = join(import.meta.dirname, "..")
const changesetDir = join(root, ".changeset")
const fixturesDir = join(changesetDir, "breaking")
const outDir = join(root, ".breaking-check")
const skipDirective = /<!--\s*breaking-check:\s*skip\b\s*(.*?)\s*-->/
const caseHeader = /^\/\/\s*---case\s+(.+?)---\s*$/

const problems: Array<string> = []
const skipped: Array<string> = []

interface CaseEntry {
  readonly slug: string
  readonly label: string
  readonly fileName: string
  readonly code: string
}

const cases: Array<CaseEntry> = []

const changesets = readdirSync(changesetDir)
  .filter((name) => name.endsWith(".md") && name !== "README.md")
  .sort()

for (const name of changesets) {
  const path = join(changesetDir, name)
  const text = readFileSync(path, "utf8")
  const body = text.replace(/^---[\s\S]*?---\s*/, "")
  if (!/\bbreaking\b/i.test(body)) continue

  const slug = basename(name, ".md")
  const skip = skipDirective.exec(body)
  if (skip !== null) {
    const reason = skip[1]!.trim()
    if (reason === "") problems.push(`.changeset/${name}: breaking-check: skip needs a reason`)
    else skipped.push(`.changeset/${name}: ${reason}`)
    continue
  }

  const fixturePath = join(fixturesDir, `${slug}.ts`)
  if (!existsSync(fixturePath)) {
    problems.push(
      `.changeset/${name}: breaking changeset has no old-usage fixture at .changeset/breaking/${slug}.ts ` +
        `(add one proving the old API no longer compiles, or document <!-- breaking-check: skip <reason> -->)`
    )
    continue
  }

  const source = readFileSync(fixturePath, "utf8")
  const lines = source.split("\n")
  const shared: Array<string> = []
  const sections: Array<{ readonly label: string; readonly lines: Array<string> }> = []
  let current: { readonly label: string; readonly lines: Array<string> } | undefined

  for (const line of lines) {
    const match = caseHeader.exec(line)
    if (match !== null) {
      current = { label: match[1]!.trim(), lines: [] }
      sections.push(current)
    } else if (current === undefined) {
      shared.push(line)
    } else {
      current.lines.push(line)
    }
  }

  if (sections.length === 0) {
    const fileName = `${slug}.ts`
    cases.push({ slug, label: "default", fileName, code: `${source}\nexport {}\n` })
  } else {
    sections.forEach((section, index) => {
      const fileName = `${slug}-${String(index).padStart(2, "0")}.ts`
      cases.push({
        slug,
        label: section.label,
        fileName,
        code: `${[...shared, ...section.lines].join("\n")}\nexport {}\n`
      })
    })
  }
}

if (cases.length > 0) {
  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, "package.json"), `${JSON.stringify({ type: "module" }, null, 2)}\n`)
  const tsconfigPath = join(outDir, "tsconfig.json")
  writeFileSync(
    tsconfigPath,
    `${JSON.stringify(
      {
        extends: "../tsconfig.json",
        compilerOptions: {
          rootDir: "..",
          composite: false,
          incremental: false,
          declaration: false,
          declarationMap: false,
          sourceMap: false,
          noEmit: true,
          paths: {},
          types: ["node"]
        },
        references: [],
        include: [],
        files: cases.map((entry) => entry.fileName)
      },
      null,
      2
    )}\n`
  )
  for (const entry of cases) {
    writeFileSync(join(outDir, entry.fileName), entry.code)
  }

  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, outDir)
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options })

  for (const entry of cases) {
    const sf = program.getSourceFile(join(outDir, entry.fileName))
    if (sf === undefined) {
      problems.push(`.changeset/breaking/${entry.slug}.ts [${entry.label}]: failed to load generated file`)
      continue
    }
    const diagnostics = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)]
    if (diagnostics.length === 0) {
      problems.push(
        `.changeset/breaking/${entry.slug}.ts [${entry.label}]: old usage still compiles cleanly! ` +
          `Either the breaking change was weakened or the fixture no longer reproduces the old usage.`
      )
    }
  }

  rmSync(outDir, { recursive: true, force: true })
}

if (problems.length > 0) {
  console.error(problems.join("\n"))
  console.error(`\nbreaking-changesets: ${cases.length} case(s) checked, ${problems.length} problem(s).`)
  process.exit(1)
}

console.log(`breaking-changesets: ${cases.length} old-usage case(s) across ${new Set(cases.map((c) => c.slug)).size} breaking changeset(s) all rejected as expected (${skipped.length} skipped)`)
for (const line of skipped) console.log(`  skipped ${line}`)
