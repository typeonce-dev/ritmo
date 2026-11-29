import { readdirSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Twins")
const Game = Schema.bind(Schema.fragment({}), Root)

/** Every value `Game.*` exposes, with its path: the members and the members of each namespace. */
const members = new Map<unknown, string>()
for (const [name, value] of Object.entries(Game)) {
  if (typeof value === "function") members.set(value, `Game.${name}`)
  if ((typeof value === "object" || typeof value === "function") && value !== null) {
    for (const [inner, member] of Object.entries(value)) {
      if (typeof member === "function") members.set(member, `Game.${name}.${inner}`)
    }
  }
}
const memberNames = new Set([...members.values()].map((path) => path.split(".").at(-1)!))

// Every public module of the core package: `src/*.ts`, as `@typeonce/ritmo/*` exports them.
const modules = readdirSync(new URL("../src/", import.meta.url)).filter((file) => file.endsWith(".ts") && file !== "index.ts")

describe("public core modules export no value that Game.* also exposes", () => {
  it.each(modules)("%s hands out no Game.* function object", async (file) => {
    const module = (await import(`@typeonce/ritmo/${file.slice(0, -3)}`)) as Record<string, unknown>
    const twins = Object.entries(module).filter(([, value]) => members.has(value)).map(([name, value]) => `${name} is ${members.get(value)}`)
    expect(twins).toEqual([])
  })

  it.each(["Command", "Condition", "Entity", "EntityScope", "Inspector", "Machine", "Query", "Relation", "Runtime", "Schedule", "System"])(
    "%s exports no value named like a Game.* member (the wrappers that bind the schema)",
    async (name) => {
      const module = (await import(`@typeonce/ritmo/${name}`)) as Record<string, unknown>
      expect(Object.keys(module).filter((key) => memberNames.has(key) || key === "make" || key === name)).toEqual([])
    }
  )
})
