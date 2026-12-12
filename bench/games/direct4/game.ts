type Kind = "catch" | "crowd" | "arena";

export function make(kind: Kind, n: number, seed: number) {
  let nextId = 1;
  let tick = 0;
  let score = 0;
  let previousScore = 0;

  function spawn() {
    const id = nextId++;
    const x = (id * 37 + seed) % 1024;
    const v = 1 + id % 7;
    return { id, x, v, previousX: x, previousV: v };
  }

  const actors = Array.from({ length: n }, spawn);

  function step(input: number): void {
    tick++;
    switch (kind) {
      case "catch": {
        const catcher = 32 * input;
        for (const actor of actors) {
          actor.x = (actor.x + actor.v) % 1024;
          if (Math.abs(actor.x - catcher) <= 15) {
            score++;
            actor.v = 8 - actor.v;
          }
        }
        break;
      }
      case "crowd": {
        // Compact survivors in ID order before appending the higher IDs.
        let kept = 0;
        for (const actor of actors) {
          actor.x = (actor.x + actor.v + input) % 1024;
          if ((actor.id + tick) % 16 === 0) {
            score += actor.x;
          } else {
            actors[kept++] = actor;
          }
        }
        while (kept < n) actors[kept++] = spawn();
        break;
      }
      case "arena": {
        previousScore = score;
        const digest = tick % 30 === 0;
        for (const actor of actors) {
          actor.previousX = actor.x;
          actor.previousV = actor.v;
          if ((actor.id + input + tick) % 31 === 0) {
            actor.v = 8 - actor.v;
          }
          actor.x = (actor.x + actor.v) % 1024;
          if (digest) score += actor.id * actor.x + actor.v;
        }
        break;
      }
    }
  }

  function rewind(): void {
    if (kind !== "arena" || tick === 0) return;
    tick--;
    score = previousScore;
    for (const actor of actors) {
      actor.x = actor.previousX;
      actor.v = actor.previousV;
    }
  }

  return {
    step,
    rows: () => actors.map(({ id, x, v }) => [id, x, v]),
    score: () => score,
    rewind,
  };
}
