import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-rows-in-system", plugin.rules["no-rows-in-system"]!, {
  valid: [
    // Inspectors are meant to materialize plain rows for views and tests.
    `Game.Inspector("Game/HudView", { queries: { actors: Actors } }, ({ queries }) => Query.rows(queries.actors))`,
    // Non-query object passed to rows() inside a system (e.g. a grid or table helper).
    `Game.System("Game/Grid", { resources: { board: Game.System.readResource(Board) } }, ({ resources }) => { for (const row of Grid.rows(resources.board.get())) void row })`,
  ],
  invalid: [
    {
      code: `Game.System("Game/Move", { queries: { actors: Actors } }, ({ queries }) => { for (const row of Query.rows(queries.actors)) void row })`,
      errors: [{ messageId: "rowsInSystem" }]
    },
    {
      code: `Game.System("Game/Sum", { queries: { enemies: Enemies } }, ({ queries: { enemies } }) => { const total = Query.rows(enemies).reduce((acc, r) => acc + r.values.hp, 0); void total })`,
      errors: [{ messageId: "rowsInSystem" }]
    },
    {
      code: `const step = ({ queries }: Ctx) => { const list = Query.rows(queries.units); return list.length }; Game.System("Game/Units", { queries: { units: Units } }, step)`,
      errors: [{ messageId: "rowsInSystem" }]
    }
  ]
})
