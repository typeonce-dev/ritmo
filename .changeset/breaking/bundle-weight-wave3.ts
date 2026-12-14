import { Descriptor, Schema } from "@typeonce/ritmo"

const Position = Descriptor.TransientComponent<{ x: number }>()("Break3/Position")
const Velocity = Descriptor.TransientComponent<{ vx: number }>()("Break3/Velocity")
const Root = Schema.defineRoot("Break3")
const Game = Schema.bind(Schema.fragment({ components: { Position, Velocity } }), Root)
const Movers = Game.Query({ selection: { position: Game.Query.read(Position) } })

// ---case Game.Query.added is replaced by Query.added---
Game.Query.added(Position)

// ---case Game.Query.changed is replaced by Query.changed---
Game.Query.changed(Position)

// ---case Game.Query.anyOf is replaced by Query.anyOf---
Game.Query.anyOf(Game.Query.added(Position), Game.Query.changed(Velocity))

// ---case queries.x.rows() is replaced by Query.rows(queries.x)---
Game.Inspector("Break3/Read", { queries: { movers: Movers } }, ({ queries }) => queries.movers.rows())
