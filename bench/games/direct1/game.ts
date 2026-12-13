type Actor = { id: number, x: number, v: number }

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  function spawn(id: number): Actor {
    return { id, x: (id * 37 + seed) % 1024, v: 1 + id % 7 }
  }

  let actors = Array.from({ length: n }, (_, i) => spawn(i + 1))
  let nextId = n + 1
  let tick = 0
  let points = 0
  let backup = kind === "arena" ? actors.map(actor => ({ ...actor })) : []
  let previousPoints = 0

  function step(input: number): void {
    tick++
    switch (kind) {
      case "catch": {
        const catcher = 32 * input
        for (const actor of actors) {
          actor.x = (actor.x + actor.v) % 1024
          if (Math.abs(actor.x - catcher) <= 15) {
            points++
            actor.v = 8 - actor.v
          }
        }
        break
      }
      case "crowd": {
        // Compact survivors in order, then append the higher IDs.
        let kept = 0
        for (const actor of actors) {
          actor.x = (actor.x + actor.v + input) % 1024
          if ((actor.id + tick) % 16 === 0) {
            points += actor.x
          } else {
            actors[kept++] = actor
          }
        }
        while (kept < n) actors[kept++] = spawn(nextId++)
        break
      }
      case "arena": {
        previousPoints = points
        const digest = tick % 30 === 0
        for (let i = 0; i < n; i++) {
          const actor = actors[i]!
          backup[i]!.x = actor.x
          backup[i]!.v = actor.v
          if ((actor.id + input + tick) % 31 === 0) actor.v = 8 - actor.v
          actor.x = (actor.x + actor.v) % 1024
          if (digest) points += actor.id * actor.x + actor.v
        }
        break
      }
    }
  }

  function rewind(): void {
    tick--
    points = previousPoints
    const current = actors
    actors = backup
    backup = current
  }

  return {
    step,
    rows: () => actors.map(({ id, x, v }) => [id, x, v]),
    score: () => points,
    rewind,
  }
}
