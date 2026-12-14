import { describe, expect, it } from "vitest"
import { Debug, HostClock, Schema } from "@typeonce/ritmo"
import type * as Machine from "@typeonce/ritmo/Machine"
import type { NextMachineWriteView } from "@typeonce/ritmo/System"
import * as Codecs from "./codecs.ts"

const Root = Schema.defineRoot("Runtime")
const Game = Schema.bind(Schema.fragment({ resources: {} }), Root)
// Declared before Round, so a marker applies its move first.
const Lights = Game.StateMachine("MachineMoves/Lights", { Off: {}, On: {} })
const Round = Game.StateMachine("MachineMoves/Round", {
  Lobby: {},
  Countdown: Codecs.struct({ until: Codecs.integer }),
  Playing: Codecs.struct({ round: Codecs.integer }),
  Over: Codecs.struct({ winner: Codecs.integer })
}, {
  transitions: { Lobby: ["Countdown"], Countdown: ["Playing", "Lobby"], Playing: ["Over", "Playing"], Over: ["Lobby"] }
})
const Phase = Game.StateMachine("MachineMoves/Phase", { Setup: {}, Battle: Codecs.struct({ wave: Codecs.integer }) }, {
  within: [Round, "Playing"],
  transitions: { Setup: ["Battle"], Battle: ["Setup"] }
})
const Free = Game.StateMachine("MachineMoves/Free", { A: {}, B: Codecs.struct({ n: Codecs.number }) })

type RoundValue = Machine.StateOf<typeof Round>

