import plugin from "@typeonce/oxlint-plugin-ritmo"
import { correctShapes } from "./correct-shapes.ts"
import { tester } from "./tester.ts"

const rule = plugin.rules["no-row-index-past-count"]!

/** A system around `body`, with `queries` and `resources` in scope. */
const system = (body: string) => `Game.System("Game/S", { queries: { x: X } }, ({ queries, resources }) => {\n${body}\n})`

/** The rows of one batch, destructured, around `body`. */
const rows = (body: string) => system(`for (const { count, entities, position, hp, alive, contact } of queries.x.each()) {\n${body}\n}`)

/** Two batches `a` and `b` with a loop over the rows of each (`i` and `j`), around `body`. */
const pairs = (body: string, second = "batches") =>
  system(`const batches = queries.x.each()\nfor (const a of batches) for (let i = 0; i < a.count; i++) for (const b of ${second}) for (let j = 0; j < b.count; j++) {\n${body}\n}`)

tester.run("no-row-index-past-count", rule, {
  valid: [
    // Correct code written to break the rule after it was tightened.
    ...correctShapes["no-row-index-past-count"],
    rows("for (let i = 0; i < count; i++) { hp[i] = hp[i] - 1; position.x[i] += 1; contact.transition(i, { from: \"a\", to: \"b\" }); resources.seen.set(entities[i]) }"),
    // The bound is below the count.
    rows("for (let i = 0; i <= count - 1; i++) hp[i] = 0"),
    rows("const last = count - 1\nfor (let i = 0; i <= last; i++) hp[i] = 0"),
    // Counting down from the last row.
    rows("for (let i = count - 1; i >= 0; i--) hp[i] = 0"),
    rows("for (let i = count; i-- > 0;) hp[i] = 0"),
    rows("for (let i = count; i > 0; i--) hp[i - 1] = 0"),
    // Counting from 1: the row is `i - 1`, and `hp[i]` is read only below the count.
    rows("for (let i = 1; i <= count; i++) resources.sum.set(hp[i - 1])"),
    rows("for (let i = 1; i <= count; i++) { const before = hp[i - 1]; if (i < count) resources.sum.set(before + hp[i]) }"),
    // A pass over the end that tests for it.
    rows("let start = 0\nfor (let i = 0; i <= count; i++) { if (i === count || hp[i] !== hp[start]) { flush(start, i); start = i } }"),
    rows("for (let i = 0; i <= count; i++) { const value = i < count ? hp[i] : 0; resources.sum.set(value) }"),
    rows("for (let i = 0; i <= count; i++) { if (i === count) break; hp[i] = 0 }"),
    rows("for (let i = 0; i <= count; i++) { if (i >= count) continue; hp[i] = 0 }"),
    rows("for (let i = 0; i <= count; i++) { if (i === count) return; hp[i] = 0 }"),
    rows("for (let i = 0; i <= count; i++) { i < count && (hp[i] = 0) }"),
    rows("for (let i = 0; i <= count; i++) { switch (i === count) { case false: hp[i] = 0 } }"),
    rows("for (let i = 0; i <= count; i++) { try { check(i) } catch { hp[i] = 0 } }"),
    rows("for (let i = 0; i <= count; i++) resources.sum.set(alive?.[i])"),
    rows("for (let i = 0; i <= count; i++) later.push(() => hp[i])"),
    rows("for (let i = 0; i <= count; i++) { for (let k = 0; k < i && i < count; k++) hp[i] += 1 }"),
    // A sentinel pass that reads the row first and throws it away at the end: the body compares the index.
    rows("let start = 0\nconst runs = []\nfor (let i = 1; i <= count; i++) {\n  const here = alive[i]\n  if (i === count || here !== alive[start]) { runs.push([start, i]); start = i }\n}"),
    rows("let total = 0\nfor (let i = 0; i <= count; i++) { const value = hp[i]; total += i !== count ? value : 0 }\nresources.sum.set(total)"),
    rows("for (let i = count; i >= 0; i--) { const below = hp[i]; if (i + 1 <= count - 1) hp[i + 1] = below }"),
    // The row is not the index itself.
    rows("for (let i = 0; i <= count; i++) hp[i % count] = 0"),
    rows("for (let i = 0; i <= count; i++) { const k = i % count; hp[k] = 0 }"),
    // An array of the game's own with `count + 1` entries.
    rows("let total = 0\nfor (let i = 0; i <= count; i++) { weights[i] = total; if (i < count) total += hp[i] }"),
    // A body that moves the index.
    rows("for (let i = 0; i <= count; i++) { if (i === count) i = 0; hp[i] = 0; break }"),
    rows("for (let i = 0; i <= count; i++) { hp[i] = 0; i += extra }"),
    // Not a `for` over an index.
    rows("let k = 0\nwhile (k < count) { hp[k] = 0; k++ }"),
    rows("for (let i = 0; i < count; i++) damage(hp, i)"),
    rows("for (let i = 0; i <= count; i += 2) hp[i] = 0"),
    // Pairs of one batch.
    rows("for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) resources.sum.set(hp[i] + hp[j])"),
    system("for (const a of queries.x.each()) { const same = a; for (let i = 0; i < a.count; i++) for (let j = i + 1; j < same.count; j++) resources.sum.set(a.x[j] - same.x[i]) }"),
    // Aliases, renamed and nested destructuring.
    system("for (const batch of queries.x.each()) { const { count } = batch; const xs = batch.position.x; const { position: p, velocity: { x: vx, y: vy } } = batch; for (let i = 0; i < count; i++) { xs[i] += vx[i]; p.y[i] += vy[i] } }"),
    // A `let` holds no one value, and a parameter is not known to be a batch or its count.
    system("for (const batch of queries.x.each()) { let remaining = batch.count; remaining -= 1; for (let i = 0; i <= remaining; i++) batch.hp[i] = 0 }"),
    "function sweep(batch, i) { return batch.hp[i] }",
    "function all(count, hp) { for (let i = 0; i <= count; i++) hp[i] = 0 }",
    // A `count` that is not the batch's.
    system("const count = items.length\nfor (let i = 0; i <= count; i++) weights[i] = i"),
    system("const { count: bins, values } = resources.histogram.get()\nfor (let i = 0; i <= bins; i++) resources.sum.set(values[i])"),
    rows("for (let i = 0; i < count; i++) { const count = 3; for (let w = 0; w <= count; w++) resources.sum.set(weights[w] + hp[i]) }"),
    rows("for (let i = 0; i < count; i++) { const one = position[i]; for (let n = 0; n <= one.count; n++) resources.sum.set(one.points[n]) }"),
    // Not a query's batches: another object's `each()`, the file's own `queries`, a query in a helper's parameter.
    "function step(query) { for (const { count, hp } of query.each()) for (let i = 0; i <= count; i++) hp[i] = 0 }",
    "for (const { count, cells } of grid.each()) for (let i = 0; i <= count; i++) cells[i] = 0",
    "const queries = db.open()\nfor (const { count, hp } of queries.x.each()) for (let i = 0; i <= count; i++) hp[i] = 0",
    // Two batches, each column at its own batch's row (integration/netcode game.ts, integration/algorithms simulation.ts).
    pairs("resources.sum.set(a.x[i] - b.x[j])"),
    pairs("resources.sum.set(a.hp[i] + b.hp[j])", "queries.other.each()"),
    system("for (const { count: an, entities: ae, position: ap } of queries.x.each()) for (let i = 0; i < an; i++) for (const { count: bn, entities: be, position: bp } of queries.other.each()) for (let j = 0; j < bn; j++) { if (ae[i] !== be[j]) resources.sum.set(ap[i].x - bp[j].x) }"),
    // Zipped up to the smaller batch.
    system("const batches = queries.x.each()\nfor (const a of batches) for (const b of batches) { const n = Math.min(a.count, b.count); for (let z = 0; z < n; z++) resources.sum.set(a.x[z] + b.x[z]) }"),
    system("const batches = queries.x.each()\nfor (const a of batches) for (const b of batches) for (let z = 0; z < a.count && z < b.count; z++) resources.sum.set(a.x[z] + b.x[z])"),
    // A row read from the other batch, and two queries kept row for row with no loop over the second.
    pairs("resources.sum.set(a.hp[b.slot[j]] + a.hp[i])", "queries.targets.each()"),
    system("for (const a of queries.x.each()) for (const b of queries.mirror.each()) for (let i = 0; i < a.count; i++) resources.sum.set(a.x[i] + b.x[i])"),
    // Batches picked by index are not known to differ.
    system("const batches = queries.x.each()\nfor (let k = 0; k < batches.length; k++) for (let i = 0; i < batches[k].count; i++) for (let m = 0; m < batches.length; m++) for (let j = 0; j < batches[m].count; j++) resources.sum.set(batches[k].x[i] - batches[m].x[j])"),
    system("const batches = queries.x.each()\nfor (let k = 0; k < batches.length; k++) { const a = batches[k]; for (let m = k; m < batches.length; m++) { const b = batches[m]; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j]) } }"),
    // The code compares the two batches: they may be one.
    system("const batches = queries.x.each()\nfor (const a of batches) for (const b of batches) { if (a !== b) continue; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j]) }"),
    // The code relates the two batches by something else: their places, a member of each, their sizes.
    system("const batches = queries.x.each()\nfor (const [ka, a] of batches.entries()) for (const [kb, b] of batches.entries()) { if (ka !== kb) continue; for (let i = 0; i < a.count; i++) for (let j = i + 1; j < b.count; j++) resources.sum.set(a.x[j] - b.x[i]) }"),
    system("const batches = queries.x.each()\nbatches.forEach((a, ka) => batches.forEach((b, kb) => { if (ka !== kb) return; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j]) }))"),
    system("const batches = queries.x.each()\nfor (const a of batches) for (const b of batches) { if (a.entities !== b.entities) continue; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j]) }"),
    system("const batches = queries.x.each()\nfor (const a of batches) for (const b of batches) { if (!Object.is(a, b)) continue; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j]) }"),
    system("for (const a of queries.x.each()) for (const b of queries.other.each()) { if (b.count > a.count) continue; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j] + b.x[j]) }"),
    system("const batches = queries.x.each()\nfor (const [ka, a] of batches.entries()) for (const [kb, b] of batches.entries()) { const same = ka === kb; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) if (same) resources.sum.set(a.x[j]) }"),
    system("const batches = queries.x.each()\nfor (const a of batches) for (const b of batches) { const same = a.entities[0] === b.entities[0]; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) if (same) resources.sum.set(a.x[j]) }"),
    // The other batch's row is tested before it is used.
    pairs("if (j < a.count) resources.sum.set(a.x[j])"),
    pairs("if (j >= a.count) continue\nresources.sum.set(a.x[j])"),
    // Stored and parameter indices (website/src/demos/town/systems.ts).
    system("const batch = queries.x.each()[0]\nconst at = resources.cursor.get()\nresources.sum.set(batch.hp[at] + batch.hp[0] + batch.hp[batch.count - 1])")
  ],
  invalid: [
    {
      code: rows("for (let i = 0; i <= count; i++) hp[i] = 1"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    {
      code: rows("for (let i = 1; i <= count; i++) hp[i] = hp[i - 1]"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    {
      // `alive[i]` is read on every pass.
      code: rows("for (let i = 0; i <= count; i++) { if (alive[i]) hp[i] -= 1 }"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "alive[i]" } }]
    },
    {
      code: rows("for (let i = 0; i <= count; i++) contact.transition(i, { from: \"a\", to: \"b\" })"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "contact.transition(i, { from: \"a\", to: \"b\" })" } }]
    },
    {
      code: rows("for (let i = 0; i <= count; i++) resources.sum.set(contact.get(i))"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "contact.get(i)" } }]
    },
    {
      code: rows("const { x } = position\nfor (let i = 0; i <= count; i++) x[i] += position.y[i]"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "x[i]" } }]
    },
    {
      code: rows("for (let i = 0; i <= count; i += 1) resources.sum.set(hp[i]!)"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    {
      code: rows("for (let i = 0; i <= count; ++i) { try { hp[i] = 0 } finally { done() } }"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    {
      // A comparison of values, not of the index: nothing treats row `count` apart.
      code: rows("for (let i = 0; i <= count; i++) { if (hp[i] > 0) alive[i] = true }"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    {
      // The index of another loop compared, not this one's.
      code: rows("for (let i = 0; i <= count; i++) { hp[i] = 0; for (let k = 0; k < 3; k++) if (k === 2) resources.sum.set(k) }"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    // Counting down from the count.
    {
      code: rows("for (let i = count; i >= 0; i--) hp[i] = 0"),
      errors: [{ messageId: "fromCount", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    {
      code: rows("for (let i = count; i > 0; i -= 1) hp[i] = 0"),
      errors: [{ messageId: "fromCount", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    // The batch, its count, and its columns under other names.
    {
      code: system("for (const batch of queries.x.each()) { for (let i = 0; i <= batch.count; i++) batch.hp[i] = 0 }"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "batch.count", access: "batch.hp[i]" } }]
    },
    {
      code: system("for (const batch of queries.x.each()) { const xs = batch.position.x; const n = batch.count; for (let i = 0; i <= n; i++) xs[i] = 0 }"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "n", access: "xs[i]" } }]
    },
    {
      code: system("for (const { count: n, hp: health } of queries.x.each()) for (let row = 0; row <= n; row++) health[row] = 0"),
      errors: [{ messageId: "inclusive", data: { index: "row", count: "n", access: "health[row]" } }]
    },
    {
      code: system("queries.x.each().forEach((batch) => { for (let i = 0; i <= batch.count; i++) batch.hp[i] = 0 })"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "batch.count", access: "batch.hp[i]" } }]
    },
    {
      code: system("const first = queries.x.each()[0]\nfor (let i = 0; i <= first.count; i++) first.hp[i] = 0"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "first.count", access: "first.hp[i]" } }]
    },
    {
      code: system("for (const [k, batch] of queries.x.each().entries()) for (let i = 0; i <= batch.count; i++) batch.hp[i] = k"),
      errors: [{ messageId: "inclusive", data: { index: "i", count: "batch.count", access: "batch.hp[i]" } }]
    },
    {
      // A helper handed the context's queries.
      code: "function step({ queries }) { for (const { count, hp } of queries.x.each()) for (let i = 0; i <= count; i++) hp[i] = 0 }",
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    {
      code: `Game.System("Game/S", { queries: { x: X } }, ({ queries: { x } }) => { for (const { count, hp } of x.each()) for (let i = 0; i <= count; i++) hp[i] = 0 })`,
      errors: [{ messageId: "inclusive", data: { index: "i", count: "count", access: "hp[i]" } }]
    },
    // A column of one batch at a row of another.
    {
      code: pairs("resources.sum.set(a.x[i] - a.x[j])"),
      errors: [{ messageId: "otherBatch", data: { access: "a.x[j]", index: "j", count: "b.count" } }]
    },
    {
      code: pairs("resources.sum.set(b.x[i] - b.x[j])"),
      errors: [{ messageId: "otherBatch", data: { access: "b.x[i]", index: "i", count: "a.count" } }]
    },
    {
      // Values of two rows compared: that relates two entities, not the two batches.
      code: pairs("if (a.x[i] < b.x[j]) resources.sum.set(a.x[j])"),
      errors: [{ messageId: "otherBatch", data: { access: "a.x[j]", index: "j", count: "b.count" } }]
    },
    {
      // A comparison of other batches says nothing of these two.
      code: system("const batches = queries.x.each()\nfor (const a of batches) for (let i = 0; i < a.count; i++) for (const b of batches) for (let j = 0; j < b.count; j++) for (const c of batches) { if (c === a) continue; resources.sum.set(b.x[i]) }"),
      errors: [{ messageId: "otherBatch", data: { access: "b.x[i]", index: "i", count: "a.count" } }]
    },
    {
      code: system("for (const { count: an, hp: ahp } of queries.x.each()) for (let i = 0; i < an; i++) for (const { count: bn, hp: bhp } of queries.other.each()) for (let j = 0; j < bn; j++) { resources.sum.set(ahp[j] + bhp[j]); if (ahp[i] > 0) bhp.set(i, 0) }"),
      errors: [
        { messageId: "otherBatch", data: { access: "ahp[j]", index: "j", count: "bn" } },
        { messageId: "otherBatch", data: { access: "bhp.set(i, 0)", index: "i", count: "an" } }
      ]
    }
  ]
})
