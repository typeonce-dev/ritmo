import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-runtime-call-in-system", plugin.rules["no-runtime-call-in-system"]!, {
  valid: [
    // Normal host loop driving runtime between ticks.
    `const ran = runtime.tick(update); if (!ran.ok) throw new Error("bad")`,
    // Host helper function taking a runtime parameter (must never be a false positive).
    `export const saveProgress = (runtime: GameRuntime) => { const snap = runtime.snapshot(); if (snap.ok) localStorage.setItem("save", JSON.stringify(snap.value)) }`,
    `export function stepAndInspect(gameRuntime: GameRuntime, schedule: typeof update) { const res = gameRuntime.tick(schedule); if (!res.ok) return undefined; return gameRuntime.inspect(HudView) }`,
    // System using events/resources/commands instead of calling runtime directly.
    `Game.System("Game/Emit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => { events.ping.emit(1) })`,
    // Host helper defined in the same module as a system, but NOT called by the system.
    `const flushHost = (runtime: GameRuntime) => { runtime.send(Click, { x: 1 }); return runtime.tick(update) }; Game.System("Game/Step", {}, () => { const x = 1; void x }); void flushHost`
  ],
  invalid: [
    {
      code: `Game.System("Game/Bad", {}, () => { runtime.send(Ping, 1) })`,
      errors: [{ messageId: "duringTick", data: { method: "send" } }]
    },
    {
      code: `Game.System("Game/NestedTick", {}, () => { runtime.tick(other) })`,
      errors: [{ messageId: "duringTick", data: { method: "tick" } }]
    },
    {
      code: `Game.Inspector("Game/BadInspect", {}, () => runtime.snapshot())`,
      errors: [{ messageId: "duringTick", data: { method: "snapshot" } }]
    },
    {
      code: `let cb; Game.System("Game/Bad", {}, () => { cb?.() }); cb = () => { runtime.snapshot() }`,
      errors: [{ messageId: "duringTick", data: { method: "snapshot" } }]
    },
    {
      code: `function triggerSave() { return gameRuntime.checksum() } Game.System("Game/AutoSave", {}, () => { triggerSave() })`,
      errors: [{ messageId: "duringTick", data: { method: "checksum" } }]
    }
  ]
})
