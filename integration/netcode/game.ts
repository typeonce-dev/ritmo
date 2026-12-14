/**
 * A small two-player shooter, deterministic so peers can run it apart and
 * agree: players move and fire from per-tick input, shots fly, hit, and
 * score, and a round ends at three hits and starts again. It stores an
 * entity handle in a component (a shot's owner) and a deadline (a
 * player's next shot), arms new shots through an
 * `added` filter (so it depends on every reader's position), draws from a
 * random state kept in a resource, keeps shots in a scope the round wipes,
 * and has a state machine with per-state data. Shots aim at the other
 * player and slow down through `Ops` (`atan2`, `cos`, `sin`, `exp`), so a
 * replay of a match checks that `Ops` gives the same bits on every engine.
 *
 * Input comes from one source service per runtime: each seat's input for
 * the tick being run, filled by a `Netcode` session (confirmed input, or a
 * guess) or, for the reference runtime, by the test.
 */
import { Clock, Command, Condition, Descriptor, Entity, EntityScope, Machine, Ops, Random, Schema, System } from "@typeonce/ritmo"
import { InputCapture } from "@typeonce/ritmo-browser"
import { Netcode } from "@typeonce/ritmo-netcode"

import { finite, guard, integer, nullable, struct, tuple } from "./codecs.ts"

export const Root = Schema.defineRoot("Netcode")
export const step = Clock.hz(60)

/** One player's input for one tick. */
export interface PlayerInput {
  readonly dx: -1 | 0 | 1
  readonly dy: -1 | 0 | 1
  readonly fire: boolean
}

const isStep = (raw: unknown): raw is -1 | 0 | 1 => raw === -1 || raw === 0 || raw === 1

/** How a remote seat's input is checked when it arrives. */
export const playerInput = guard("a player input", (raw: unknown): raw is PlayerInput => {
  if (typeof raw !== "object" || raw === null) return false
  const { dx, dy, fire } = raw as Record<string, unknown>
  return isStep(dx) && isStep(dy) && typeof fire === "boolean"
})

export const idle: PlayerInput = { dx: 0, dy: 0, fire: false }

export const arena = { width: 200, height: 100 } as const

const point = struct({ x: finite, y: finite })
export const Position = Descriptor.ConstructedComponent(point)("Netcode/Position")
/** A player's seat, and the step it may fire again on (`null` until its first shot). */
export const Player = Descriptor.ConstructedComponent(struct({
  seat: integer,
  ready: nullable(guard("a deadline", Clock.isDeadline(step)))
}))("Netcode/Player")
/** Steps between two shots of one player. */
const reload = Clock.durationOfSteps(step, 9)
/** A shot's velocity in units per tick, and the ticks it has left. */
export const Shot = Descriptor.ConstructedComponent(struct({
  owner: guard("a player handle", Entity.isHandle(Root, Player)),
  vx: finite,
  vy: finite,
  life: integer
}))("Netcode/Shot")
/** Units per tick a shot leaves the muzzle at. */
const muzzleSpeed = 4
/** The share of its speed a shot loses per second. */
const drag = 0.6

export const Time = Clock.resource("Netcode/Time", step)
export const Rng = Descriptor.ConstructedResource(Random.codec)("Netcode/Rng")
export const Score = Descriptor.ConstructedResource(tuple(integer, integer))("Netcode/Score")
export const InputSource = Descriptor.Service<Netcode.Source<PlayerInput>>()("Netcode/InputSource")
export const Inputs = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof InputSource>>()("Netcode/Inputs")
export const Hit = Descriptor.Event<{ readonly seat: number; readonly shot: number }>()("Netcode/Hit")

export const Game = Schema.bind(Schema.fragment({
  components: { Position, Player, Shot },
  resources: { Time, Rng, Score, Inputs },
  events: { Hit }
}), Root)

export const Round = Machine.make(Game, "Netcode/Round", {
  Playing: {},
  Over: struct({ winner: integer, left: integer })
}, { transitions: { Playing: ["Over"], Over: ["Playing"] } })
/** Shots belong to the rally: a round that ends wipes them. */
export const Rally = EntityScope.make(Game, "Netcode/Rally", { despawnOnExit: [Round, "Playing"] })

const playing = Condition.inState(Round, "Playing")

const Capture = InputCapture.system(Game, { name: "Netcode/Capture", source: InputSource, resource: Inputs })
const Ticking = Clock.system(Game, { name: "Netcode/Clock", resource: Time })

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

const Move = Game.System("Netcode/Move", {
  when: [playing],
  resources: { inputs: Game.System.readResource(Inputs) },
  queries: { players: Game.Query({ selection: { position: Game.Query.write(Position), player: Game.Query.read(Player) } }) }
}, ({ resources, queries }) => {
  const inputs = resources.inputs.get()
  for (const { count, position, player } of queries.players.each()) {
    for (let i = 0; i < count; i++) {
      const input = inputs[player[i]!.seat]!
      const at = position[i]!
      position[i] = { x: clamp(at.x + input.dx * 2, 0, arena.width), y: clamp(at.y + input.dy * 2, 0, arena.height) }
    }
  }
})

