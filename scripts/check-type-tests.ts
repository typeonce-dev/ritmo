/**
 * Type tests must say which error they expect. TSTyche checks the text after
 * `// @ts-expect-error` against the actual compiler error, so a test cannot
 * pass because of an unrelated mistake (a typo, a renamed API, a missing
 * import). A trailing `!` switches that check off, so it is not allowed.
 * Messages must also not quote absolute paths, which differ between machines.
 *
 * TSTyche runs TypeScript 5.9 and 6.0, which print the error of every
 * overload. TypeScript 7 prints only the last overload's, so a message that
 * names the fix there can be missing in 7. The files in `typescript7` are
 * compiled with TypeScript 7 too: each `// @ts-expect-error <fragment>` in
 * them must be in the error TypeScript 7 reports on the line below it.
 *
 *   node --import tsx scripts/check-type-tests.ts
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"

const root = join(import.meta.dirname, "..", "packages")
const offenders: Array<string> = []
const machinePaths: Array<string> = []

const walk = (directory: string): void => {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) walk(path)
    else if (/\.tst\.tsx?$/.test(name)) {
      readFileSync(path, "utf8").split("\n").forEach((line, index) => {
        if (/@ts-expect-error!/.test(line)) offenders.push(`${path}:${index + 1}`)
        if (/@ts-expect-error .*(\/Users\/|\/home\/|[A-Z]:\\)/.test(line)) machinePaths.push(`${path}:${index + 1}`)
      })
    }
  }
}

for (const name of readdirSync(root)) {
  const dtslint = join(root, name, "dtslint")
  try {
    if (statSync(dtslint).isDirectory()) walk(dtslint)
  } catch {
    // Packages without type tests.
  }
}

if (machinePaths.length > 0) {
  console.error(
    [
      "Expected error messages must not quote absolute paths (they differ on other machines); cut the fragment before the path:",
      ...machinePaths.map((line) => `  ${line}`)
    ].join("\n")
  )
}
if (offenders.length > 0) {
  console.error(
    [
      "Type tests must state the expected error: write `// @ts-expect-error <fragment of the message>`",
      "(or use `expect(fn).type.not.toBeCallableWith(...)`) instead of `// @ts-expect-error!`:",
      ...offenders.map((offender) => `  ${offender}`)
    ].join("\n")
  )
}
if (offenders.length > 0 || machinePaths.length > 0) process.exit(1)
console.log("type tests: every expected error states its message")

// ── TypeScript 7 ───────────────────────────────────────────────────────

// The type tests of `Descriptor.ConstructedComponent`, whose last overload exists to carry its fixes in TypeScript 7.
const typescript7 = ["packages/core/dtslint/Data.tst.ts", "packages/core/dtslint/FixMessages.tst.ts"]

const repo = join(root, "..")
const outDir = join(repo, ".type-tests-typescript7")
const expected: Array<{ readonly file: string; readonly copy: string; readonly line: number; readonly fragment: string }> = []
rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
for (const file of typescript7) {
  const copy = basename(file)
  // The copy has no `@ts-expect-error`, so the compiler prints what each one hides. Lines keep their numbers.
  const lines = readFileSync(join(repo, file), "utf8").split("\n").map((line, index) => {
    const match = /^\s*\/\/ @ts-expect-error (.+)$/.exec(line)
    if (match === null) return line
    expected.push({ file, copy, line: index + 2, fragment: match[1]!.trim() })
    return ""
  })
  writeFileSync(join(outDir, copy), lines.join("\n"))
}
writeFileSync(join(outDir, "tsconfig.json"), `${JSON.stringify({
  extends: "../tsconfig.tstyche.json",
  include: [],
  files: typescript7.map((file) => basename(file)),
  compilerOptions: { rootDir: "..", composite: false, incremental: false, declaration: false, declarationMap: false, sourceMap: false }
}, null, 2)}\n`)

let output = ""
try {
  execFileSync(join(repo, "node_modules", ".bin", "tsc"), ["-p", join(outDir, "tsconfig.json"), "--pretty", "false"], {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  })
} catch (error) {
  const failed = error as { stdout?: string; stderr?: string }
  output = `${failed.stdout ?? ""}${failed.stderr ?? ""}`
  if (output.trim() === "") throw error
} finally {
  rmSync(outDir, { recursive: true, force: true })
}

// The errors of each line of each copy, with the indented lines that continue them.
const reported = new Map<string, string>()
let current: string | undefined
for (const raw of output.split("\n")) {
  const match = /^(.*?)\((\d+),\d+\): error TS\d+: (.*)$/.exec(raw)
  if (match !== null) {
    current = `${basename(match[1]!)}:${match[2]}`
    reported.set(current, `${reported.get(current) ?? ""}${match[3]}\n`)
  } else if (current !== undefined && raw.startsWith(" ")) {
    reported.set(current, `${reported.get(current)}${raw.trim()}\n`)
  }
}

const missing = expected.filter((each) => !(reported.get(`${each.copy}:${each.line}`) ?? "").includes(each.fragment))
if (missing.length > 0) {
  console.error(
    [
      "TypeScript 7 does not print these expected errors. It prints only the last overload's error, so the message",
      "naming the fix must be the one the last overload gives (TSTyche checks TypeScript 5.9 and 6.0 only):",
      ...missing.flatMap((each) => [
        `  ${each.file}:${each.line - 1}: ${each.fragment}`,
        ...(reported.get(`${each.copy}:${each.line}`) ?? "no error on that line").trimEnd().split("\n").map((line) => `      ${line}`)
      ])
    ].join("\n")
  )
  process.exit(1)
}
console.log(`type tests: TypeScript 7 prints all ${expected.length} expected errors of ${typescript7.map((file) => basename(file)).join(" and ")}`)
