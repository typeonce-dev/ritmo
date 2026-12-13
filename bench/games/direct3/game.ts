export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  function spawn(id: number) {
    return { id, x: (id * 37 + seed) % 1024, v: 1 + id % 7 }
  }

  let actors = Array.from({ length: n }, (_, i) => spawn(i + 1))
  let nextId = n + 1
  let points = 0
  let tick = 0

  // Arena has a fixed roster, so alternate two buffers to keep the last frame.
  let previous = kind === "arena" ? actors.map(a => ({ ...a })) : []
  let previousPoints = 0

  function step(input: number): void {
    tick++
    if (kind === "catch") {
      const catcher = input * 32
      for (const a of actors) {
        a.x = (a.x + a.v) % 1024
        if (Math.abs(a.x - catcher) <= 15) {
          points++
          a.v = 8 - a.v
        }
      }
    } else if (kind === "crowd") {
      // Compact survivors in ID order before filling the tail with new IDs.
      let kept = 0
      for (const a of actors) {
        a.x = (a.x + a.v + input) % 1024
        if ((a.id + tick) % 16 === 0) {
          points += a.x
        } else {
          actors[kept++] = a
        }
      }
      while (kept < n) actors[kept++] = spawn(nextId++)
    } else {
      previousPoints = points
      const digest = tick % 30 === 0
      for (const a of actors) {
        const next = previous[a.id - 1]!
        next.v = (a.id + input + tick) % 31 === 0 ? 8 - a.v : a.v
        next.x = (a.x + next.v) % 1024
        if (digest) points += a.id * next.x + next.v
      }
      swapFrames()
    }
  }

  function swapFrames(): void {
    const temp = actors
    actors = previous
    previous = temp
  }

  function rewind(): void {
    if (kind === "arena") {
      swapFrames()
      points = previousPoints
      tick--
    }
  }

  return {
    step,
    rows: () => actors.map(a => [a.id, a.x, a.v]),
    score: () => points,
    rewind,
  }
}
