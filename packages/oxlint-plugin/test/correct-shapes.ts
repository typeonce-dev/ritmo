/**
 * Correct code written to break the rules about batches after they were
 * tightened: debug overlays and storage statistics, pools with a slot for
 * each batch, searches seeded with `Infinity`, clamps, loops that run to
 * `count`, pair loops, hand-written state machines. Each rule's test holds
 * its list as `valid` cases, so a shape reported once cannot come back.
 *
 * They are strings, not modules: each is a fragment around names it does not
 * declare (`spec`, `distances`), which is all a rule without types reads.
 * The fixtures in `corpus/correct` are the ones that compile.
 */
export const correctShapes = {
  "no-batch-count-as-entity-count": [
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
local.lines.push(["batches", queries.enemies.each().length].join(": "))
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
services.debug.gauge("ecs.batches.enemies", queries.enemies.each().length)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
console.log("%d chunks", queries.enemies.each().length)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const stats = { enemies: { batchCount: queries.enemies.each().length, rows: queries.enemies.count() } }
resources.stats.set(stats)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
while (local.buffers.length < queries.enemies.each().length) local.buffers.push(new Float32Array(4096))
let k = 0
for (const { count, hp } of queries.enemies.each()) { const buffer = local.buffers[k++]; for (let i = 0; i < count; i++) buffer[i] = hp[i] }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const n: BatchCount = queries.enemies.each().length
resources.storage.set(n)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
local.stats.maxBatches = Math.max(local.stats.maxBatches, queries.enemies.each().length)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
events.storage.emit({ kind: "split", batches: queries.enemies.each().length })
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const debug = { enemyBatches: () => queries.enemies.each().length }
services.panel.show(debug)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const label = queries.enemies.each().length === 1 ? "one batch" : "many batches"
resources.label.set(label)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
if (queries.enemies.each().length !== 1) return
const batch = queries.enemies.each().at(0)
resources.sum.set(batch.count)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const totals = Array(queries.enemies.each().length).fill(0)
queries.enemies.each().forEach((batch, k) => { totals[k] = batch.count })
resources.totals.set(totals)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const totals = new Array<number>(queries.enemies.each().length).fill(0)
for (const [k, batch] of queries.enemies.each().entries()) totals[k] = batch.count
resources.totals.set(totals)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
let k = 0
const n = queries.enemies.each().length
while (k < n) { resources.sum.set(queries.enemies.each().at(k).count); k++ }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (let k = queries.enemies.each().length; k-- > 0;) resources.sum.set(queries.enemies.each()[k].count)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const tail = queries.enemies.each()[queries.enemies.each().length - 1]
if (tail !== undefined) resources.sum.set(tail.count)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
local.cursor = (local.cursor + 1) % queries.enemies.each().length
const batch = queries.enemies.each()[local.cursor]
for (let i = 0; i < batch.count; i++) batch.hp[i] -= 1
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const perFrame = Math.ceil(queries.enemies.each().length / 4)
for (let k = local.next; k < local.next + perFrame; k++) { const batch = queries.enemies.each()[k % queries.enemies.each().length]; resources.sum.set(batch.count) }
local.next += perFrame
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const order = Array.from({ length: queries.enemies.each().length }, (_, k) => k)
order.sort((a, b) => queries.enemies.each()[b].count - queries.enemies.each()[a].count)
resources.order.set(order)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
if (queries.enemies.each().length > local.pools.length) local.pools.length = queries.enemies.each().length
let k = 0
for (const { count } of queries.enemies.each()) local.pools[k++] = count
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const seen = queries.enemies.each().length
expect(seen).toBe(1)
})`,
    `const describeStorage = (label: string, chunkCount: number) => \`\${label}: \${chunkCount}\`
export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
local.lines.push(describeStorage("enemies", queries.enemies.each().length))
})`,
    `function report(this: void, batches: number, rows: number) { return batches + "/" + rows }
export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
local.lines.push(report(queries.enemies.each().length, queries.walls.count()))
})`,
    `export const LogChunks = Game.System("Debug/Log", spec, ({ queries }) => { console.log(queries.enemies.each().length) })`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