const makeRuntime = (round: RoundValue, options: { readonly debug?: boolean } = {}) => Game.Runtime.make({
  services: Game.Runtime.services(),
  machines: Game.Runtime.machines(
    Game.Runtime.machine(Lights, { _tag: "Off" }),
    Game.Runtime.machine(Round, round),
    Game.Runtime.machine(Phase, { _tag: "Setup" }),
    Game.Runtime.machine(Free, { _tag: "A" })
  ),
  ...(options.debug === true ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
}).value

const log: Array<string> = []
const results: Array<unknown> = []
const note = (label: string) => Game.System(`MachineMoves/${label}`, {}, () => { log.push(label) })

const onRound = (label: string, move: (round: NextMachineWriteView<typeof Round>) => unknown) =>
  Game.System(`MachineMoves/${label}`, { nextMachines: { round: Game.System.nextState(Round) } }, ({ nextMachines }) => {
    results.push(move(nextMachines.round))
  })
const onPhase = (label: string, move: (phase: NextMachineWriteView<typeof Phase>) => unknown) =>
  Game.System(`MachineMoves/${label}`, { nextMachines: { phase: Game.System.nextState(Phase) } }, ({ nextMachines }) => {
    results.push(move(nextMachines.phase))
  })

const reader = (label: string) => Game.System(`MachineMoves/${label}`, {
  machines: { round: Game.System.machine(Round), phase: Game.System.machine(Phase), free: Game.System.machine(Free) }
}, ({ machines }) => {
  log.push(`round=${JSON.stringify(machines.round.get())} phase=${JSON.stringify(machines.phase.get())} free=${JSON.stringify(machines.free.get())}`)
})
const Read = reader("Read")
const ReadBefore = reader("ReadBefore")

const transitions = Game.Schedule.transitions(
  Game.Schedule.onExit(Round, "Countdown", [note("exit Countdown")]),
  Game.Schedule.onEnter(Round, "Playing", [note("enter Playing")]),
  Game.Schedule.onExit(Round, "Playing", [note("exit Playing")]),
  Game.Schedule.onEnter(Phase, "Setup", [note("enter Setup")]),
  Game.Schedule.onEnter(Phase, "Battle", [note("enter Battle")])
)
const commit = Game.Schedule.applyStateTransitions(transitions)

const reset = () => {
  log.length = 0
  results.length = 0
}

const ok = { ok: true, value: undefined }

describe("nextMachines.x.transition", () => {
  it("queues a legal move from the committed state, committed with its schedules at the marker", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Countdown", until: 3 })
    const Start = onRound("Start", (round) => {
      const result = round.transition({ from: "Countdown", to: "Playing", data: { round: 1 } })
      log.push(`pending=${JSON.stringify(round.getPending())}`)
      return result
    })
    expect(runtime.tick(Game.Schedule(Start, ReadBefore, commit, Read)).ok).toBe(true)
    expect(results).toEqual([ok])
    expect(log).toEqual([
      "pending={\"_tag\":\"Playing\",\"round\":1}",
      // Queued, not committed: later systems still see Countdown.
      "round={\"_tag\":\"Countdown\",\"until\":3} phase=undefined free={\"_tag\":\"A\"}",
      "exit Countdown",
      "enter Playing",
      "enter Setup",
      "round={\"_tag\":\"Playing\",\"round\":1} phase={\"_tag\":\"Setup\"} free={\"_tag\":\"A\"}"
    ])
  })

  it("returns MachineStateMismatch and queues nothing when the committed state is not from", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Lobby" })
    // The check reads the committed state, not a value queued before it.
    const QueueCountdown = onRound("QueueCountdown", (round) => round.transition({ from: "Lobby", to: "Countdown", data: { until: 3 } }))
    const Start = onRound("StartTooEarly", (round) => {
      const result = round.transition({ from: "Countdown", to: "Playing", data: { round: 1 } })
      log.push(`pending=${JSON.stringify(round.getPending())}`)
      return result
    })
    expect(runtime.tick(Game.Schedule(QueueCountdown, Start, commit, Read)).ok).toBe(true)
    expect(results).toEqual([
      ok,
      { ok: false, error: { _tag: "MachineStateMismatch", machine: "MachineMoves/Round", expected: "Countdown", actual: "Lobby" } }
    ])
    expect(log).toEqual([
      "pending={\"_tag\":\"Countdown\",\"until\":3}",
      "round={\"_tag\":\"Countdown\",\"until\":3} phase=undefined free={\"_tag\":\"A\"}"
    ])

    // Alone, a mismatch queues nothing: the marker commits no change.
    reset()
    const StartAgain = onRound("StartFromLobby", (round) => round.transition({ from: "Over", to: "Lobby" }))
    runtime.tick(Game.Schedule(StartAgain, commit, Read))
    expect(results).toEqual([
      { ok: false, error: { _tag: "MachineStateMismatch", machine: "MachineMoves/Round", expected: "Over", actual: "Countdown" } }
    ])
    expect(log).toEqual(["round={\"_tag\":\"Countdown\",\"until\":3} phase=undefined free={\"_tag\":\"A\"}"])
  })

  it("returns SubStateInactive for a sub-state whose parent is in another state", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Lobby" })
    const Fight = onPhase("FightInLobby", (phase) => phase.transition({ from: "Setup", to: "Battle", data: { wave: 1 } }))
    runtime.tick(Game.Schedule(Fight, commit, Read))
    expect(results).toEqual([
      { ok: false, error: { _tag: "SubStateInactive", machine: "MachineMoves/Phase", parent: "MachineMoves/Round", requires: "Playing" } }
    ])
    expect(log).toEqual(["round={\"_tag\":\"Lobby\"} phase=undefined free={\"_tag\":\"A\"}"])
  })

  it("moves a sub-state declared with within and transitions together", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Playing", round: 1 })
    const Fight = onPhase("Fight", (phase) => phase.transition({ from: "Setup", to: "Battle", data: { wave: 1 } }))
    runtime.tick(Game.Schedule(Fight, commit, Read))
    expect(results).toEqual([ok])
    expect(log).toEqual([
      "enter Battle",
      "round={\"_tag\":\"Playing\",\"round\":1} phase={\"_tag\":\"Battle\",\"wave\":1} free={\"_tag\":\"A\"}"
    ])
  })

  it("re-enters the state on a move from a state to itself", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Playing", round: 1 })
    runtime.tick(Game.Schedule(onPhase("FightFirst", (phase) => phase.transition({ from: "Setup", to: "Battle", data: { wave: 1 } })), commit))
    reset()
    const NextRound = onRound("NextRound", (round) => round.transition({ from: "Playing", to: "Playing", data: { round: 2 } }))
    runtime.tick(Game.Schedule(NextRound, commit, Read))
    expect(results).toEqual([ok])
    // Exit and enter run again, and the sub-state restarts at its entry value.
    expect(log).toEqual([
      "exit Playing",
      "enter Playing",
      "enter Setup",
      "round={\"_tag\":\"Playing\",\"round\":2} phase={\"_tag\":\"Setup\"} free={\"_tag\":\"A\"}"
    ])
  })

  it("accepts any pair of states on a machine without a graph", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Lobby" })
    const Flip = Game.System("MachineMoves/Flip", {
      machines: { free: Game.System.machine(Free) },
      nextMachines: { free: Game.System.nextState(Free) }
    }, ({ machines, nextMachines }) => {
      const free = machines.free.get()
      results.push(free._tag === "A"
        ? nextMachines.free.transition({ from: "A", to: "B", data: { n: 1 } })
        : free.n < 2
        ? nextMachines.free.transition({ from: "B", to: "B", data: { n: free.n + 1 } })
        : nextMachines.free.transition({ from: "B", to: "A" }))
    })
    for (let tick = 0; tick < 3; tick++) runtime.tick(Game.Schedule(Flip, commit, Read))
    expect(results).toEqual([ok, ok, ok])
    expect(log).toEqual([
      "round={\"_tag\":\"Lobby\"} phase=undefined free={\"_tag\":\"B\",\"n\":1}",
      "round={\"_tag\":\"Lobby\"} phase=undefined free={\"_tag\":\"B\",\"n\":2}",
      "round={\"_tag\":\"Lobby\"} phase=undefined free={\"_tag\":\"A\"}"
    ])
  })

  it("replaces an earlier queued value like set", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Countdown", until: 3 })
    const Cancel = onRound("Cancel", (round) => round.transition({ from: "Countdown", to: "Lobby" }))
    const Start = onRound("StartAnyway", (round) => round.transition({ from: "Countdown", to: "Playing", data: { round: 1 } }))
    runtime.tick(Game.Schedule(Cancel, Start, commit, Read))
    expect(results).toEqual([ok, ok])
    expect(log.at(-1)).toBe("round={\"_tag\":\"Playing\",\"round\":1} phase={\"_tag\":\"Setup\"} free={\"_tag\":\"A\"}")
  })

  it("drops a move queued from a transition schedule once the machine has left from", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Countdown", until: 3 }, { debug: true })
    const outcomes: Array<string> = []
    runtime.debug.observe((event) => {
      if (event.type === "transition" && event.machine === "MachineMoves/Round") outcomes.push(`${event.from}->${event.to} ${event.outcome}`)
    })
    const Start = onRound("StartRound", (round) => round.transition({ from: "Countdown", to: "Playing", data: { round: 1 } }))
    // While Countdown exits it is still the committed state, so the check
    // passes; by the following marker the round is Playing, which has no
    // move to Lobby.
    const Abort = onRound("AbortOnExit", (round) => round.transition({ from: "Countdown", to: "Lobby" }))
    const leaving = Game.Schedule.applyStateTransitions(Game.Schedule.transitions(
      Game.Schedule.onExit(Round, "Countdown", [Abort])
    ))
    runtime.tick(Game.Schedule(Start, leaving))
    expect(results).toEqual([ok, ok])
    runtime.tick(Game.Schedule(leaving, Read))
    expect(log).toEqual(["round={\"_tag\":\"Playing\",\"round\":1} phase={\"_tag\":\"Setup\"} free={\"_tag\":\"A\"}"])
    expect(outcomes).toEqual(["Countdown->Playing applied", "Playing->Lobby stale"])
  })

  it("drops a move queued from another machine's schedule before this machine's own move commits", () => {
    reset()
    const runtime = makeRuntime({ _tag: "Countdown", until: 3 })
    const Both = Game.System("MachineMoves/Both", {
      nextMachines: { lights: Game.System.nextState(Lights), round: Game.System.nextState(Round) }
    }, ({ nextMachines }) => {
      nextMachines.lights.set({ _tag: "On" })
      results.push(nextMachines.round.transition({ from: "Countdown", to: "Playing", data: { round: 1 } }))
    })
    // Lights enters On before the round's move commits at the same marker.
    const Abort = onRound("AbortOnLights", (round) => round.transition({ from: "Countdown", to: "Lobby" }))
    const lit = Game.Schedule.applyStateTransitions(Game.Schedule.transitions(
      Game.Schedule.onEnter(Lights, "On", [Abort])
    ))
    runtime.tick(Game.Schedule(Both, lit))
    expect(results).toEqual([ok, ok])
    runtime.tick(Game.Schedule(lit, Read))
    expect(log).toEqual(["round={\"_tag\":\"Playing\",\"round\":1} phase={\"_tag\":\"Setup\"} free={\"_tag\":\"A\"}"])
  })
})

