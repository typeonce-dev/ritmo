import plugin from "@typeonce/oxlint-plugin-ritmo"
import { correctShapes } from "./correct-shapes.ts"
import { tester } from "./tester.ts"

const rule = plugin.rules["no-batch-count-as-entity-count"]!

/** A system around `body`, with `queries` and `resources` in scope. */
const system = (body: string, params = "{ queries, resources }") =>
  `Game.System("Game/S", { queries: { enemies: Enemies } }, (${params}) => {\n${body}\n})`

/** One report of `text`, the number of batches of `queries.enemies`. */
const reported = (text: string, query = "queries.enemies") => [{ messageId: "batchCount", data: { text, query } }]

tester.run("no-batch-count-as-entity-count", rule, {
  valid: [
    // Correct code written to break the rule after it was tightened.
    ...correctShapes["no-batch-count-as-entity-count"],
    // The number of entities.
    system("resources.total.set(queries.enemies.count())"),
    system("resources.total.set(Query.rows(queries.enemies).length)"),
    system("let total = 0\nfor (const { count } of queries.enemies.each()) total += count\nresources.total.set(total)"),
    // None or some, which is true of entities too.
    system("if (queries.enemies.each().length === 0) return"),
    system("if (queries.enemies.each().length > 0) resources.any.set(true)"),
    system("if (0 === queries.enemies.each().length) return"),
    system("if (queries.enemies.each().length >= 1) return"),
    system("if (queries.enemies.each().length < 1) return"),
    system("if (1 <= queries.enemies.each().length) return"),
    system("if (!queries.enemies.each().length) return"),
    system("if (queries.enemies.each().length) resources.any.set(true)"),
    system("const wave = queries.enemies.each().length ? \"fight\" : \"rest\"\nresources.wave.set(wave)"),
    system("while (queries.enemies.each().length < 1) break"),
    system("if (queries.enemies.each().length !== 0 && resources.flag.get()) return"),
    system("const both = queries.enemies.each().length && resources.flag.get()\nresources.any.set(Boolean(both))"),
    system("resources.any.set(Boolean(queries.enemies.each().length))"),
    system("resources.any.set(!!queries.enemies.each().length)"),
    // Kept in a variable that is only tested for none or some.
    system("const n = queries.enemies.each().length\nif (n === 0) return\nif (!n) return\nresources.any.set(n > 0)"),
    system("let n = queries.enemies.each().length\nresources.any.set(n > 0)"),
    // Index math on the batches.
    system("const batches = queries.enemies.each()\nconst last = batches[batches.length - 1]\nresources.sum.set(last.count)"),
    system("const batches = queries.enemies.each()\nresources.sum.set(batches.at(batches.length - 1).count + batches.slice(0, batches.length - 1).length)"),
    system("const batches = queries.enemies.each()\nfor (let k = 0; k < batches.length; k++) resources.sum.set(batches[k].count)"),
    system("const batches = queries.enemies.each()\nfor (let k = batches.length - 1; k >= 0; k--) resources.sum.set(batches[k].count)"),
    system("const batches = queries.enemies.each()\nfor (let k = 0; k + 1 < batches.length; k++) resources.sum.set(batches[k].count + batches[k + 1].count)"),
    system("const batches = queries.enemies.each()\nlet w = 0\nwhile (w < batches.length) { resources.sum.set(batches[w].count); w++ }"),
    system("const batches = queries.enemies.each()\nlet r = batches.length - 1\nwhile (r >= 0) { resources.sum.set(batches.at(r).count); r-- }"),
    system("const batches = queries.enemies.each()\nlet r = 0\nr = batches.length - 1\nresources.sum.set(batches[r].count)"),
    system("const batches = queries.enemies.each()\nbatches.forEach((batch, k) => { if (k === batches.length - 1) resources.last.set(batch.count) })"),
    system("const batches = queries.enemies.each()\nfor (const [k, batch] of batches.entries()) if (k + 1 < batches.length) resources.sum.set(batch.count)"),
    system("const batches = queries.enemies.each()\nconst end = batches.length - 1\nresources.sum.set(batches[end].count)"),
    system("for (let k = 0; k < queries.enemies.each().length; k++) resources.sum.set(queries.enemies.each()[k].count)"),
    // A `const` holding the batches that the code also works with: their number may be what is meant.
    system("const batches = queries.enemies.each()\nif (batches.length === 1) { resources.sum.set(batches[0].count); return }\nif (batches.length > 1) resources.split.set(true)"),
    system("const batches = queries.enemies.each()\nconst perBatch = new Float64Array(batches.length)\nfor (const [k, batch] of batches.entries()) perBatch[k] = batch.count"),
    system("const batches = queries.enemies.each()\nresources.total.set(batches.length)\nfor (const batch of batches) resources.sum.set(batch.count)"),
    system("const batches = queries.enemies.each()\nresources.total.set(batches.length)\nrecord(batches)"),
    // A test for one batch, next to the code that takes that batch.
    system("if (queries.enemies.each().length === 1) resources.sum.set(queries.enemies.each()[0].count)"),
    // Named for what it is.
    `Game.Inspector("Game/I", {}, ({ queries }) => ({ batches: queries.enemies.each().length, entities: queries.enemies.count() }))`,
    `Game.Inspector("Game/I", {}, ({ queries }) => { const chunkCount = queries.enemies.each().length; return { chunkCount } })`,
    `Game.Inspector("Game/I", {}, ({ queries }) => { stats.enemyBatches = queries.enemies.each().length })`,
    `Game.Inspector("Game/I", {}, ({ queries }) => { let batchTotal = 0; batchTotal = queries.enemies.each().length; return batchTotal })`,
    `Game.Inspector("Game/I", {}, ({ queries }) => { stats.record("enemy-batches", queries.enemies.each().length); recordChunks(queries.enemies.each().length) })`,
    "Game.Inspector(\"Game/I\", {}, ({ queries }) => `enemies: ${queries.enemies.count()} in ${queries.enemies.each().length} batches`)",
    "const countBatches = (queries) => queries.enemies.each().length",
    "function chunksOf(queries) { return queries.enemies.each().length }",
    "const stats = { batches: (queries) => queries.enemies.each().length, chunkCount(queries) { return queries.enemies.each().length } }",
    // Named through what it is handed to, or compared with a value so named.
    system("const perBatch = new Float64Array(queries.enemies.each().length)\nlet k = 0\nfor (const { count } of queries.enemies.each()) perBatch[k++] = count"),
    system("resources.storage.set({ enemies: { batches: queries.enemies.each().length + 1 } })"),
    system("if (queries.enemies.each().length !== expectedBatches) resources.split.set(true)"),
    system("if (queries.enemies.each().length > limits.maxChunks) resources.split.set(true)"),
    // A test's own claim, which fails by itself when it is wrong.
    `it("splits 5000 entities into two chunks", () => { Game.Inspector("Game/I", {}, ({ queries }) => { expect(queries.all.each().length).toBe(2) }) })`,
    system("assert.equal(queries.enemies.each().length, 2)"),
    system("expect(resources.total.get()).toBe(queries.enemies.each().length)"),
    // Named anywhere in its statement: the receiver, the target, the other side, the text beside it.
    system("resources.batchCount.set(queries.enemies.each().length)"),
    system("resources.overlay.set(\"enemy batches: \" + queries.enemies.each().length)"),
    system("local.overlay = \"Chunks: \" + queries.enemies.each().length", "{ queries, local }"),
    system("const n = queries.enemies.each().length\nlocal.batchHistory.push(n)", "{ queries, local }"),
    system("const n = queries.enemies.each().length\nlocal.batchesByQuery.set(\"enemies\", n)", "{ queries, local }"),
    system("const n = queries.enemies.each().length\nlocal.chunkCounts[frame] = n", "{ queries, local }"),
    system("const n = queries.enemies.each().length\nlocal.batches.enemies = n", "{ queries, local }"),
    system("const n = queries.enemies.each().length\nif (n !== resources.lastBatchCount.get()) resources.lastBatchCount.set(n)"),
    system("resources.stats.update((stats) => ({ ...stats, batches: stats.batches + queries.enemies.each().length }))"),
    system("const { length: batchCount } = queries.enemies.each()\nlog(batchCount)"),
    system("const { length: chunks } = queries.enemies.each()\nresources.total.set(chunks)"),
    // A system, an inspector, a test, or a function named for it, whatever its body does with the number.
    `Game.Inspector("Debug/Batches", spec, ({ queries }) => ({ enemies: queries.enemies.each().length }))`,
    `Game.Inspector("Debug/Batches", spec, ({ queries }) => { return { enemies: queries.enemies.each().length, walls: queries.walls.each().length } })`,
    `Game.System("Debug/ChunkStats", spec, ({ queries, resources }) => { resources.total.set(queries.enemies.each().length) })`,
    `export const BatchStats = Game.Inspector("Debug/Stats", spec, ({ queries }) => queries.enemies.each().length)`,
    `it("stores 5000 entities in two chunks", () => { const seen = []; Game.Inspector("Game/I", {}, ({ queries }) => { seen.push(queries.all.each().length) }) })`,
    system("function loadChunks() { resources.total.set(queries.enemies.each().length) }"),
    // A helper of this file whose parameter is named for it.
    "const makeScratch = (batchCount: number) => new Float64Array(batchCount)\n" + system("resources.scratch.set(makeScratch(queries.enemies.each().length))"),
    "function resize(pool, chunks = 1) { pool.length = chunks }\n" + system("resize(resources.pool.get(), queries.enemies.each().length + 1)"),
    // A function that works with the batches themselves: a test for how many there are, and one slot for each.
    system("if (queries.enemies.each().length === 1) { const [only] = queries.enemies.each(); resources.sum.set(only.count); return }\nresources.sum.set(queries.enemies.count())"),
    system("const needsMerge = queries.enemies.each().length > 1\nlet total = 0\nfor (const { count } of queries.enemies.each()) total += needsMerge ? count : 0\nresources.sum.set(total)"),
    system("switch (queries.enemies.each().length) {\n  case 0: return\n  case 1: resources.sum.set(queries.enemies.each()[0].count); break\n  default: for (const { count } of queries.enemies.each()) resources.sum.update((sum) => sum + count)\n}"),
    system("const offsets = new Uint32Array(queries.enemies.each().length + 1)\nlet k = 0\nfor (const { count } of queries.enemies.each()) { offsets[k + 1] = offsets[k] + count; k++ }\nresources.offsets.set(offsets)"),
    system("const sums = new Float64Array(queries.enemies.each().length)\nqueries.enemies.each().forEach((batch, k) => { sums[k] = batch.count })\nresources.sums.set(sums)"),
    system("const starts = Array.from({ length: queries.enemies.each().length }, () => 0)\nfor (const [k, batch] of queries.enemies.each().entries()) starts[k] = batch.count\nresources.starts.set(starts)"),
    system("const n = queries.enemies.each().length\nif (n === 2) merge(queries.enemies.each())"),
    // Index math through a call, and through the variable that keeps it.
    system("const mid = Math.floor(queries.enemies.each().length / 2)\nresources.sum.set(queries.enemies.each()[mid].count)"),
    system("const last = Math.max(0, queries.enemies.each().length - 1)\nresources.sum.set(queries.enemies.each().at(last).count)"),
    system("resources.sum.set(queries.enemies.each()[Math.min(resources.cursor.get(), queries.enemies.each().length - 1)].count)"),
    system("const pick = resources.cursor.get() % queries.enemies.each().length\nresources.sum.set(queries.enemies.each()[pick].count)"),
    // A test's own claim, by every name `node:assert` gives it.
    "import { strictEqual } from \"node:assert\"\n" + system("strictEqual(queries.enemies.each().length, 2)"),
    "import { ok, equal, notEqual } from \"node:assert/strict\"\n" + system("ok(queries.enemies.each().length >= 2)\nequal(queries.enemies.each().length, 2)\nnotEqual(queries.enemies.each().length, 3)"),
    "import * as check from \"node:assert\"\n" + system("check.deepStrictEqual(queries.enemies.each().length, 2)\ncheck.ok(queries.enemies.each().length === 2)"),
    "import assert from \"node:assert\"\n" + system("assert.strictEqual(queries.enemies.each().length, 2)\nassert(queries.enemies.each().length === 2)"),
    system("deepStrictEqual(queries.enemies.each().length, 2)\nnotStrictEqual(queries.enemies.each().length, 0)\ndeepEqual([queries.enemies.each().length], [2])"),
    system("t.assert.strictEqual(queries.enemies.each().length, 2)"),
    // Not a query: `each()` of something else.
    "const cells = grid.each().length",
    "const picked = $(\".enemy\").each().length",
    "const chained = _.chain([1, 2]).each().length",
    "class Bag { items = []; each() { return this.items }; size() { return this.each().length } }",
    "it.each([[1], [2]])(\"case %i\", () => {})",
    "const table = { users: db.table(\"users\") }\nconst users = table.users.each().length",
    "function report(query) { return query.each().length }",
    // The file's own `queries`.
    "function own() { const queries = { users: db.table(\"users\") }; return queries.users.each().length }",
    "function own() { let queries = db.open(); return queries.users.each().length }",
    "import { queries } from \"./db.ts\"\nexport const users = queries.users.each().length",
    "import * as queries from \"./db.ts\"\nexport const users = queries.users.each().length",
    "function queries() {}\nconst users = queries.users.each().length",
    // A query's `each()` takes no argument.
    system("resources.total.set(queries.enemies.each(1).length)"),
    // A copy of the batches, or the length of something else.
    system("resources.total.set(queries.enemies.each()[0].entities.length)"),
    system("const batches = queries.enemies.each()\nconst lengths = batches.map((batch) => batch.count)\nresources.total.set(lengths.length)")
  ],
  invalid: [
    { code: system("resources.total.set(queries.enemies.each().length)"), errors: reported("queries.enemies.each().length") },
    { code: system("console.log(queries.enemies.each().length)"), errors: reported("queries.enemies.each().length") },
    { code: system("if (queries.enemies.each().length < MAX) commands.spawn()"), errors: reported("queries.enemies.each().length") },
    { code: system("if (queries.enemies.each().length === 1) resources.lastOne.set(true)"), errors: reported("queries.enemies.each().length") },
    { code: system("if (queries.enemies.each().length >= resources.cap.get()) return"), errors: reported("queries.enemies.each().length") },
    { code: system("if (queries.enemies.each().length > 1) return"), errors: reported("queries.enemies.each().length") },
    { code: system("if (queries.enemies.each().length - 1 === 0) return"), errors: reported("queries.enemies.each().length") },
    { code: system("for (let i = 0; i < queries.enemies.each().length; i++) commands.spawn()"), errors: reported("queries.enemies.each().length") },
    { code: system("const average = resources.sum.get() / queries.enemies.each().length\nresources.average.set(average)"), errors: reported("queries.enemies.each().length") },
    { code: system("const fallback = queries.enemies.each().length ?? 0\nresources.total.set(fallback)"), errors: reported("queries.enemies.each().length") },
    { code: system("const sums = new Float64Array(queries.enemies.each().length)\nresources.sums.set(sums)"), errors: reported("queries.enemies.each().length") },
    // The four shapes the rule is for: a destination that says nothing of batches.
    { code: system("resources.enemyCount.set(queries.enemies.each().length)"), errors: reported("queries.enemies.each().length") },
    { code: `Game.Inspector("Game/Enemies", {}, ({ queries }) => { return queries.enemies.each().length })`, errors: reported("queries.enemies.each().length") },
    { code: system("local.alive = queries.enemies.each().length", "{ queries, local }"), errors: reported("queries.enemies.each().length") },
    { code: system("let total = 0\ntotal += queries.enemies.each().length\nresources.total.set(total)"), errors: reported("queries.enemies.each().length") },
    // Stored, emitted, or logged in a function that also loops over the batches: the loop does not make it their number.
    { code: system("for (const { count } of queries.enemies.each()) resources.sum.set(count)\nresources.enemyCount.set(queries.enemies.each().length)"), errors: reported("queries.enemies.each().length") },
    { code: system("for (const { count } of queries.enemies.each()) resources.sum.set(count)\nevents.wave.emit({ enemies: queries.enemies.each().length })"), errors: reported("queries.enemies.each().length") },
    // A loop over another query's batches says nothing about this one.
    { code: system("for (const { count } of queries.walls.each()) resources.sum.set(count)\nif (queries.enemies.each().length === 1) resources.lastOne.set(true)"), errors: reported("queries.enemies.each().length") },
    // The query's own name is not a name for the number.
    { code: system("resources.total.set(queries.chunks.each().length + queries.walls.count())"), errors: reported("queries.chunks.each().length", "queries.chunks") },
    // A helper whose parameter is not named for batches, and a function of another file's name.
    { code: "const spawnWave = (enemies: number) => enemies * 2\n" + system("resources.next.set(spawnWave(queries.enemies.each().length))"), errors: reported("queries.enemies.each().length") },
    { code: "import { ok } from \"./result.ts\"\n" + system("return ok(queries.enemies.each().length)"), errors: reported("queries.enemies.each().length") },
    // A number rounded and stored, not an index.
    { code: system("const half = Math.floor(queries.enemies.each().length / 2)\nresources.half.set(half)"), errors: reported("queries.enemies.each().length") },
    // devtools' ReplayWindow test: a count kept in a variable and then added up.
    { code: system("const count = queries.enemies.each().length\nif (count > 0) resources.born.update((born) => born + count)"), errors: reported("queries.enemies.each().length") },
    { code: system("let count = queries.enemies.each().length\ncount += 1\nif (count === 0) return"), errors: reported("queries.enemies.each().length") },
    // core's sub-states test: an inspector that returns it.
    { code: `Game.Inspector("Game/Names", {}, ({ queries }) => queries.named.each().length)`, errors: reported("queries.named.each().length", "queries.named") },
    { code: `Game.Inspector("Game/Names", {}, ({ queries }) => { return queries.named.each().length })`, errors: reported("queries.named.each().length", "queries.named") },
    // A `const` holding the batches, read for nothing but their number.
    { code: system("const batches = queries.enemies.each()\nresources.total.set(batches.length)"), errors: reported("batches.length") },
    { code: system("const all = queries.enemies.each()\nif (all.length === 0) return\nresources.total.set(all.length)"), errors: reported("all.length") },
    { code: system("const { length } = queries.enemies.each()\nresources.total.set(length)"), errors: reported("length") },
    { code: system("const batches = queries.enemies.each()\nconst { length } = batches\nresources.total.set(length)"), errors: reported("length") },
    { code: system("const { length: total } = queries.enemies.each()\nresources.total.set(total)"), errors: reported("total") },
    // The context taken apart another way.
    { code: system("resources.total.set(enemies.each().length)", "{ queries: { enemies }, resources }"), errors: reported("enemies.each().length", "enemies") },
    { code: system("resources.total.set(q.enemies.each().length)", "{ queries: q, resources }"), errors: reported("q.enemies.each().length", "q.enemies") },
    { code: system("context.resources.total.set(context.queries.enemies.each().length)", "context"), errors: reported("context.queries.enemies.each().length", "context.queries.enemies") },
    { code: system("const { enemies } = queries\nresources.total.set(enemies.each().length)"), errors: reported("enemies.each().length", "enemies") },
    { code: system("resources.total.set(queries.enemies.each()!.length)"), errors: reported("queries.enemies.each()!.length") },
    // A helper handed the context's queries, and a name the file does not declare (a snippet).
    { code: "function totalOf(queries) { return queries.enemies.each().length }", errors: reported("queries.enemies.each().length") },
    { code: "resources.total.set(queries.enemies.each().length)", errors: reported("queries.enemies.each().length") }
  ]
})
