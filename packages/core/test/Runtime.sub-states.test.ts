import { describe, expect, it } from "vitest"
import { Command, Condition, Debug, Descriptor, EntityScope, HostClock, Inspector, Machine, Result, Schema, Snapshot } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Name = Descriptor.ConstructedComponent(Codecs.string)("SubStates/Name")
const Root = Schema.defineRoot("SubStates")
const Game = Schema.bind(Schema.fragment({ components: { Name } }), Root)
const Session = Machine.make(Game, "SubStates/Session", { Menu: {}, Playing: {} })
const Phase = Machine.make(Game, "SubStates/Phase", { Setup: {}, Battle: {} }, { within: [Session, "Playing"] })
const Turn = Machine.make(Game, "SubStates/Turn", { Mine: {}, Theirs: {} }, { within: [Phase, "Battle"] })
const Battlefield = EntityScope.make(Game, "SubStates/Battlefield", { despawnOnExit: [Phase, "Battle"] })

const makeRuntime = (session: "Menu" | "Playing") => Game.Runtime.make({
  services: Game.Runtime.services(),
  machines: Game.Runtime.machines(
    Game.Runtime.machine(Session, { _tag: session }),
    Game.Runtime.machine(Phase, { _tag: "Setup" }),
    Game.Runtime.machine(Turn, { _tag: "Mine" })
  )
}).value

const log: Array<string> = []
const note = (label: string) => Game.System(`SubStates/${label}`, {}, () => { log.push(label) })

const Read = Game.System("SubStates/Read", {
  machines: { phase: Game.System.machine(Phase), turn: Game.System.machine(Turn) },
  transitionEvents: { phase: Machine.readTransitionEvent(Phase) }
}, ({ machines, transitionEvents }) => {
  log.push(`phase=${String(machines.phase.get()?._tag)} turn=${String(machines.turn.get()?._tag)} events=${JSON.stringify(transitionEvents.phase.all())}`)
})

const InBattle = Game.Schedule.when([Condition.inState(Phase, "Battle")], note("inBattle"))

const sets: Array<unknown> = []
const setPhase = (value: "Setup" | "Battle") => Game.System(`SubStates/Set${value}`, {
  nextMachines: { phase: Game.System.nextState(Phase) }
}, ({ nextMachines }) => {
  sets.push(nextMachines.phase.set({ _tag: value }))
})
const setSession = (value: "Menu" | "Playing") => Game.System(`SubStates/Session${value}`, {
  nextMachines: { session: Game.System.nextState(Session) }
}, ({ nextMachines }) => {
  nextMachines.session.set({ _tag: value })
})

const SpawnBattlefield = Game.System("SubStates/SpawnBattlefield", { commands: Command.allow(Command.spawns(Name)) }, ({ commands }) => {
  commands.spawnIn(Battlefield, Game.Command.spawn([Name, "tile"]))
})
const Names = Game.Inspector("SubStates/Names", {
  queries: { named: Game.Query({ selection: { name: Game.Query.read(Name) } }) }
}, ({ queries }) => queries.named.count())

const transitions = Machine.transitions(
  Machine.onEnter(Game, Session, "Playing", [note("enter Session=Playing")]),
  Machine.onExit(Game, Session, "Playing", [note("exit Session=Playing")]),
  Machine.onEnter(Game, Phase, "Setup", [note("enter Phase=Setup")]),
  Machine.onEnter(Game, Phase, "Battle", [note("enter Phase=Battle"), SpawnBattlefield, Game.Schedule.applyDeferred()]),
  Machine.onExit(Game, Phase, "Battle", [note("exit Phase=Battle")]),
  Machine.onEnter(Game, Turn, "Mine", [note("enter Turn=Mine")]),
  Machine.onExit(Game, Turn, "Mine", [note("exit Turn=Mine")])
)

