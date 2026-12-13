type Actor = { id: number, x: number, v: number }
type Snapshot = { actors: Actor[], tick: number, score: number }

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  let tick = 0
  let score = 0
  let nextId = 1
  let rollback: Snapshot | undefined

  function spawn(): Actor {
    const id = nextId++
    return { id, x: (id * 37 + seed) % 1024, v: 1 + id % 7 }
  }

  let actors = Array.from({ length: n }, spawn)

  function step(input: number): void {
    if (kind === "arena") {
      rollback = { actors: actors.map(actor => ({ ...actor })), tick, score }
    }
    tick++

    switch (kind) {
      case "catch":
        for (const actor of actors) {
          actor.x = (actor.x + actor.v) % 1024
          if (Math.abs(actor.x - 32 * input) <= 15) {
            score++
            actor.v = 8 - actor.v
          }
        }
        break

      case "crowd": {
        for (const actor of actors) {
          actor.x = (actor.x + actor.v + input) % 1024
        }
        // Compact survivors in ID order before appending the new IDs.
        let kept = 0
        for (const actor of actors) {
          if ((actor.id + tick) % 16 === 0) score += actor.x
          else actors[kept++] = actor
        }
        while (kept < n) actors[kept++] = spawn()
        break
      }

      case "arena":
        for (const actor of actors) {
          if ((actor.id + input + tick) % 31 === 0) actor.v = 8 - actor.v
          actor.x = (actor.x + actor.v) % 1024
          if (tick % 30 === 0) score += actor.id * actor.x + actor.v
        }
        break
    }
  }

  function rewind(): void {
    if (!rollback) return
    actors = rollback.actors
    tick = rollback.tick
    score = rollback.score
    rollback = undefined
  }

  return {
    step,
    rows: (): number[][] => actors.map(({ id, x, v }) => [id, x, v]),
    score: () => score,
    rewind,
  }
}
