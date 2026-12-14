import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

const rule = plugin.rules["no-kept-query-values"]!

/** A system around `body`, with `queries` and `local` in scope. */
const system = (body: string, before = "") =>
  `${before}\nGame.System("Game/S", { queries: { targets: Targets } }, ({ queries, local }) => {\n${body}\n})`

tester.run("no-kept-query-values", rule, {
  valid: [
    // Entity ids, counts, individual column values, and plain rows are safe to keep.
    system("local.target = queries.targets.each()[0]?.entities[0]"),
    system("for (const { count, entities } of queries.targets.each()) { for (let i = 0; i < count; i++) local.ids.push(entities[i]!) }"),
    system("for (const { count } of queries.targets.each()) local.total += count"),
    system("for (const batch of queries.targets.each()) local.total += batch.count"),
    system("local.rows = Query.rows(queries.targets)"),
    system("for (const { count, position } of queries.targets.each()) { for (let i = 0; i < count; i++) local.positions.push(position[i]!) }"),
    // Struct SoA field columns: indexing a field column reads a plain number.
    system("for (const { count, position } of queries.targets.each()) { const { x, y } = position; for (let i = 0; i < count; i++) local.points.push({ x: x[i]!, y: y[i]! }) }"),
    // Scratch buffers rebuilt each run from plain values and entity ids.
    system("const { grid, targets } = local\ngrid.clear()\nfor (const { count, entities, position } of queries.targets.each()) { for (let i = 0; i < count; i++) targets.push({ id: entities[i]!, at: position[i]! }) }"),
    system("local.counts = queries.targets.each().map((batch) => batch.count)"),
    // A variable of the run itself.
    system("let first\nfor (const batch of queries.targets.each()) { first = batch; break }\nif (first && first.count > 0) commands.despawn(first.entities[0]!)"),
    system("let first\nqueries.targets.each().forEach((batch) => { first = batch })"),
    // Helpers outside a system are not judged: they get their batches from the system.
    "let kept\nconst keep = (batch) => { kept = batch }",
    // Entity ids in destructured and renamed contexts.
    system("const [first] = queries.targets.each()\nlocal.target = first?.entities[0]"),
    `Game.System("Game/S", { queries: { targets: Targets } }, ({ queries: q, local }) => { local.target = q.targets.each()[0]?.entities[0] })`,
    `Game.System("Game/S", { queries: { targets: Targets } }, ({ queries: { targets }, local }) => { local.at = targets.each()[0]?.position[0] })`,
    // Copying the ids of the batch's rows detaches them from chunk storage (a column is as long as its chunk, so copy `count` of them).
    system("for (const { count, entities } of queries.targets.each()) { const ids = []; for (let i = 0; i < count; i++) ids.push(entities[i]!); local.ids = ids }"),
    // `each()` of the game's own class is not a query's: its rows are plain arrays.
    system("local.rows = grid.each()"),
    system("for (const row of grid.each()) local.cells = row.cells"),
    "const queries = db.open()\nGame.System(\"Game/S\", {}, ({ local }) => { local.users = queries.users.each() })",
    // A function not passed to a system is a helper.
    "const cache = new Map()\nconst run = ({ queries }) => { cache.set(1, queries.targets.each()[0]) }",
    // A service may keep what it is given: the rule cannot see what it does.
    system("services.cache.remember(queries.targets.each()[0])"),
    // `eachById`: keeping entity ids and individual column values is safe.
    system("queries.targets.eachById((batch, i) => { local.ids.push(batch.entities[i]!); local.positions.push(batch.position[i]!) })")
  ],
  invalid: [
    {
      code: system("local.batch ??= queries.targets.each()[0]"),
      errors: [{ messageId: "batch", data: { name: "queries.targets.each()[0]" } }]
    },
    {
      code: system("for (const batch of queries.targets.each()) local.batches.push(batch)"),
      errors: [{ messageId: "batch", data: { name: "batch" } }]
    },
    {
      code: system("const first = queries.targets.each().find((batch) => batch.count > 0)\nlocal.batch = first"),
      errors: [{ messageId: "batch", data: { name: "first" } }]
    },
    {
      code: system("queries.targets.each().forEach((batch) => local.byCount.set(batch.count, batch))"),
      errors: [{ messageId: "batch", data: { name: "batch" } }]
    },
    {
      code: system("const { batches } = local\nfor (const batch of queries.targets.each()) batches.push(batch)"),
      errors: [{ messageId: "batch", data: { name: "batch" } }]
    },
    {
      code: system("for (const batch of queries.targets.each()) local.chased = { batch, since: 0 }"),
      errors: [{ messageId: "batch", data: { name: "batch" } }]
    },
    {
      // Closure capturing a batch past the run.
      code: system("const batch = queries.targets.each()[0]!\nlocal.held = () => batch.position[0]"),
      errors: [{ messageId: "batch", data: { name: "batch" } }]
    },
    {
      // A variable outside the system lives as long as the module.
      code: system("kept = queries.targets.each()[0]", "let kept"),
      errors: [{ messageId: "batch", data: { name: "queries.targets.each()[0]" } }]
    },
    // Keeping columns from a batch.
    {
      code: system("for (const { position } of queries.targets.each()) local.positions = position"),
      errors: [{ messageId: "column", data: { name: "position" } }]
    },
    {
      code: system("for (const { entities } of queries.targets.each()) local.ids = entities"),
      errors: [{ messageId: "column", data: { name: "entities" } }]
    },
    {
      code: system("for (const batch of queries.targets.each()) local.col = batch.position"),
      errors: [{ messageId: "column", data: { name: "batch.position" } }]
    },
    {
      // Keeping a SoA struct field column (destructured or member access).
      code: system("for (const { position } of queries.targets.each()) { const { x } = position; local.xs = x }"),
      errors: [{ messageId: "column", data: { name: "x" } }]
    },
    {
      code: system("for (const { position } of queries.targets.each()) local.xs = position.x"),
      errors: [{ messageId: "column", data: { name: "position.x" } }]
    },
    {
      // Closure capturing a column past the run.
      code: system("for (const { position } of queries.targets.each()) local.read = (i) => position[i]"),
      errors: [{ messageId: "column", data: { name: "position" } }]
    },
    {
      code: system("col = queries.targets.each()[0]?.position", "let col"),
      errors: [{ messageId: "column", data: { name: "queries.targets.each()[0]?.position" } }]
    },
    // Batches copied into another array, or picked by a callback.
    {
      code: system("local.list = Array.from(queries.targets.each())"),
      errors: [{ messageId: "batch", data: { name: "Array.from(queries.targets.each())" } }]
    },
    {
      code: system("local.list = queries.targets.each().map((b) => b)"),
      errors: [{ messageId: "batch", data: { name: "queries.targets.each().map((b) => b)" } }]
    },
    {
      code: system("local.cols = queries.targets.each().map((b) => b.position)"),
      errors: [{ messageId: "column", data: { name: "queries.targets.each().map((b) => b.position)" } }]
    },
    {
      code: system("local.pairs = queries.targets.each().map((batch) => ({ batch, hp: 1 }))"),
      errors: [{ messageId: "batch", data: { name: "queries.targets.each().map((batch) => ({ batch, hp: 1 }))" } }]
    },
    {
      code: system("kept = queries.targets.each().reduce((best, b) => (b.count > best.count ? b : best))", "let kept"),
      errors: [{ messageId: "batch", data: { name: "queries.targets.each().reduce((best, b) => (b.count > best.count ? b : best))" } }]
    },
    {
      code: system("const [first] = queries.targets.each()\nlocal.batch = first"),
      errors: [{ messageId: "batch", data: { name: "first" } }]
    },
    {
      code: system("Object.assign(local, { batch: queries.targets.each()[0] })"),
      errors: [{ messageId: "batch", data: { name: "queries.targets.each()[0]" } }]
    },
    // Contexts destructured another way.
    {
      code: `Game.System("Game/S", { queries: { targets: Targets } }, ({ queries: q, local }) => { local.col = q.targets.each()[0]?.position })`,
      errors: [{ messageId: "column", data: { name: "q.targets.each()[0]?.position" } }]
    },
    {
      code: `Game.System("Game/S", { queries: { targets: Targets } }, ({ queries: { targets }, local }) => { for (const { position } of targets.each()) local.col = position })`,
      errors: [{ messageId: "column", data: { name: "position" } }]
    },
    {
      code: `Game.System("Game/S", { queries: { targets: Targets } }, (ctx) => { ctx.local.batch = ctx.queries.targets.each()[0] })`,
      errors: [{ messageId: "batch", data: { name: "ctx.queries.targets.each()[0]" } }]
    },
    {
      code: `Game.System("Game/S", { queries: { targets: Targets } }, ({ queries, local: kept }) => { kept.batch = queries.targets.each()[0] })`,
      errors: [{ messageId: "batch", data: { name: "queries.targets.each()[0]" } }]
    },
    {
      // A system function declared apart and passed by name.
      code: "const cache = new Map()\nconst run = ({ queries }) => { for (const batch of queries.targets.each()) cache.set(1, batch) }\nGame.System(\"Game/S\", { queries: { targets: Targets } }, run)",
      errors: [{ messageId: "batch", data: { name: "batch" } }]
    },
    {
      code: "const cache = new Map()\nfunction run({ queries }) { cache.set(1, queries.targets.each()[0]) }\nexport const S = Game.System(\"Game/S\", { queries: { targets: Targets } }, run)",
      errors: [{ messageId: "batch", data: { name: "queries.targets.each()[0]" } }]
    },
    {
      code: `let kept\nGame.Inspector("Game/I", { queries: { targets: Targets } }, ({ queries }) => { kept = queries.targets.each() })`,
      errors: [{ messageId: "batch", data: { name: "queries.targets.each()" } }]
    },
    {
      code: system("queries.targets.eachById((batch) => { local.batch = batch })"),
      errors: [{ messageId: "batch", data: { name: "batch" } }]
    },
    {
      code: system("queries.targets.eachById(({ position }) => { local.col = position })"),
      errors: [{ messageId: "column", data: { name: "position" } }]
    }
  ]
})