describe("sub-states", () => {
  it("exist only while the parent is in their state, enter after the parent and exit before it", () => {
    log.length = 0
    sets.length = 0
    const runtime = makeRuntime("Menu")

    // Inactive at start: no value, inState false, set fails, and a system
    // reading it still runs (the machine is provided).
    expect(runtime.tick(Game.Schedule(Read, InBattle, setPhase("Battle"), Game.Schedule.applyStateTransitions(transitions))).ok).toBe(true)
    expect(log).toEqual(["phase=undefined turn=undefined events=[]"])
    expect(sets).toEqual([{ ok: false, error: { _tag: "SubStateInactive", machine: "SubStates/Phase", parent: "SubStates/Session", requires: "Playing" } }])

    // Menu -> Playing: the parent enters first, then Phase enters its entry value.
    log.length = 0
    runtime.tick(Game.Schedule(setSession("Playing"), Game.Schedule.applyStateTransitions(transitions), Read))
    expect(log).toEqual([
      "enter Session=Playing",
      "enter Phase=Setup",
      "phase=Setup turn=undefined events=[{\"to\":\"Setup\"}]"
    ])

    // Setup -> Battle works now, spawns into the battlefield scope, and enters Turn.
    log.length = 0
    runtime.tick(Game.Schedule(setPhase("Battle"), Game.Schedule.applyStateTransitions(transitions), InBattle, Read))
    expect(sets.at(-1)).toEqual({ ok: true, value: undefined })
    expect(log).toEqual([
      "enter Phase=Battle",
      "enter Turn=Mine",
      "inBattle",
      "phase=Battle turn=Mine events=[{\"from\":\"Setup\",\"to\":\"Battle\"}]"
    ])
    expect(Inspector.run(runtime, Names)).toBe(1)

    // Playing -> Menu: Turn exits, then Phase (its scope despawned), then the
    // parent. A Phase change queued in the same marker is discarded.
    log.length = 0
    runtime.tick(Game.Schedule(setSession("Menu"), setPhase("Setup"), Game.Schedule.applyStateTransitions(transitions), Read, InBattle))
    expect(log).toEqual([
      "exit Turn=Mine",
      "exit Phase=Battle",
      "exit Session=Playing",
      "phase=undefined turn=undefined events=[{\"from\":\"Battle\"}]"
    ])
    expect(Inspector.run(runtime, Names)).toBe(0)

    // Re-entering Playing restarts Phase at Setup.
    log.length = 0
    runtime.tick(Game.Schedule(setSession("Playing"), Game.Schedule.applyStateTransitions(transitions), Read))
    expect(log).toEqual([
      "enter Session=Playing",
      "enter Phase=Setup",
      "phase=Setup turn=undefined events=[{\"to\":\"Setup\"}]"
    ])
  })

  it("restarts when the parent sets the same state again, and stays with setIfChanged", () => {
    const runtime = makeRuntime("Playing")
    runtime.tick(Game.Schedule(setPhase("Battle"), Game.Schedule.applyStateTransitions(transitions), Read))
    const again = Game.System("SubStates/PlayingAgain", { nextMachines: { session: Game.System.nextState(Session) } }, ({ nextMachines }) => {
      nextMachines.session.setIfChanged({ _tag: "Playing" })
    })
    log.length = 0
    runtime.tick(Game.Schedule(again, Game.Schedule.applyStateTransitions(transitions), Read))
    expect(log).toEqual(["phase=Battle turn=Mine events=[]"])

    log.length = 0
    runtime.tick(Game.Schedule(setSession("Playing"), Game.Schedule.applyStateTransitions(transitions), Read))
    expect(log).toEqual([
      "exit Turn=Mine",
      "exit Phase=Battle",
      "exit Session=Playing",
      "enter Session=Playing",
      "enter Phase=Setup",
      "phase=Setup turn=undefined events=[{\"from\":\"Battle\"},{\"to\":\"Setup\"}]"
    ])
  })

  it("keeps the parent transition queued when a sub-state's exit fails", () => {
    let fail = true
    const FailingExit = Game.System("SubStates/FailingExit", {}, () => fail ? Result.failure("not yet" as const) : Result.success(undefined))
    const failing = Machine.transitions(Machine.onExit(Game, Phase, "Setup", [FailingExit]))
    const runtime = makeRuntime("Playing")
    log.length = 0
    expect(runtime.tryTick(Game.Schedule(setSession("Menu"), Game.Schedule.applyStateTransitions(failing), Read)).ok).toBe(false)
    fail = false
    runtime.tick(Game.Schedule(Game.Schedule.applyStateTransitions(failing), Read))
    expect(log).toEqual(["phase=undefined turn=undefined events=[{\"from\":\"Setup\"}]"])
  })

  it("enters a sub-state even when an onEnter of its parent fails", () => {
    let fail = true
    const FailingEnter = Game.System("SubStates/FailingEnter", {}, () => fail ? Result.failure("not yet" as const) : Result.success(undefined))
    const failing = Machine.transitions(Machine.onEnter(Game, Session, "Playing", [FailingEnter]))
    const runtime = makeRuntime("Menu")
    sets.length = 0
    log.length = 0
    expect(runtime.tryTick(Game.Schedule(setSession("Playing"), Game.Schedule.applyStateTransitions(failing))).ok).toBe(false)
    fail = false
    // The parent is committed, so its sub-state exists with its entry value.
    runtime.tick(Game.Schedule(Read, setPhase("Battle"), Game.Schedule.applyStateTransitions(transitions)))
    runtime.tick(Game.Schedule(Read, InBattle))
    expect(sets).toEqual([{ ok: true, value: undefined }])
    expect(log).toEqual([
      "phase=Setup turn=undefined events=[{\"to\":\"Setup\"}]",
      "enter Phase=Battle",
      "enter Turn=Mine",
      "phase=Battle turn=Mine events=[{\"from\":\"Setup\",\"to\":\"Battle\"}]",
      "inBattle"
    ])
  })

  it("lets a parent's onEnter spawn into a scope its sub-state despawns on enter", () => {
    const Lobby = EntityScope.make(Game, "SubStates/Lobby", { despawnOnEnter: [Phase, "Setup"] })
    const SpawnLobby = Game.System("SubStates/SpawnLobby", { commands: Command.allow(Command.spawns(Name)) }, ({ commands }) => {
      commands.spawnIn(Lobby, Game.Command.spawn([Name, "seat"]))
    })
    const bundle = Machine.transitions(Machine.onEnter(Game, Session, "Playing", [SpawnLobby, Game.Schedule.applyDeferred()]))
    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      machines: Game.Runtime.machines(Game.Runtime.machine(Session, { _tag: "Menu" }), Game.Runtime.machine(Phase, { _tag: "Setup" }), Game.Runtime.machine(Turn, { _tag: "Mine" }))
    }).value
    runtime.tick(Game.Schedule(setSession("Playing"), Game.Schedule.applyStateTransitions(bundle)))
    // The sub-state enters together with its parent, before the parent's onEnter, so the spawn survives.
    expect(Inspector.run(runtime, Names)).toBe(1)
  })

  it("saves no value for an inactive sub-state and restores into either side", () => {
    const playing = makeRuntime("Playing")
    playing.tick(Game.Schedule(setPhase("Battle"), Game.Schedule.applyStateTransitions(transitions)))
    const battle = worldOf(Snapshot.save(playing))
    expect(battle.machines).toEqual({ "SubStates/Session": { _tag: "Playing" }, "SubStates/Phase": { _tag: "Battle" }, "SubStates/Turn": { _tag: "Mine" } })

    const menu = makeRuntime("Menu")
    const atMenu = worldOf(Snapshot.save(menu))
    expect(atMenu.machines).toEqual({ "SubStates/Session": { _tag: "Menu" } })

    // Restoring the menu save into a playing runtime clears the sub-states.
    expect(Snapshot.restore(playing, atMenu)).toEqual({ ok: true, value: undefined })
    log.length = 0
    playing.tick(Game.Schedule(Read))
    expect(log).toEqual(["phase=undefined turn=undefined events=[]"])

    // And the battle save brings them back.
    expect(Snapshot.restore(menu, battle)).toEqual({ ok: true, value: undefined })
    log.length = 0
    menu.tick(Game.Schedule(Read))
    expect(log).toEqual(["phase=Battle turn=Mine events=[]"])

    // A sub-state value whose parent is elsewhere is rejected.
    expect(Snapshot.restore(menu, { ...atMenu, machines: { "SubStates/Session": { _tag: "Menu" }, "SubStates/Phase": { _tag: "Battle" } } })).toEqual({
      ok: false,
      error: { _tag: "InactiveSubState", name: "SubStates/Phase", parent: "SubStates/Session", requires: "Playing" }
    })

    // A save without the sub-state while its parent is there enters the entry value.
    expect(Snapshot.restore(menu, { ...atMenu, machines: { "SubStates/Session": { _tag: "Playing" } } })).toEqual({ ok: true, value: undefined })
    log.length = 0
    menu.tick(Game.Schedule(Read))
    expect(log).toEqual(["phase=Setup turn=undefined events=[]"])
  })

  it("is described with its parent, and a scope on it counts its parent's next states", () => {
    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      machines: Game.Runtime.machines(Game.Runtime.machine(Session, { _tag: "Menu" }), Game.Runtime.machine(Phase, { _tag: "Setup" })),
      debug: Debug.enable({ hostClock: HostClock.test() })
    }).value
    runtime.debug.nameSchedules({ update: Game.Schedule(setSession("Playing"), Game.Schedule.applyStateTransitions(transitions)) })
    const description = runtime.debug.describe()
    expect(description.machines.map(({ name, current, provided, within }) => ({ name, current, provided, within }))).toEqual([
      { name: "SubStates/Session", current: { _tag: "Menu" }, provided: true, within: undefined },
      { name: "SubStates/Phase", current: undefined, provided: true, within: "SubStates/Session=Playing" },
      { name: "SubStates/Turn", current: undefined, provided: false, within: "SubStates/Phase=Battle" }
    ])
    expect(description.lints.filter((lint) => lint.code === "scope-trigger-never-applied")).toEqual([])
  })
})
