import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { Replay } from "@typeonce/ritmo-devtools"

import { matchPath, record } from "../replay/record.ts"

// CI verifies match.json in Chromium, WebKit, and Firefox too ("Determinism across engines").
describe("the committed netcode replay", () => {
  const committed = Replay.parse(JSON.parse(readFileSync(matchPath, "utf8")))

  it("is what record.ts writes today (else rerun: node --import tsx integration/netcode/replay/record.ts)", () => {
    expect(committed.ok).toBe(true)
    if (!committed.ok) return
    // The devtools version changes on every release and the replay plays the same.
    expect({ ...committed.value, library: "" }).toEqual({ ...JSON.parse(JSON.stringify(record())), library: "" })
  })
})
