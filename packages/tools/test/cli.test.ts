import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { toolsVersion } from "@typeonce/ritmo-tools/internal/version.ts"

describe("ritmo-tools", () => {
  it("keeps its version constant in step with package.json", () => {
    const manifest: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
    expect(manifest).toMatchObject({ version: toolsVersion })
  })
})
