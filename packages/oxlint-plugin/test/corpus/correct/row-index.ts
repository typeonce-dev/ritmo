/**
 * Correct loops that `no-row-index-past-count` must leave alone: a pass that
 * runs to `count` and treats that index apart, and two batches the code knows
 * to be one, or to be no longer than each other, by something it compares.
 */
import { Game, Overlaps, Runs, Team, Unit, Units, Walls } from "./game.ts"

/** The runs of neighbouring rows of one team. The pass at `count` closes the last run, and what it read there is not used. */
export const FindRuns = Game.System("Corpus/FindRuns", {
  queries: { units: Game.Query({ selection: { team: Game.Query.read(Team) }, with: [Unit] }) },
  resources: { runs: Game.System.writeResource(Runs) }
}, ({ queries, resources }) => {
  const runs: Array<readonly [start: number, end: number]> = []
  for (const { count, team } of queries.units.each()) {
    let start = 0
    for (let i = 1; i <= count; i++) {
      const here = team[i]
      if (i === count || here !== team[start]) {
        runs.push([start, i])
        start = i
      }
    }
    // The same pass counting down, with the row read before the index is looked at.
    let teams = 0
    for (let i = count; i >= 0; i--) {
      const here = team[i] ?? -1
      if (i !== count && (i === 0 || here !== team[i - 1])) teams++
    }
    if (teams !== runs.length) runs.length = 0
  }
  resources.runs.set(runs)
})

const near = (ax: number, ay: number, bx: number, by: number): boolean => (ax - bx) * (ax - bx) + (ay - by) * (ay - by) < 16

/** Pairs of units close to each other, inside each batch: the two batches are one when their places are the same. */
export const CountNearPairs = Game.System("Corpus/CountNearPairs", {
  queries: { units: Units },
  resources: { overlaps: Game.System.writeResource(Overlaps) }
}, ({ queries, resources }) => {
  const batches = queries.units.each()
  let pairs = 0
  for (const [ka, a] of batches.entries()) {
    for (const [kb, b] of batches.entries()) {
      if (ka !== kb) continue
      for (let i = 0; i < a.count; i++) {
        for (let j = i + 1; j < b.count; j++) {
          if (near(a.position.x[i]!, a.position.y[i]!, a.position.x[j]!, a.position.y[j]!)) pairs++
        }
      }
    }
  }
  // The same pairs once more, by team, with the batches' places from `forEach`.
  batches.forEach((a, ka) => {
    batches.forEach((b, kb) => {
      if (ka !== kb) return
      for (let i = 0; i < a.count; i++) {
        for (let j = i + 1; j < b.count; j++) {
          if (a.team[i] === a.team[j]) pairs++
        }
      }
    })
  })
  resources.overlaps.set(pairs)
})

/** The same count, telling one batch from two by the batch itself and by its column of ids. */
export const CountNearPairsByIdentity = Game.System("Corpus/CountNearPairsByIdentity", {
  queries: { units: Units },
  resources: { overlaps: Game.System.writeResource(Overlaps) }
}, ({ queries, resources }) => {
  const batches = queries.units.each()
  let pairs = 0
  for (const a of batches) {
    for (const b of batches) {
      if (a.entities !== b.entities) continue
      for (let i = 0; i < a.count; i++) {
        for (let j = i + 1; j < b.count; j++) {
          if (near(a.position.x[i]!, a.position.y[i]!, a.position.x[j]!, a.position.y[j]!)) pairs++
        }
      }
    }
  }
  // One batch again, told by its first id.
  for (const a of batches) {
    for (const b of batches) {
      const same = a.entities[0] === b.entities[0]
      for (let i = 0; i < a.count; i++) {
        for (let j = i + 1; j < b.count; j++) {
          if (same && a.health[i] === a.health[j]) pairs++
        }
      }
    }
  }
  for (const a of batches) {
    for (const b of batches) {
      if (!Object.is(a, b)) continue
      for (let i = 0; i < a.count; i++) {
        for (let j = i + 1; j < b.count; j++) {
          if (a.team[i] === a.team[j]) pairs++
        }
      }
    }
  }
  resources.overlaps.set(pairs)
})

/**
 * Units against the walls of other teams. Wall `j` was spawned for unit `j`,
 * so its team is that unit's; a batch of walls longer than the batch of units
 * is skipped, which makes every row of the walls a row of the units.
 */
export const PairWithWalls = Game.System("Corpus/PairWithWalls", {
  queries: { units: Units, walls: Walls },
  resources: { overlaps: Game.System.writeResource(Overlaps) }
}, ({ queries, resources }) => {
  let pairs = 0
  for (const a of queries.units.each()) {
    for (const b of queries.walls.each()) {
      if (b.count > a.count) continue
      if (a.count !== b.count) pairs++
      for (let i = 0; i < a.count; i++) {
        for (let j = 0; j < b.count; j++) {
          if (a.team[i] !== a.team[j] && near(a.position.x[i]!, a.position.y[i]!, b.position.x[j]!, b.position.y[j]!)) pairs++
        }
      }
    }
  }
  resources.overlaps.set(pairs)
})
