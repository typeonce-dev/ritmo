// A hand-written control. Compact survivors in ID order, and swap complete
// output buffers only for arena, where every actor moves and rollback matters.
export const make = (kind: "catch" | "crowd" | "arena", n: number, seed: number) => {
  const ids = new Float64Array(n)
  let x = new Uint16Array(n)
  let velocity = new Uint8Array(n)
  let priorX = new Uint16Array(kind === "arena" ? n : 0)
  let priorVelocity = new Uint8Array(priorX.length)
  let last = 0
  let tick = 0
  let points = 0
  let priorPoints = 0
  let canRewind = false
  const spawn = (i: number) => {
    const id = ++last
    ids[i] = id
    x[i] = (id * 37 + seed) % 1024
    velocity[i] = 1 + id % 7
  }
  for (let i = 0; i < n; i++) spawn(i)

  const swap = () => {
    const oldX = x
    const oldV = velocity
    x = priorX
    velocity = priorVelocity
    priorX = oldX
    priorVelocity = oldV
  }
  const arena = (input: number) => {
    priorPoints = points
    tick++
    const digest = tick % 30 === 0
    for (let i = 0; i < n; i++) {
      const id = i + 1
      const v = (id + input + tick) % 31 === 0 ? 8 - velocity[i]! : velocity[i]!
      const next = (x[i]! + v) & 1023
      priorVelocity[i] = v
      priorX[i] = next
      if (digest) points += id * next + v
    }
    swap()
    canRewind = true
  }
  const crowd = (input: number) => {
    tick++
    let to = 0
    for (let i = 0; i < n; i++) {
      const id = ids[i]!
      const v = velocity[i]!
      const next = (x[i]! + v + input) & 1023
      if ((id + tick) % 16 === 0) points += next
      else {
        ids[to] = id
        x[to] = next
        velocity[to++] = v
      }
    }
    while (to < n) spawn(to++)
  }
  const catcher = (input: number) => {
    tick++
    const center = 32 * input
    for (let i = 0; i < n; i++) {
      const next = (x[i]! + velocity[i]!) & 1023
      x[i] = next
      if (Math.abs(next - center) <= 15) {
        velocity[i] = 8 - velocity[i]!
        points++
      }
    }
  }
  return {
    step: kind === "catch" ? catcher : kind === "arena" ? arena : crowd,
    rows: () => Array.from(ids, (id, i) => [id, x[i]!, velocity[i]!]),
    score: () => points,
    rewind() {
      if (!canRewind) throw new Error("No rollback point")
      swap()
      points = priorPoints
      tick--
      canRewind = false
    }
  }
}