describe("unchanged transition batches", () => {
  const Queue = Game.System("MachineMoves/QueueIdentical", {
    nextMachines: { lights: Game.System.nextState(Lights), free: Game.System.nextState(Free) }
  }, ({ nextMachines }) => {
    nextMachines.free.setIfChanged({ _tag: "A" })
    nextMachines.lights.setIfChanged({ _tag: "Off" })
  })

  it("keeps requests pending until the marker and observes identity transitions in a mixed batch", () => {
    const runtime = makeRuntime({ _tag: "Lobby" })
    const observations: unknown[] = []
    const Read = Game.System("MachineMoves/PendingIdentical", {
      nextMachines: { lights: Game.System.nextState(Lights), free: Game.System.nextState(Free) },
      transitionEvents: { lights: Game.System.readTransitionEvent(Lights), free: Game.System.readTransitionEvent(Free) }
    }, ({ nextMachines, transitionEvents }) => {
      observations.push([nextMachines.lights.getPending()?._tag, nextMachines.free.getPending()?._tag,
        transitionEvents.lights.all().length, transitionEvents.free.all().length])
    })
    const Force = Game.System("MachineMoves/ForceSame", {
      nextMachines: { free: Game.System.nextState(Free) }
    }, ({ nextMachines }) => {
      nextMachines.free.set({ _tag: "A" })
    })
    const flush = Game.Schedule.applyStateTransitions()
    expect(runtime.tick(Game.Schedule(Queue, Read)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(flush, Read)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Queue, Force, flush, Read)).ok).toBe(true)
    expect(observations).toEqual([
      ["Off", "A", 0, 0], [undefined, undefined, 0, 0], [undefined, undefined, 0, 1]
    ])
  })

  it("reports unchanged requests in definition order even when tracing starts after queuing", () => {
    const runtime = makeRuntime({ _tag: "Lobby" }, { debug: true })
    expect(runtime.tick(Game.Schedule(Queue)).ok).toBe(true)
    const observed: string[] = []
    const stop = runtime.debug.observe((event) => {
      if (event.type === "transition") observed.push(event.machine + "/" + event.outcome)
    })
    expect(runtime.tick(Game.Schedule(Game.Schedule.applyStateTransitions())).ok).toBe(true)
    stop()
    expect(observed).toEqual(["MachineMoves/Lights/unchanged", "MachineMoves/Free/unchanged"])
  })
})
