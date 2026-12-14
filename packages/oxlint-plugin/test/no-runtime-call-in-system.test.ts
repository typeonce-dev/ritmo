import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-runtime-call-in-system", plugin.rules["no-runtime-call-in-system"]!, {
  valid: [
    // Normal host loop driving runtime between ticks.
    `const ran = runtime.tick(update); if (!ran.ok) throw new Error("bad")`,
    // Host helper function taking a runtime parameter (must never be a false positive).
    `export const saveProgress = (runtime: GameRuntime) => { const snap = Snapshot.save(runtime); if (snap.ok) localStorage.setItem("save", JSON.stringify(snap.value)) }`,
    // System using events/resources/commands instead of calling runtime directly.
    `Game.System("Game/Emit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => { events.ping.emit(1) })`,
  ],
  invalid: [
    {
      code: `Game.System("Game/Bad", {}, () => { Events.send(runtime, Ping, 1) })`,
      errors: [{ messageId: "duringTick", data: { method: "Events.send" } }]
    },
    {
      code: `Game.System("Game/BadInspect", {}, () => { Inspector.run(runtime, ReadScore) })`,
      errors: [{ messageId: "duringTick", data: { method: "Inspector.run" } }]
    },
    {
      code: `Game.Inspector("Game/BadInspect", {}, () => Snapshot.save(runtime))`,
      errors: [{ messageId: "duringTick", data: { method: "Snapshot.save" } }]
    },
    {
      code: `let cb; Game.System("Game/Bad", {}, () => { cb?.() }); cb = () => { Snapshot.save(runtime) }`,
      errors: [{ messageId: "duringTick", data: { method: "Snapshot.save" } }]
    },
    {
      code: `function triggerSave() { return Snapshot.checksum(gameRuntime) } Game.System("Game/AutoSave", {}, () => { triggerSave() })`,
      errors: [{ messageId: "duringTick", data: { method: "Snapshot.checksum" } }]
    }
  ]
})
