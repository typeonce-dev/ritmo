import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-rows-in-system", plugin.rules["no-rows-in-system"]!, {
  valid: [
    // Inspectors are meant to materialize plain rows for views and tests.
    `Game.Inspector("Game/HudView", { queries: { actors: Actors } }, ({ queries }) => queries.actors.rows())`,
    // A test helper calling an inspector or materializing plain rows outside a system.
    `it("reads actors", () => { const View = Game.Inspector("Test/View", { queries: { actors: Actors } }, ({ queries }) => queries.actors.rows()); expect(runtime.inspect(View)).toHaveLength(2) })`,
    // Destructured query in an inspector.
    `Game.Inspector("Game/List", { queries: { enemies: Enemies } }, ({ queries: { enemies } }) => enemies.rows().map((r) => r.values.hp))`,
    // Non-query object with a `.rows()` method inside a system (e.g. a grid or table helper).
    `Game.System("Game/Grid", { resources: { board: Game.System.readResource(Board) } }, ({ resources }) => { for (const row of resources.board.get().rows()) void row })`,
    // Standard per-tick loop using each() + data.
    `Game.System("Game/Move", { queries: { actors: Actors } }, ({ queries }) => { const { data } = queries.actors; for (const e of queries.actors.each()) data.pos.set(e, { x: data.pos.get(e).x + 1, y: 0 }) })`
  ],
  invalid: [
    {
      code: `Game.System("Game/Move", { queries: { actors: Actors } }, ({ queries }) => { for (const row of queries.actors.rows()) void row })`,
      errors: [{ messageId: "rowsInSystem" }]
    },
    {
      code: `Game.System("Game/Sum", { queries: { enemies: Enemies } }, ({ queries: { enemies } }) => { const total = enemies.rows().reduce((acc, r) => acc + r.values.hp, 0); void total })`,
      errors: [{ messageId: "rowsInSystem" }]
    },
    {
      code: `const step = ({ queries }: Ctx) => { const list = queries.units.rows(); return list.length }; Game.System("Game/Units", { queries: { units: Units } }, step)`,
      errors: [{ messageId: "rowsInSystem" }]
    }
  ]
})
