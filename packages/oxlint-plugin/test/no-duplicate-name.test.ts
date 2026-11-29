import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-duplicate-name", plugin.rules["no-duplicate-name"]!, {
  valid: [
    // Distinct machine and scope names on one game.
    `const A = Game.StateMachine("Game/Flow", { A: {} }); const B = Game.StateMachine("Game/Phase", { A: {} })`,
    `const S1 = Game.EntityScope("Game/Level"); const S2 = Game.EntityScope("Game/Wave")`,
    // Two separate Game instances in one test file using the same name (must not false-positive).
    `const A = Game1.StateMachine("Game/Flow", { Idle: {} }); const B = Game2.StateMachine("Game/Flow", { Idle: {} })`,
    `const S1 = Game1.EntityScope("Game/Level"); const S2 = Game2.EntityScope("Game/Level")`,
    // Same name in different block scopes (e.g. separate tests).
    `{ Game.StateMachine("Game/Flow", { A: {} }) } { Game.StateMachine("Game/Flow", { A: {} }) }`
  ],
  invalid: [
    {
      code: `const A = Game.StateMachine("Game/Flow", { A: {} }); const B = Game.StateMachine("Game/Flow", { B: {} })`,
      errors: [{ messageId: "duplicate", data: { category: "state machine", name: "Game/Flow" } }]
    },
    {
      code: `const S1 = Game.EntityScope("Game/Level"); const S2 = Game.EntityScope("Game/Level")`,
      errors: [{ messageId: "duplicate", data: { category: "entity scope", name: "Game/Level" } }]
    }
  ]
})
