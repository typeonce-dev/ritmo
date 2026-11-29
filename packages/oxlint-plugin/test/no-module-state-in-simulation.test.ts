import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-module-state-in-simulation", plugin.rules["no-module-state-in-simulation"]!, {
  valid: [
    // Per-system local state declared in spec.
    `Game.System("Game/Move", { local: () => ({ count: 0 }) }, ({ local }) => { local.count += 1 })`,
    // Variables declared inside the system callback itself.
    `Game.System("Game/Move", {}, () => { let count = 0; count += 1; const scratch = []; scratch.push(count) })`,
    // Reading module-level constants inside a system.
    `const SPEED = 5; const TABLE = new Map([["a", 1]]); Game.System("Game/Move", { services: { log: Game.System.service(Log) } }, ({ services }) => { services.log.set(SPEED + (TABLE.get("a") ?? 0)) })`,
    // Mutating module-level state in host code outside any system/inspector.
    `let frameCount = 0; export const onFrame = () => { frameCount += 1; return frameCount }`
  ],
  invalid: [
    {
      code: `let cached = 0; Game.System("Game/Count", {}, () => { cached += 1 })`,
      errors: [{ messageId: "mutated", data: { name: "cached" } }]
    },
    {
      code: `let kept; Game.System("Game/Step", { services: { physics: Game.System.service(Physics) } }, ({ services }) => { kept ??= services.physics.current })`,
      errors: [{ messageId: "mutated", data: { name: "kept" } }]
    },
    {
      code: `const items: Array<number> = []; Game.System("Game/Push", {}, () => { items.push(1) })`,
      errors: [{ messageId: "mutated", data: { name: "items" } }]
    },
    {
      code: `const cache = new Map<number, number>(); Game.System("Game/Cache", {}, () => { cache.set(1, 2) })`,
      errors: [{ messageId: "mutated", data: { name: "cache" } }]
    }
  ]
})
