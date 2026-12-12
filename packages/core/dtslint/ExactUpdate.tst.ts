import { Descriptor, Schema } from "@typeonce/ritmo"
import * as Codecs from "../test/codecs.ts"
import type { ReadonlyValue, WriteCell } from "@typeonce/ritmo/Query"
import type { QueryIteration } from "@typeonce/ritmo/System"
import { describe, expect, it } from "tstyche"

type Shape = { readonly kind: "circle"; readonly radius: number } | { readonly kind: "box"; readonly width: number }

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Exact/Position")
const Health = Descriptor.TransientComponent(0)("Exact/Health")
const Path = Descriptor.TransientComponent<Array<number>>()("Exact/Path")
const Pair = Descriptor.TransientComponent<readonly [number, string]>()("Exact/Pair")
const Scores = Descriptor.TransientComponent<Record<string, number>>()("Exact/Scores")
const Body = Descriptor.TransientComponent<Shape>()("Exact/Body")
const Named = Descriptor.TransientComponent<{ x: number; label?: string }>()("Exact/Named")
const Seen = Descriptor.TransientComponent<ReadonlySet<string>>()("Exact/Seen")
const Loose = Descriptor.TransientComponent<unknown>()("Exact/Loose")
const Maybe = Descriptor.TransientComponent<{ x: number } | null>()("Exact/Maybe")
const Safe = Descriptor.ConstructedComponent(Codecs.struct({ x: Codecs.number, y: Codecs.number }))("Exact/Safe")
const Config = Descriptor.TransientResource<{ speed: number; debug: boolean }>()("Exact/Config")
const Tuning = Descriptor.ConstructedResource(Codecs.struct({ rate: Codecs.number }))("Exact/Tuning")

const Root = Schema.defineRoot("Exact")
const Game = Schema.bind(Schema.fragment({
  components: { Position, Health, Path, Pair, Scores, Body, Named, Seen, Loose, Maybe, Safe },
  resources: { Config, Tuning }
}), Root)

const Moves = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    health: Game.Query.write(Health),
    path: Game.Query.write(Path),
    pair: Game.Query.write(Pair),
    scores: Game.Query.write(Scores),
    body: Game.Query.write(Body),
    named: Game.Query.write(Named),
    seen: Game.Query.write(Seen),
    loose: Game.Query.write(Loose),
    maybe: Game.Query.write(Maybe),
    safe: Game.Query.write(Safe)
  }
})
const Reads = Game.Query({ selection: { position: Game.Query.read(Position) } })

const nudge = (moves: QueryIteration<typeof Game.schema, typeof Moves>) => {
  for (const { count, position } of moves.each()) {
    for (let i = 0; i < count; i++) position[i] = { ...position[i]!, x: position[i]!.x + 1 }
  }
}

// Generic over the value, `update` cannot see the result's fields: such a helper writes with `set`.
const apply = <T>(cell: WriteCell<T>, next: (value: ReadonlyValue<T>) => ReadonlyValue<T>) =>
  cell.set(next(cell.get()))

describe("update returns only the value's own fields", () => {
  it("accepts every shape a value can have", () => {
    Game.System("Exact/Valid", {
      queries: { moves: Moves, reads: Reads },
      resources: { config: Game.System.writeResource(Config), tuning: Game.System.writeResource(Tuning) }
    }, ({ queries, resources }) => {
      const one = queries.moves.single()
      if (one.ok) {
        const { data } = one.value
        data.position.update((p) => ({ ...p, x: p.x + 1 }))
        data.position.update((p) => ({ x: p.x, y: p.y }))
        data.position.update((p) => p)
        data.position.update((p): { x: number; y: number } => ({ ...p, x: 1 }))
        data.health.update((h) => h + 1)
        data.path.update((path) => [...path, 1])
        data.pair.update(([n, s]) => [n + 1, s])
        data.scores.update((scores) => ({ ...scores, extra: 1 }))
        data.body.update((body) => body.kind === "circle" ? { ...body, radius: body.radius + 1 } : body)
        data.body.update(() => ({ kind: "box", width: 2 }))
        data.named.update((n) => ({ ...n, label: "a" }))
        data.named.update((n) => ({ x: n.x }))
        data.seen.update((seen) => new Set([...seen, "a"]))
        data.loose.update(() => ({ anything: 1 }))
        data.maybe.update((m) => m === null ? { x: 0 } : null)
        data.safe.update((s) => ({ ...s, x: s.x + 1 }))
        data.safe.updateRaw((s) => ({ x: s.x + 1, y: s.y }))
        data.position.update((p) => JSON.parse(JSON.stringify(p)))
        apply(data.health, (h) => h + 1)
      }
      for (const { count, entities, position } of queries.reads.each()) {
        for (let i = 0; i < count; i++) {
          const read = position[i]!
          const moved = queries.moves.get(entities[i]!)
          if (moved.ok) moved.value.data.position.update(() => read)
        }
      }
      resources.config.update((c) => ({ ...c, speed: c.speed + 1 }))
      resources.config.update((c) => c)
      resources.tuning.update((t) => ({ ...t, rate: 2 }))
      resources.tuning.updateRaw((t) => ({ rate: t.rate * 2 }))
      nudge(queries.moves)
    })
  })

  it("rejects a field the value does not have, spread or not", () => {
    Game.System("Exact/Invalid", {
      queries: { moves: Moves },
      resources: { config: Game.System.writeResource(Config), tuning: Game.System.writeResource(Tuning) }
    }, ({ queries, resources }) => {
      const one = queries.moves.single()
      if (one.ok) {
        const { data } = one.value
        // @ts-expect-error Exact/Position has no field xx: return only its own fields
        data.position.update((p) => ({ ...p, xx: p.x + 1 }))
        // @ts-expect-error Exact/Position has no field zz: return only its own fields
        data.position.update((p) => ({ x: p.x, y: p.y, zz: 1 }))
        // @ts-expect-error Exact/Body has no field radiuss: return only its own fields
        data.body.update((body) => body.kind === "circle" ? { ...body, radiuss: 1 } : body)
        // @ts-expect-error Exact/Safe has no field z: return only its own fields
        data.safe.update((s) => ({ ...s, z: 1 }))
        // @ts-expect-error Exact/Safe has no field z: return only its own fields
        data.safe.updateRaw((s) => ({ ...s, z: 1 }))
      }
      // @ts-expect-error Exact/Config has no field extra: return only its own fields
      resources.config.update((c) => ({ ...c, extra: true }))
      // @ts-expect-error Exact/Tuning has no field rat: return only its own fields
      resources.tuning.updateRaw((t) => ({ ...t, rat: 2 }))
    })
  })
})
