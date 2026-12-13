import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

const rule = plugin.rules["no-infinity-in-simulation-data"]!

/** A system around `body`, run for each row `i` of the columns `hp`, `position`, and `range`. */
const system = (body: string) =>
  `Game.System("Game/S", {}, ({ queries, local }) => { for (const { count, hp, position, range } of queries.x.each()) for (let i = 0; i < count; i++) {\n${body}\n} })`

tester.run("no-infinity-in-simulation-data", rule, {
  valid: [
    "const dash = { since: null, charges: 2 }",
    // Local search seeds are not data.
    "function find() { let nearest = { distance: Infinity, id: -1 }; for (const t of targets) if (t.d < nearest.distance) nearest = { distance: t.d, id: t.id }; return nearest.id }",
    // A fallback that is only compared.
    "function first() { const hit = sweep ?? { time: Infinity }; return hit.time < limit }",
    "if ((sweep ?? { time: Infinity }).time < best.time) best = sweep",
    // Values tried one by one (integration/algorithms spatialGrid.test.ts).
    // A seed checked before it is stored.
    "function find() { let best = Infinity; for (const d of distances) best = Math.min(best, d); return best === Infinity ? null : { distance: best } }",
    "function find() { let best = Infinity; for (const d of distances) best = Math.min(best, d); return Number.isFinite(best) ? { distance: best } : null }",
    // Math with Infinity as an argument gives a finite number for a finite input.
    "const clamped = { x: Math.min(x, Infinity) }",
    "const value = { x: make(limit) }",
    // A local named Infinity is not the global.
    "const Infinity = 5; const limit = { max: Infinity }",
    // An array of the search's own, seeded: not a column, and never stored.
    "function shortest(n) { const dist = []; for (let i = 0; i < n; i++) dist[i] = Infinity; const best = new Float64Array(n); best[0] = -Infinity; const scores = {}; scores[\"none\"] = NaN; return [dist, best, scores] }",
    "for (const row of grid.each()) row.cost[0] = Infinity",
    system("local.reach[i] = Infinity"),
    // Writes to a column that stay finite.
    system("hp[i] = Math.min(hp[i], Infinity)\nif (hp[i] === Infinity) continue"),
    system("let nearest = Infinity\nfor (const d of distances) nearest = Math.min(nearest, d)\nrange[i] = Number.isFinite(nearest) ? nearest : null")
  ],
  invalid: [
    // Written to a column of a query's batch.
    { code: system("hp[i] = Infinity"), errors: [{ messageId: "nonFinite", data: { text: "hp[i] = Infinity" } }] },
    { code: system("position.x[i] = NaN"), errors: [{ messageId: "nonFinite", data: { text: "position.x[i] = NaN" } }] },
    { code: system("range[i] = Number.POSITIVE_INFINITY\nrange[i] = 1 / 0\nhp[i] = -Infinity"), errors: [
      { messageId: "nonFinite", data: { text: "range[i] = Number.POSITIVE_INFINITY" } },
      { messageId: "nonFinite", data: { text: "range[i] = 1 / 0" } },
      { messageId: "nonFinite", data: { text: "hp[i] = -Infinity" } }
    ] },
    { code: system("const LIMIT = Infinity\nhp[i] = LIMIT"), errors: [{ messageId: "nonFinite", data: { text: "hp[i] = LIMIT" } }] },
    {
      code: system("let nearest = Infinity\nfor (const d of distances) nearest = Math.min(nearest, d)\nrange[i] = nearest"),
      errors: [{ messageId: "seed", data: { text: "range[i] = nearest", name: "nearest", value: "Infinity" } }]
    },
    {
      code: `Game.System("Game/S", {}, ({ queries }) => { const batches = queries.x.each(); for (const batch of batches) batch.hp[0] = Infinity })`,
      errors: [{ messageId: "nonFinite", data: { text: "batch.hp[0] = Infinity" } }]
    },
    {
      // spirit-call src/features/team.ts
      code: "const fresh = () => ({ dash: { remaining: 0, since: Infinity, perfect: false } })",
      errors: [{ messageId: "nonFinite", data: { text: "since: Infinity" } }]
    },
    {
      // spirit-call src/features/arena.ts
      code: "commands.spawnIn(RunScope, Game.Command.spawn([Ground, { remaining: Infinity, duration: Infinity, permanent: true }]))",
      errors: [
        { messageId: "nonFinite", data: { text: "remaining: Infinity" } },
        { messageId: "nonFinite", data: { text: "duration: Infinity" } }
      ]
    },
    {
      // spirit-call src/features/combat.ts
      code: "resources.passiveCooldowns.set({ ...cooldowns, [windKey]: Infinity })",
      errors: [{ messageId: "nonFinite", data: { text: "[windKey]: Infinity" } }]
    },
    { code: "const floor = { min: -Infinity }", errors: [{ messageId: "nonFinite", data: { text: "min: -Infinity" } }] },
    { code: "const unknown = { score: NaN }", errors: [{ messageId: "nonFinite", data: { text: "score: NaN" } }] },
    { code: "const lob = { maxRange: Number.POSITIVE_INFINITY }", errors: [{ messageId: "nonFinite", data: { text: "maxRange: Number.POSITIVE_INFINITY" } }] },
    // Infinity written another way.
    { code: "const dash = { since: Math.min() }", errors: [{ messageId: "nonFinite", data: { text: "since: Math.min()" } }] },
    // In an array.
    { code: "data.range.set(entity, [0, Infinity])", errors: [{ messageId: "nonFinite", data: { text: "Infinity" } }] },
    // Through a call whose result is stored.
    { code: "commands.spawn([Dash, { dash: make(Infinity) }])", errors: [{ messageId: "nonFinite", data: { text: "dash: make(Infinity)" } }] },
    // A seed stored unchecked: it stays Infinity when the search finds nothing.
    {
      code: "function nearest() { let best = Infinity; for (const d of distances) best = Math.min(best, d); return { distance: best } }",
      errors: [{ messageId: "seed", data: { text: "distance: best", name: "best", value: "Infinity" } }]
    },
    {
      code: "function nearest() { let best = Infinity; for (const d of distances) best = Math.min(best, d); data.target.set(entity, [best]) }",
      errors: [{ messageId: "seed", data: { text: "best", name: "best", value: "Infinity" } }]
    },
    { code: "const LIMIT = Infinity\nconst pool = { max: LIMIT }", errors: [{ messageId: "nonFinite", data: { text: "max: LIMIT" } }] },
    {
      // A nested literal in a seed is still the seed's.
      code: "let nearest = { at: { distance: Infinity } }\nconst found = { since: 1 / 0, distance: nearest }",
      errors: [{ messageId: "nonFinite", data: { text: "since: 1 / 0" } }]
    },
    {
      // A fallback that is stored, not only compared.
      code: "function first() { const hit = sweep ?? { time: Infinity }; data.hit.set(entity, hit) }",
      errors: [{ messageId: "nonFinite", data: { text: "time: Infinity" } }]
    }
  ]
})
