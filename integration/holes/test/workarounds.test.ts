import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
// oxlint-disable-next-line ritmo/keep-simulation-headless -- host/render test exercising PixiNodeRegistry contextual inference
import { Container } from "pixi.js"
import {
  findFighterInSnapshot,
  parsePadButton,
  providePixiRegistries,
  readSeedFromSnapshot,
  stepFromSession
} from "./workarounds-rewritten.ts"

describe("real-game workarounds rewritten without casts, any, or explicit generics", () => {
  it("contains zero `as` casts, zero `any`, and zero explicit generic arguments on Ritmo APIs", () => {
    const raw = readFileSync(fileURLToPath(new URL("./workarounds-rewritten.ts", import.meta.url)), "utf8")
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
    expect(codeOnly).not.toMatch(/\bas\s+(?!const\b)/)
    expect(codeOnly).not.toMatch(/:\s*any\b/)
    expect(codeOnly).not.toMatch(/PixiNodeRegistry\.make</)
  })

  it("executes all cast-free helpers cleanly at runtime", () => {
    const snap = {
      version: 3 as const,
      gameVersion: 0,
      nextEntity: 2,
      entities: [{ id: 1, components: { "Rewrite/Fighter": { slot: 0, hp: 100 } } }],
      relations: {},
      resources: { "Rewrite/Charter": { seed: 77 } },
      machines: {},
      nextStates: {},
      scopes: {}
    }
    expect(readSeedFromSnapshot(snap)).toBe(77)
    expect(findFighterInSnapshot(snap, 0)).toEqual({ id: 1, hp: 100 })
    expect(providePixiRegistries(new Container(), new Container())).toBeDefined()
    expect(stepFromSession(120).ok).toBe(true)
    expect(stepFromSession(0).ok).toBe(false)
    expect(parsePadButton("south")).toBe("south")
    expect(parsePadButton("nope")).toBeUndefined()
  })
})
