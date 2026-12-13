/**
 * Correct code that uses `Infinity` where it belongs: a search's seed that
 * the search replaces, a running maximum, a bound left open. Each system
 * writes a finite number to its column, and
 * `no-infinity-in-simulation-data` reports none of it.
 */
import { Game, Heal, Health, Peak, Position, Range, Target, Team, Unit, Wall } from "./game.ts"

const clamp = (value: number, min: number, max: number): number => (value < min ? min : value > max ? max : value)
/** The game's own number helpers, called through their module as a game calls its own. */
const Limits = { clamp, atMost: (value: number, max: number): number => (value > max ? max : value) }

const Towers = Game.Query({ selection: { position: Game.Query.read(Position), range: Game.Query.write(Range) }, with: [Wall] })
const Targets = Game.Query({ selection: { position: Game.Query.read(Position) }, with: [Unit] })

/** Each tower's distance to its nearest unit, written only when there is one. */
export const AcquireTargets = Game.System("Corpus/AcquireTargets", {
  queries: { towers: Towers, units: Targets }
}, ({ queries }) => {
  for (const { count, position, range } of queries.towers.each()) {
    for (let i = 0; i < count; i++) {
      let best = Infinity
      let found = -1
      for (const unit of queries.units.each()) {
        for (let j = 0; j < unit.count; j++) {
          const dx = unit.position.x[j]! - position.x[i]!
          const dy = unit.position.y[j]! - position.y[i]!
          const d = dx * dx + dy * dy
          if (d < best) {
            best = d
            found = unit.entities[j]!
          }
        }
      }
      if (found !== -1) range[i] = best
    }
  }
})

/** The highest health in each unit's team. A unit is of its own team, so the scan always finds one. */
export const TrackPeaks = Game.System("Corpus/TrackPeaks", {
  queries: {
    units: Game.Query({ selection: { health: Game.Query.read(Health), team: Game.Query.read(Team), peak: Game.Query.write(Peak) }, with: [Unit] }),
    all: Game.Query({ selection: { health: Game.Query.read(Health), team: Game.Query.read(Team) }, with: [Unit] })
  }
}, ({ queries }) => {
  for (const { count, team, peak } of queries.units.each()) {
    for (let i = 0; i < count; i++) {
      let high = -Infinity
      for (const other of queries.all.each()) {
        for (let j = 0; j < other.count; j++) {
          if (other.team[j] === team[i]) high = Math.max(high, other.health[j]!)
        }
      }
      peak[i] = high
    }
  }
})

/** How far each batch of units spreads, and each unit's nearest neighbour in it, kept as an object when there is one. */
export const MeasureSpread = Game.System("Corpus/MeasureSpread", {
  queries: {
    units: Game.Query({ selection: { position: Game.Query.read(Position), range: Game.Query.write(Range), target: Game.Query.write(Target) }, with: [Unit] })
  }
}, ({ queries }) => {
  for (const { count, entities, position, range, target } of queries.units.each()) {
    let minX = Infinity
    let maxX = -Infinity
    for (let j = 0; j < count; j++) {
      minX = Math.min(minX, position.x[j]!)
      maxX = Math.max(maxX, position.x[j]!)
    }
    for (let i = 0; i < count; i++) {
      range[i] = maxX - minX
      let best = Infinity
      let found = -1
      for (let j = 0; j < count; j++) {
        if (j === i) continue
        const d = Math.abs(position.x[j]! - position.x[i]!)
        if (d < best) {
          best = d
          found = entities[j]!
        }
      }
      if (found !== -1) target[i] = { id: found, distance: best }
      else target[i] = { id: -1, distance: Limits.clamp(maxX - position.x[i]!, 0, Infinity) }
    }
  }
})

const tiers = [30, 45, 80] as const

/** How much health the cheapest upgrade leaves: the seed is replaced by the first of a list that is never empty. */
export const PriceUpgrades = Game.System("Corpus/PriceUpgrades", {
  queries: { units: Game.Query({ selection: { health: Game.Query.read(Health), range: Game.Query.write(Range) }, with: [Unit] }) }
}, ({ queries }) => {
  for (const { count, health, range } of queries.units.each()) {
    for (let i = 0; i < count; i++) {
      let cheapest = Infinity
      for (const tier of tiers) cheapest = Math.min(cheapest, tier - health[i]!)
      range[i] = cheapest
      range[i] = tiers.reduce((least, tier) => Math.min(least, tier - health[i]!), Infinity)
    }
  }
})

/** Heals with no upper bound, and caps range with no lower one: a clamp gives back a number as finite as its input. */
export const ApplyHeals = Game.System("Corpus/ApplyHeals", {
  queries: {
    units: Game.Query({ selection: { health: Game.Query.write(Health), heal: Game.Query.read(Heal), range: Game.Query.write(Range) }, with: [Unit] })
  }
}, ({ queries }) => {
  for (const { count, health, heal, range } of queries.units.each()) {
    for (let i = 0; i < count; i++) {
      health[i] = clamp(health[i]! + heal[i]!, 0, Infinity)
      health[i] = Limits.atMost(health[i]!, Infinity)
      range[i] = Limits.clamp(range[i]!, -Infinity, 100)
      range[i] = Math.max(-Infinity, range[i]!)
    }
  }
})
