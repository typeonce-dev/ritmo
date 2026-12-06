import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"

import type * as SkillLinkModule from "../src/internal/skillLink.ts"

// The check is internal to the CLI (the package exports no `internal/*`): load its source, and spawn the CLI for one case.
const SkillLink = await import(new URL("../src/internal/skillLink.ts", import.meta.url).href) as typeof SkillLinkModule

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const fixture = new URL("./fixtures/lint-entry.ts", import.meta.url).href

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A fresh project folder set up by `prepare`, with the skill link check run in it. */
const lintProject = (prepare: (dir: string) => void = () => {}): { readonly status: number; readonly output: string } => {
  const dir = mkdtempSync(join(tmpdir(), "ritmo-skill-"))
  dirs.push(dir)
  prepare(dir)
  return { status: 0, output: SkillLink.format(SkillLink.check(dir)) }
}

/** The same through the CLI's `lint`: the exit code and text a game sees. */
const lintCli = (prepare: (dir: string) => void = () => {}): { readonly status: number; readonly output: string } => {
  const dir = mkdtempSync(join(tmpdir(), "ritmo-skill-"))
  dirs.push(dir)
  writeFileSync(join(dir, "main.ts"), `export { lintTarget } from ${JSON.stringify(fixture)}\n`)
  prepare(dir)
  try {
    return { status: 0, output: execFileSync(process.execPath, [cli, "lint", "main.ts"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LINT_QUIET: "1" } }) }
  } catch (error) {
    const failed = error instanceof Error && "status" in error && "stdout" in error ? error : undefined
    return { status: typeof failed?.status === "number" ? failed.status : -1, output: typeof failed?.stdout === "string" ? failed.stdout : "" }
  }
}

/** Every skill `@typeonce/ritmo` ships, from its `skills` folder. */
const shipped = readdirSync(fileURLToPath(new URL("../../core/skills", import.meta.url))).sort()

/** The installed skills at `node_modules/@typeonce/ritmo/skills/<skill>`. */
const install = (dir: string, names: ReadonlyArray<string> = shipped): void => {
  for (const name of names) {
    const skill = join(dir, "node_modules", "@typeonce", "ritmo", "skills", name)
    mkdirSync(skill, { recursive: true })
    writeFileSync(join(skill, "SKILL.md"), `# ${name}\n`)
  }
}

/** Links each named skill from the installed package into `folder`. */
const link = (dir: string, folder: string, names: ReadonlyArray<string>): void => {
  mkdirSync(join(dir, folder), { recursive: true })
  for (const name of names) symlinkSync(`../../node_modules/@typeonce/ritmo/skills/${name}`, join(dir, folder, name))
}

describe("ritmo-devtools lint: the skill link", () => {
  it("notes each skill a project does not link, without failing", () => {
    const notes = (skill: string, misses: string) => [
      `note  skill-not-linked  ${skill}`,
      `  No .agents/skills/${skill} or .claude/skills/${skill} links to node_modules/@typeonce/ritmo/skills/${skill}.`,
      `  Link it (SETUP.md step 2) so your agent ${misses}.`
    ]
    const expected = [
      ...notes("ritmo", "reads the playbooks for this Ritmo version"),
      ...notes("ritmo-fx", "makes and reviews the game's pixel art effects with `ritmo-tools fx` for this Ritmo version"),
      ...notes("ritmo-music", "makes and reviews the game's music with `ritmo-tools music` for this Ritmo version"),
      ...notes("ritmo-onboarding", "can teach the game to strangers with this Ritmo version"),
      ...notes("ritmo-pixel-art", "makes and checks the game's pixel art with `ritmo-tools pixel` and this Ritmo version's principles"),
      ...notes("ritmo-polish", "can polish the game's feel, feedback, and UI with this Ritmo version"),
      ...notes("ritmo-prototype", "can prototype a mechanic with this Ritmo version"),
      ...notes("ritmo-sounds", "makes and reviews the game's sound effects with `ritmo-tools sound` for this Ritmo version")
    ].join("\n")
    // Installed, every skill in the package's folder; not installed, every skill this version knows.
    expect(shipped).toEqual(["ritmo", "ritmo-fx", "ritmo-music", "ritmo-onboarding", "ritmo-pixel-art", "ritmo-polish", "ritmo-prototype", "ritmo-sounds"])
    for (const prepare of [(dir: string) => install(dir), () => {}]) {
      const { status, output } = lintCli(prepare)
      expect(status).toBe(0)
      expect(output).toContain(expected)
    }
  })

  it("checks every skill the installed package ships, one this version does not know too", () => {
    const { output } = lintProject((dir) => {
      install(dir, [...shipped, "ritmo-ninth"])
      link(dir, ".agents/skills", shipped)
    })
    expect(output).toContain("note  skill-not-linked  ritmo-ninth")
    expect(output.match(/note {2}skill/g)).toHaveLength(1)
  })

  it("says nothing when either folder links the installed skills", () => {
    for (const folder of [".agents/skills", ".claude/skills"]) {
      const { status, output } = lintProject((dir) => {
        install(dir)
        link(dir, folder, shipped)
      })
      expect(status).toBe(0)
      expect(output, folder).not.toContain("note  skill")
    }
  })

  it("says nothing when the package itself is linked from a checkout (`link:`)", () => {
    const { status, output } = lintProject((dir) => {
      const checkout = join(dir, "checkout")
      for (const name of shipped) {
        mkdirSync(join(checkout, "skills", name), { recursive: true })
        writeFileSync(join(checkout, "skills", name, "SKILL.md"), `# ${name}\n`)
      }
      mkdirSync(join(dir, "node_modules", "@typeonce"), { recursive: true })
      symlinkSync(checkout, join(dir, "node_modules", "@typeonce", "ritmo"))
      link(dir, ".agents/skills", shipped)
    })
    expect(status).toBe(0)
    expect(output).not.toContain("note  skill")
  })

  it("notes a copy, which goes stale on upgrade", () => {
    const { status, output } = lintProject((dir) => {
      mkdirSync(join(dir, ".agents", "skills", "ritmo"), { recursive: true })
      writeFileSync(join(dir, ".agents", "skills", "ritmo", "SKILL.md"), "# Ritmo, copied\n")
    })
    expect(status).toBe(0)
    expect(output).toContain("note  skill-copied  .agents/skills/ritmo")
    expect(output).toContain("This is a copy of the ritmo skill")
    expect(output).toContain("Replace it with a link to node_modules/@typeonce/ritmo/skills/ritmo (SETUP.md step 2)")
  })
})
