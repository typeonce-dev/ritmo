Implement three small deterministic games in a single file game.ts. Export
make(kind: "catch" | "crowd" | "arena", n: number, seed: number) returning
{step(input: number): void, rows(): number[][], score(): number, rewind(): void}.
ES modules, strict TypeScript, no casts, no dependencies except assigned stack.
All math is exact integer arithmetic. Each game has n independently addressable
actors, IDs 1..n. Initially x=(id*37+seed)%1024, v=1+id%7, score=0, tick=0.
rows() returns detached [id,x,v] rows in ascending ID order for a shared renderer.
Every step increments tick first, then processes actors in ascending ID order.
Input is an integer 0..31, seed 1..65535. No wall clock, randomness or I/O.
- catch (n=12): input steers a catcher at 32*input. Move x=(x+v)%1024.
  For each new x within absolute distance 15 of catcher, increment score and
  flip that actor's velocity to 8-v.
- crowd (n=2048): move x=(x+v+input)%1024. Then remove all actors where
  (id+tick)%16===0, scoring their new x. For each removed, spawn one new
  actor using the next never-used ID and initial formula. New actors first
  move on the next tick.
- arena (n=512): before every step keep one rollback point. If
  (id+input+tick)%31===0, first set v=8-v. Move x=(x+v)%1024.
  Whenever tick is divisible by 30, add the sum of id*x+v across all actors
  to score as a network digest. rewind() restores all state from immediately
  before the last step. Called only once per point, only in arena.
For the Ritmo stack, use the public Game schema, one entity per actor,
declared systems and runtime ticks for gameplay. Use only shipped docs and
public declarations. For direct TypeScript use standard JS/TS alone.
Only edit game.ts in your assigned directory. Do not inspect other builds or
repository internals. Budget up to 6 minutes, 2 typecheck attempts, 2 smoke
runs. No benchmarking. Return your result without committing.
