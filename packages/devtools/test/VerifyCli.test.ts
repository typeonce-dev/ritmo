import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

import { record } from "./fixtures/replay-entry.ts"

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const entry = fileURLToPath(new URL("./fixtures/replay-entry.ts", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "ritmo-verify-"))
const file = record([1, 2, 3, 0, 0, 5])

const write = (name: string, data: unknown): string => {
  const path = join(directory, name)
  writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data))
  return path
}
const replay = write("replay.json", file)

const verify = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => {
  const run = spawnSync(process.execPath, [cli, "verify", ...args], { encoding: "utf8", env: { ...process.env, ...env } })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

describe("ritmo-devtools verify", () => {
  it("verifies a replay in Node with no other dependency", () => {
    const run = verify([entry, replay, "--engines", "node"])
    expect(run).toMatchObject({ status: 0, stderr: "" })
    expect(run.stdout).toMatch(/^verified 6 ticks of update on node: /)
  })

  it("defaults to node, and prints JSON with --json", () => {
    const run = verify([entry, replay, "--json"])
    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({ ok: true, schedule: "update", recording: "matched", ticks: 6, engines: ["node"] })
  })

  it("exits with 1 and names the tick and value when a second run differs", () => {
    const run = verify([entry, replay], { VERIFY_NONDETERMINISTIC: "1" })
    expect(run.status).toBe(1)
    expect(run.stdout).toContain("NOT verified: 6 ticks of update")
    expect(run.stdout).toContain("tick 1: node differs from a second node run in e1 VerifyFixture/Position.x")
  })

  it("exits with 2 on a usage error", () => {
    expect(verify([entry, replay, "--engines", "node,opera"])).toMatchObject({ status: 2, stderr: expect.stringContaining("unknown: opera") })
    const lintEntry = fileURLToPath(new URL("./fixtures/lint-entry.ts", import.meta.url))
    expect(verify([lintEntry, replay])).toMatchObject({ status: 2, stderr: expect.stringContaining("must export replayTarget") })
  })
})
