import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-duplicate-name", plugin.rules["no-duplicate-name"]!, {
  valid: [
    // Distinct machine and scope names on one game.
    `const A = Machine.make(Game, "Game/Flow", { A: {} }); const B = Machine.make(Game, "Game/Phase", { A: {} })`,
    // Two separate Game instances in one test file using the same name (must not false-positive).
    `const A = Machine.make(Game1, "Game/Flow", { Idle: {} }); const B = Machine.make(Game2, "Game/Flow", { Idle: {} })`,
    // Same name in different block scopes (e.g. separate tests).
    `{ Machine.make(Game, "Game/Flow", { A: {} }) } { Machine.make(Game, "Game/Flow", { A: {} }) }`
  ],
  invalid: [
    {
      code: `const A = Machine.make(Game, "Game/Flow", { A: {} }); const B = Machine.make(Game, "Game/Flow", { B: {} })`,
      errors: [{ messageId: "duplicate", data: { category: "state machine", name: "Game/Flow" } }]
    },
    {
      code: `const S1 = EntityScope.make(Game, "Game/Level"); const S2 = EntityScope.make(Game, "Game/Level")`,
      errors: [{ messageId: "duplicate", data: { category: "entity scope", name: "Game/Level" } }]
    }
  ]
})