const Fire = Game.System("Netcode/Fire", {
  when: [playing],
  resources: {
    time: Game.System.thisTick(Game.System.readResource(Time)),
    inputs: Game.System.readResource(Inputs),
    rng: Game.System.writeResource(Rng)
  },
  queries: { players: Game.Query({ selection: { position: Game.Query.read(Position), player: Game.Query.write(Player) } }) },
  commands: Command.allow(Command.spawns(Position, Shot))
}, ({ resources, queries, commands }) => {
  const time = resources.time.get()
  const inputs = resources.inputs.get()
  const random = Random.draw(resources.rng)
  const playerBatches = queries.players.each()
  for (const { count, entities, position, player } of playerBatches) {
    for (let i = 0; i < count; i++) {
      const current = player[i]!
      if (current.ready !== null && !Clock.reached(time, current.ready)) continue
      if (!inputs[current.seat]!.fire) continue
      const at = position[i]!
      let target: { readonly x: number; readonly y: number } | undefined
      findOther: for (const otherBatch of playerBatches) {
        for (let j = 0; j < otherBatch.count; j++) {
          if (otherBatch.player[j]!.seat !== current.seat) {
            target = otherBatch.position[j]!
            break findOther
          }
        }
      }
      // Aim at the other player, a little off: the spread is the game's randomness.
      const aim = target === undefined ? (current.seat === 0 ? 0 : Math.PI) : Ops.atan2(target.y - at.y, target.x - at.x)
      const heading = aim + random.integer(-2, 3) * 0.05
      commands.spawnIn(Rally, Game.Command.spawn(
        [Position, { x: at.x, y: at.y }],
        [Shot, { owner: Game.Entity.handle(entities[i]!, Player), vx: Ops.cos(heading) * muzzleSpeed, vy: Ops.sin(heading) * muzzleSpeed, life: 0 }]
      ))
      player[i] = { ...current, ready: Clock.deadline(time, reload) }
    }
  }
})

/** New shots get their range here, the tick after they appear: through `added`, so it relies on read positions. */
const Arm = Game.System("Netcode/Arm", {
  queries: { fresh: Game.Query({ selection: { shot: Game.Query.write(Shot) }, filters: [Game.Query.added(Shot)] }) }
}, ({ queries }) => {
  for (const { count, shot } of queries.fresh.each()) {
    for (let i = 0; i < count; i++) shot[i] = { ...shot[i]!, life: 50 }
  }
})

const Fly = Game.System("Netcode/Fly", {
  queries: {
    shots: Game.Query({ selection: { position: Game.Query.write(Position), shot: Game.Query.write(Shot) } }),
    players: Game.Query({ selection: { position: Game.Query.read(Position), player: Game.Query.read(Player) } })
  },
  resources: { score: Game.System.writeResource(Score) },
  events: { hit: Game.System.writeEvent(Hit) },
  commands: Command.allow(Command.despawns(Shot))
}, ({ queries, resources, events, commands }) => {
  // The same share of speed lost every tick, frame-rate independent.
  const slow = Ops.exp(-drag * step.dt)
  const playerBatches = queries.players.each()
  for (const { count, entities, position, shot } of queries.shots.each()) {
    for (let i = 0; i < count; i++) {
      const current = shot[i]!
      const at = position[i]!
      const next = { x: at.x + current.vx, y: at.y + current.vy }
      const entity = entities[i]!
      if (current.life <= 1 || next.x < 0 || next.x > arena.width || next.y < 0 || next.y > arena.height) {
        commands.despawn(entity)
        continue
      }
      position[i] = next
      shot[i] = { ...current, vx: current.vx * slow, vy: current.vy * slow, life: current.life - 1 }
      const owner = queries.players.get(current.owner)
      const seat = owner.ok ? queries.players.read(owner.value, "player").seat : -1
      hitCheck: for (const pBatch of playerBatches) {
        for (let j = 0; j < pBatch.count; j++) {
          const other = pBatch.player[j]!.seat
          const where = pBatch.position[j]!
          if (other === seat || Math.abs(where.x - next.x) > 3 || Math.abs(where.y - next.y) > 3) continue
          resources.score.update(([left, right]) => seat === 0 ? [left + 1, right] : [left, right + 1])
          events.hit.emit({ seat, shot: entity })
          commands.despawn(entity)
          break hitCheck
        }
      }
    }
  }
})

