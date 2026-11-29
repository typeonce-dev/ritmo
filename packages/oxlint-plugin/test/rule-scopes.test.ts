import { readFileSync } from "node:fs"

import plugin, { ruleScopes } from "@typeonce/oxlint-plugin-ritmo"
import { describe, expect, it } from "vitest"

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")

describe("ruleScopes", () => {
  it("names a place for every rule the plugin has, and only those", () => {
    expect(Object.keys(ruleScopes).sort()).toEqual(Object.keys(plugin.rules).sort())
  })

  it("matches the README's setup and its Where column", () => {
    for (const [name, scope] of Object.entries(ruleScopes)) {
      const row = readme.split("\n").find((line) => line.startsWith(`| [\`${name}\`]`))
      expect(row, name).toBeDefined()
      expect(row!.split("|")[2]!.trim(), name).toBe(scope)
    }
    const setup = readme.slice(readme.indexOf("```jsonc"), readme.indexOf("```", readme.indexOf("```jsonc") + 1))
    const overrides = setup.slice(setup.indexOf('"overrides"'))
    for (const [name, scope] of Object.entries(ruleScopes)) {
      expect(setup, name).toContain(`"ritmo/${name}": "error"`)
      expect(overrides.includes(`"ritmo/${name}"`), name).toBe(scope === "simulation")
    }
  })
})