if (local.prevBatches !== queries.enemies.each().length) { local.prevBatches = queries.enemies.each().length; local.dirty = true }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const perWorker = Math.ceil(queries.enemies.each().length / services.workers.count)
for (let w = 0; w < services.workers.count; w++) services.workers.assign(w, queries.enemies.each().slice(w * perWorker, (w + 1) * perWorker))
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
resources.dump.set(JSON.stringify({ enemies: { batches: queries.enemies.each().length } }))
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
if (queries.enemies.each().length * 4096 < queries.enemies.count()) throw new Error("more enemies than storage holds")
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const fill = queries.enemies.count() / (queries.enemies.each().length * 4096)
resources.fill.set(fill)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const [k, batch] of queries.enemies.each().entries()) { const isLast = k === queries.enemies.each().length - 1; if (isLast) resources.sum.set(batch.count) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
queries.enemies.each().forEach((batch, k) => { resources.progress.set((k + 1) / queries.enemies.each().length); resources.sum.set(batch.count) })
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
local.progress = \`\${local.cursor + 1}/\${queries.enemies.each().length}\`
const batch = queries.enemies.each()[local.cursor]
resources.sum.set(batch.count)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const n = queries.enemies.each().length
if (n < 2) return
const [first, second] = queries.enemies.each()
resources.sum.set(first.count + second.count)
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
if (queries.enemies.each().length !== local.sums.length) local.sums = new Float64Array(queries.enemies.each().length)
queries.enemies.each().forEach((batch, k) => { local.sums[k] = batch.count })
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (let k = local.pool.length; k < queries.enemies.each().length; k++) local.pool.push(new Float64Array(64))
let at = 0
for (const { count } of queries.enemies.each()) local.pool[at++].fill(count)
})`
  ],
  "no-infinity-in-simulation-data": [
    `const dist = new Float64Array(64).fill(Infinity)
dist[0] = 0
export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
range[i] = dist[node[i]] === Infinity ? -1 : dist[node[i]]
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
const reach = []
for (let c = 0; c < 8; c++) reach[c] = Infinity
reach[0] = 0
range[i] = Math.min(reach[0], 5)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let bestF = Infinity
let bestNode = -1
for (let n = 0; n < open.length; n++) if (f[open[n]] < bestF) { bestF = f[open[n]]; bestNode = open[n] }
if (bestNode < 0) continue
node[i] = bestNode
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let nearest = Infinity
for (const d of distances) if (d < nearest) nearest = d
if (nearest < Infinity) range[i] = nearest
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let nearest = Infinity
for (const d of distances) nearest = Math.min(nearest, d)
range[i] = nearest === Infinity ? -1 : nearest
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let nearest = Infinity
for (const d of distances) nearest = Math.min(nearest, d)
range[i] = Math.min(nearest, MAX_RANGE)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let top = -Infinity
for (let j = 0; j < count; j++) if (hp[j] > top) top = hp[j]
peak[i] = top
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let minX = Infinity
let maxX = -Infinity
for (let j = 0; j < count; j++) { minX = Math.min(minX, position.x[j]); maxX = Math.max(maxX, position.x[j]) }
range[i] = maxX - minX
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
hp[i] = Math.min(Math.max(hp[i], 0), Infinity)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
hp[i] = clamp(hp[i], -Infinity, cap)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
range[i] = -1
cost[i] = Number.MAX_VALUE
flow[i] = Number.MAX_SAFE_INTEGER
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
if (range[i] === Infinity || Number.isNaN(hp[i])) continue
range[i] = base[i]
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
hp[i] = Math.max(...parts)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
const WALL_COST = 1e9
cost[i] = blocked ? WALL_COST : 1
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
const INF = 1 << 30
cost[i] = INF
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let lowest = Number.POSITIVE_INFINITY
for (const n of neighbors) lowest = Math.min(lowest, cost[n])
if (lowest !== Number.POSITIVE_INFINITY) flow[i] = lowest
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
local.best[i] = Infinity
local.best[i] = Math.min(local.best[i], hp[i])
peak[i] = local.best[i]
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
const g = local.g
g.fill(Infinity)
g[0] = 0
cost[i] = g[0]
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let near = Infinity
for (const d of distances) near = Math.min(near, d)
heat[i] = heat[i] * 0.5 + (near === Infinity ? 0 : 1 / near)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const first = queries.x.each()[0]
let m = Infinity
for (const d of distances) m = Math.min(m, d)
if (first !== undefined && m !== Infinity) first.range[0] = m
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
range[i] = Math.hypot(position.x[i], position.y[i])
speed[i] = range[i] / 0.5
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
range[i] = candidates.reduce((m, c) => Math.min(m, c), Infinity)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
range[i] = Math.min(...candidates, Infinity)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
range[i] = pickNearest(i, Infinity)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let slowest = -Infinity
for (const lane of lanes) slowest = Math.max(slowest, lane.delay)
speed[i] = lanes.length === 0 ? 0 : slowest
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let best = Infinity
let bestAt = -1
for (let j = 0; j < count; j++) { if (j === i) continue; const d = Math.abs(position.x[j] - position.x[i]); if (d < best) { best = d; bestAt = j } }
node[i] = bestAt
if (bestAt >= 0) range[i] = best
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
const limit = unlimited ? Infinity : cap
hp[i] = Math.min(hp[i] + heal, limit)
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let total = 0
let least = Infinity
for (const part of parts) { total += part; least = Math.min(least, part) }
hp[i] = total
range[i] = parts.length > 0 ? least : 0
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
position[i] = { x: Math.min(position[i].x, Infinity), y: wrap(position[i].y, -Infinity, height) }
}
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) {
let lo = Infinity
let hi = -Infinity
for (const s of samples) { lo = Math.min(lo, s); hi = Math.max(hi, s) }
position[i] = { x: lo, y: hi }
}
}
})`
  ],
  "no-row-index-past-count": [
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
const prefix = new Float64Array(count + 1)
for (let i = 1; i <= count; i++) prefix[i] = prefix[i - 1] + hp[i - 1]
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i <= count; i++) { const atEnd = i === count; const v = atEnd ? 0 : hp[i]; resources.sum.set(v) }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = count; i > 0;) { i--; hp[i] = 0 }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i <= count; i++) { const last = i === count; if (last) { flush(); continue } hp[i] = 0 }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
const gaps = []
for (let i = 0; i <= count; i++) { const prev = i === 0 ? 0 : x[i - 1]; const next = i === count ? width : x[i]; gaps.push(next - prev) }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = count - 1; i >= 0; i--) if (hp[i] <= 0) commands.despawn(entities[i])
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
let sum = 0
for (let i = 0; i <= count - 2; i++) sum += x[i + 1] - x[i]
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i + 1 <= count; i++) hp[i] = 0
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
const n = Math.min(count, 64)
for (let i = 0; i <= n - 1; i++) hp[i] = 0
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const batches = queries.x.each()
for (const [ka, a] of batches.entries()) for (const [kb, b] of batches.entries()) { if (kb < ka) continue; const ax = a.position.x, bx = b.position.x; for (let i = 0; i < a.count; i++) for (let j = ka === kb ? i + 1 : 0; j < b.count; j++) resources.sum.set(ax[i] - bx[j]) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const batches = queries.x.each()
for (const a of batches) for (const b of batches) { const same = a.entities[0] === b.entities[0]; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) { if (same) resources.sum.set(a.x[j] - a.x[i]) } }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const a of queries.x.each()) for (const b of queries.y.each()) { const n = a.count < b.count ? a.count : b.count; for (let z = 0; z < n; z++) resources.sum.set(a.x[z] + b.x[z]) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const a of queries.x.each()) for (let i = 0; i < a.count; i++) for (const b of queries.y.each()) for (let j = 0; j < b.count; j++) { if (a.target[i] === b.entities[j]) resources.sum.set(b.hp[a.slot[i]]) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i <= count; i++) ring[i % (count + 1)] = i < count ? hp[i] : 0
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i < count; i++) for (let j = 0; j <= i; j++) m[i * count + j] = x[i] * x[j]
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i <= count; i++) offsets[i] = i * stride
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i <= count; i++) { i > 0 && (hp[i - 1] = prefix[i]) }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const a of queries.x.each()) for (const b of queries.mirror.each()) { if (a.count !== b.count) throw new Error("mirrors out of step"); for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j] - b.x[i]) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const a of queries.x.each()) for (const b of queries.y.each()) for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) { const row = j % a.count; resources.sum.set(a.x[row] + b.x[j]) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const a of queries.x.each()) { const n = a.count; for (let i = 0; i < a.count; i++) for (let j = 0; j < n; j++) resources.sum.set(a.x[j] - a.x[i]) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
let acc = 0
for (let i = 0; i <= count; i++) { if (i > 0) acc += hp[i - 1]; weights[i] = acc }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = count; i >= 1; i--) hp[i - 1] = 0
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
let top = 0
for (let i = count; i >= 0; i--) { if (i === count) { top = 0; continue } top = Math.max(top, hp[i]) }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
let run = 0
for (let i = 0; i <= count; i++) { const same = i < count && i > 0 && team[i] === team[i - 1]; if (same) run++; else { if (run > 0) runs.push(run); run = 1 } }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const [first] = queries.x.each()
if (first === undefined) return
for (let i = 0; i <= first.count - 1; i++) first.hp[i] = 0
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, hp } of queries.x.each()) { const end = count; for (let i = 0; i < end; i++) hp[i] = 0 }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 0; i <= count; i++) { const value = hp[i] ?? 0; if (i !== count) resources.sum.set(value) }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
const batches = queries.x.each()
for (let ka = 0; ka < batches.length; ka++) for (let kb = ka; kb < batches.length; kb++) { const a = batches[ka], b = batches[kb]; for (let i = 0; i < a.count; i++) for (let j = ka === kb ? i + 1 : 0; j < b.count; j++) resources.sum.set(a.x[i] - b.x[j]) }
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const { count, entities, hp, position, range, cost, peak, flow, node, base, heat, speed, alive, x, team } of queries.x.each()) {
for (let i = 1; i <= count; i++) { const here = i < count ? x[i] : Number.MAX_VALUE; resources.sum.set(here - x[i - 1]) }
}
})`,
    `export const S = Game.System("Game/S", spec, ({ queries, resources, local, events, services, commands }) => {
for (const a of queries.x.each()) for (const b of queries.x.each()) { if (a.count < b.count) continue; for (let i = 0; i < a.count; i++) for (let j = 0; j < b.count; j++) resources.sum.set(a.x[j] - b.x[j] + a.x[i]) }
})`
  ],
  "no-state-spread": [
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "idle") next = s
else if (s._tag === "run") next = { ...s, _tag: "run", speed: s.speed + 1 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
for (const one of states) { if (one._tag !== "air") break; out.push({ ...one, _tag: "air", vy: 0 }) }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
log(s._tag)
if (!isAir(s)) return s
return { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
switch (s._tag) { case "air": { if (s.vy > 0) return { ...s, _tag: "air", vy: 0 }; return s } case "ground": return s }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
switch (s._tag) { default: return s; case "air": return { ...s, _tag: "air", vy: 0 } }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
switch (s._tag) { case "ground": { throw new Error("grounded") } case "air": return { ...s, _tag: "air", vy: 0 } }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
next = s._tag === "air" ? (s.vy > 0 ? { ...s, _tag: "air", vy: 0 } : s) : s
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
s._tag === "air" && out.push({ ...s, _tag: "air", vy: 0 })
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag !== "air") { return s } else { return { ...s, _tag: "air", vy: 0 } }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "ground") return s
return { ...s, _tag: "air", vy: s.vy - 1 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
const mode = machines.mode.get()
if (mode._tag === "Talking") nextMachines.mode.set({ ...mode, _tag: "Talking", line: mode.line + 1 })
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
switch (s._tag) { case "air": return ({ ...s, _tag: "air", vy: 0 } satisfies Air); case "ground": return s }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
const tag = s._tag
if (tag === "air") next = { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s?._tag === "air") next = { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
next = bodies.map((b) => (b._tag === "air" ? { ...b, _tag: "air" as const, vy: 0 } : b))
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "air") { const { vy } = s; next = { ...s, _tag: "air", vy: vy - 1 } }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "air") apply(() => ({ ...s, _tag: "air", vy: 0 }))
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag !== "air") { log("skip"); return s }
return { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "ground" || s._tag === "crouch") return s
return { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
switch (s._tag) { case "ground": return s; case "crouch": return s; default: return { ...s, _tag: "air", vy: 0 } }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
log(s._tag)
next = Object.assign({}, s, { _tag: s._tag, vy: 0 })
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "air" && s.vy < 0) next = { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
while (s._tag === "air") { s = { ...s, _tag: "air", vy: s.vy - 1 }; if (s.vy < -9) break }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
const { _tag: kind } = s
if (kind === "air") next = { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
let at = 0
while (at < list.length) { const one = list[at++]; if (one._tag !== "air") continue; out.push({ ...one, _tag: "air", vy: 0 }) }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
switch (s._tag) { case "ground": if (jump) { return air(s) } else { return s } case "air": return { ...s, _tag: "air", vy: 0 } }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
next = s._tag !== "air" ? s : { ...s, _tag: "air", vy: 0 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (!(s._tag === "air")) return
for (const v of speeds) out.push({ ...s, _tag: "air", vy: v })
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
contact.transition(0, { from: "ground", to: "air", data: { vy: 2 } })
for (let i = 0; i < count; i++) { const c = contact[i]; if (c._tag !== "air") continue; contact.set(i, { ...c, _tag: "air", vy: c.vy - 1 }) }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
const state = machines.flow.get()
if (state._tag !== "Playing") return
nextMachines.flow.set({ ...state, _tag: "Playing", level: state.level + 1 })
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "air") { if (boost) { next = { ...s, _tag: "air", vy: 9 } } else { next = s } }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
if (s._tag === "dead") return s
if (s._tag !== "air") return { ...s, ticks: s.ticks + 1 }
return { ...s, _tag: "air", vy: s.vy - 1 }
return next
}`,
    `export function f(s, body, bodies, states, list, out, speeds, jump, boost, machines, nextMachines, contact, count) {
let next
log(s._tag)
if (isAirState(s)) next = { ...s, _tag: "air", vy: 0 }
return next
}`
  ]
} as const
