// Three small deterministic games, each written three times: `ritmo/` on the
// public Ritmo API, `direct/` in plain TypeScript, and `tuned/` on hand-written
// typed arrays. `bench/present.mjs` builds them for production and plays each in
// a real browser; this file is the model every port must agree with.
//
// Every actor has an id, an x, and a velocity v, in exact integer arithmetic.
// - catch (12 actors): the input steers a catcher; an actor that lands near it
//   scores and turns around.
// - crowd (2,048 actors): one actor in sixteen is removed each step and scores,
//   and a new one spawns in its place.
// - arena (512 actors): some actors turn around each step, a digest of the
//   world is scored every 30 steps, and the last step can be rewound.
import type { make } from "./direct/game.ts"

export type Kind = Parameters<typeof make>[0]
export const sizes = { catch: 12, crowd: 2048, arena: 512 }

// Independent row model. No in-place update or reused outputs.
export const reference = (kind: Kind, n: number, seed: number) => {
  let tick = 0
  let score = 0
  let last = 0
  const spawn = () => {
    const id = ++last
    return { id, x: (id * 37 + seed) % 1024, v: 1 + id % 7 }
  }
  let actors = Array.from({ length: n }, spawn)
  return {
    step(input: number) {
      tick++
      const next = []
      for (const actor of actors) {
        const { id } = actor
        let { v } = actor
        if (kind === "arena" && (id + input + tick) % 31 === 0) v = 8 - v
        const x = (actor.x + v + (kind === "crowd" ? input : 0)) % 1024
        if (kind === "catch" && Math.abs(x - 32 * input) <= 15) {
          score++
          v = 8 - v
        }
        if (kind === "arena" && tick % 30 === 0) score += id * x + v
        if (kind === "crowd" && (id + tick) % 16 === 0) score += x
        else next.push({ id, x, v })
      }
      while (next.length < n) next.push(spawn())
      actors = next
    },
    score: () => score,
    rows: () => actors.map(({ id, x, v }) => [id, x, v])
  }
}

export const inputTape = (seed: number, count: number) => Array.from({ length: count }, () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed >>> 27
})
