import type { Plugin, Rule } from "@oxlint/plugins"
import plugin, { ruleScopes } from "@typeonce/oxlint-plugin-ritmo"
import type { RuleName } from "@typeonce/oxlint-plugin-ritmo"
import { describe, expect, it } from "tstyche"

describe("oxlint plugin", () => {
  it("is an oxlint plugin whose rules are oxlint rules", () => {
    expect(plugin).type.toBe<Plugin>()
    expect(plugin.rules).type.toBe<Record<string, Rule>>()
  })

  it("says where each rule goes in .oxlintrc.json", () => {
    expect(ruleScopes).type.toBe<{ readonly [Name in RuleName]: "simulation" | "everywhere" }>()
    expect(ruleScopes["use-clock-for-time"]).type.toBe<"simulation" | "everywhere">()
    // @ts-expect-error Property 'no-such-rule' does not exist
    void ruleScopes["no-such-rule"]
  })
})