const Decide = Game.System("Netcode/Decide", {
  resources: { score: Game.System.readResource(Score) },
  machines: { round: Game.System.updateMachine(Round) },
  nextMachines: { round: Game.System.nextState(Round) }
}, ({ resources, machines, nextMachines }) => {
  const round = machines.round.get()
  if (round._tag === "Playing") {
    const [left, right] = resources.score.get()
    if (left >= 3 || right >= 3) nextMachines.round.transition({ from: "Playing", to: "Over", data: { winner: left >= 3 ? 0 : 1, left: 20 } })
    return
  }
  if (round.left <= 1) nextMachines.round.transition({ from: "Over", to: "Playing" })
  else machines.round.update({ state: "Over", data: (over) => ({ ...over, left: over.left - 1 }) })
})

const ResetScore = Game.System("Netcode/ResetScore", {
  resources: { score: Game.System.writeResource(Score) }
}, ({ resources }) => {
  resources.score.set([0, 0])
})

const rounds = Machine.transitions(Machine.onEnter(Game, Round, "Playing", [ResetScore]))

/** One tick of the game. Every peer runs exactly this, with the input it has for the tick. */
export const simulate = Game.Schedule(
  Capture,
  Ticking,
  Move,
  Fire,
  Game.Schedule.applyDeferred(),
  Arm,
  Fly,
  Decide,
  Game.Schedule.applyStateTransitions(rounds)
)

const Join = Game.System("Netcode/Join", {
  commands: Command.allow(Command.spawns(Position, Player))
}, ({ commands }) => {
  commands.spawn(Game.Command.spawn([Position, { x: 10, y: 50 }], [Player, { seat: 0, ready: null }]))
  commands.spawn(Game.Command.spawn([Position, { x: 190, y: 50 }], [Player, { seat: 1, ready: null }]))
})

/** Spawns both players: run once, the same way, on every peer. */
export const setup = Game.Schedule(Join, Game.Schedule.applyDeferred())

/** What one draw did: the sprites it made and took down, by entity. */
export interface Drawn {
  readonly created: Array<number>
  readonly destroyed: Array<number>
}

/**
 * Where the host draws: a sprite per shot, and what every draw did. It
 * stands in for a renderer (`RenderSync` keeps its nodes the same way), so a
 * test can see what a rollback looks like on screen.
 */
export interface Screen {
  readonly sprites: Map<number, { x: number; y: number }>
  readonly draws: Array<Drawn>
}

export const ScreenService = Descriptor.Service<Screen>()("Netcode/Screen")

const Draw = Game.System("Netcode/Draw", {
  services: { screen: Game.System.service(ScreenService) },
  removed: { shots: System.readRemoved(Shot), positions: System.readRemoved(Position) },
  queries: {
    sync: Game.Query({
      selection: { position: Game.Query.read(Position), shot: Game.Query.read(Shot) },
      filters: [Game.Query.anyOf(Game.Query.added(Shot), Game.Query.changed(Position))]
    })
  }
}, ({ services, removed, queries }) => {
  const { sprites, draws } = services.screen
  const drawn: Drawn = { created: [], destroyed: [] }
  draws.push(drawn)
  // After a restore or overflow, rebuild the mirrored sprites cleanly from restored queries.
  if (removed.shots.lagged() || removed.positions.lagged()) {
    for (const id of sprites.keys()) drawn.destroyed.push(id)
    sprites.clear()
  }
  // Take down first, like a renderer: an entity that lost a shot since the last draw has no sprite.
  for (const entity of [...removed.shots.all(), ...removed.positions.all()]) {
    if (sprites.delete(entity)) drawn.destroyed.push(entity)
  }
  for (const { count, entities, position } of queries.sync.each()) {
    for (let i = 0; i < count; i++) {
      const id = entities[i]!
      if (!sprites.has(id)) drawn.created.push(id)
      sprites.set(id, { ...position[i]! })
    }
  }
})

/**
 * Draws the shots. It runs after the ticks of a frame, outside `simulate`,
 * so it never rewinds: a rollback reaches it as ordinary changes.
 */
export const draw = Game.Schedule(Draw)

/**
 * A runtime of the game, with the screen it draws on, reading input from
 * `source`: a session's `seats.source`, or one the test fills.
 */
export const makeRuntime = (source: Netcode.Source<PlayerInput>) => {
  const screen: Screen = { sprites: new Map(), draws: [] }
  const made = Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(InputSource, source), Game.Runtime.service(ScreenService, screen)),
    resources: { Time: Clock.start(step), Rng: Random.seed(7), Score: [0, 0], Inputs: [idle, idle] },
    machines: Game.Runtime.machines(Game.Runtime.machine(Round, { _tag: "Playing" }))
  })
  // The values above are valid by construction; the Result covers validated resources in general.
  if (!made.ok) throw new Error("the starting resources did not validate")
  return { runtime: made.value, screen }
}

export type GameRuntime = ReturnType<typeof makeRuntime>["runtime"]
