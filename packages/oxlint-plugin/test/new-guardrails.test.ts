import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-module-state-in-simulation", plugin.rules["no-module-state-in-simulation"]!, {
  valid: [
    `Game.System("Game/Move", { local: () => ({ count: 0 }) }, ({ local }) => { local.count += 1 })`,
    `Game.System("Game/Move", {}, () => { let count = 0; count += 1 })`,
    `const SPEED = 5; Game.System("Game/Move", { services: { log: Game.System.service(Log) } }, ({ services }) => { services.log.set(SPEED) })`
  ],
  invalid: [
    {
      code: `let cached = 0; Game.System("Game/Count", {}, () => { cached += 1 })`,
      errors: [{ messageId: "mutated", data: { name: "cached" } }]
    },
    {
      code: `let kept; Game.System("Game/Step", { services: { physics: Game.System.service(Physics) } }, ({ services }) => { kept ??= services.physics.current })`,
      errors: [{ messageId: "mutated", data: { name: "kept" } }]
    },
    {
      code: `const items = []; Game.System("Game/Push", {}, () => { items.push(1) })`,
      errors: [{ messageId: "mutated", data: { name: "items" } }]
    }
  ]
})

tester.run("no-runtime-call-in-system", plugin.rules["no-runtime-call-in-system"]!, {
  valid: [
    `const ran = runtime.tick(update); if (!ran.ok) throw new Error("bad")`,
    `Game.System("Game/Emit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => { events.ping.emit(1) })`
  ],
  invalid: [
    {
      code: `Game.System("Game/Bad", {}, () => { runtime.send(Ping, 1) })`,
      errors: [{ messageId: "duringTick", data: { method: "send" } }]
    },
    {
      code: `let cb; Game.System("Game/Bad", {}, () => { cb?.() }); cb = () => { runtime.snapshot() }`,
      errors: [{ messageId: "duringTick", data: { method: "snapshot" } }]
    }
  ]
})

tester.run("no-object-values-on-input-snapshot", plugin.rules["no-object-values-on-input-snapshot"]!, {
  valid: [
    `const snap = kb.snapshot(); Object.values(snap.actions)`,
    `const snap = runtime.snapshot(); if (snap.ok) Object.values(snap.value.resources)`
  ],
  invalid: [
    {
      code: `const snapshot = kb.snapshot(); Object.values(snapshot)`,
      errors: [{ messageId: "walked", data: { call: "Object.values", arg: "snapshot" } }]
    },
    {
      code: `Object.keys(pointer.snapshot())`,
      errors: [{ messageId: "walked", data: { call: "Object.keys", arg: "pointer.snapshot()" } }]
    }
  ]
})

tester.run("no-rows-in-system", plugin.rules["no-rows-in-system"]!, {
  valid: [
    `Game.Inspector("Game/List", { queries: { actors: Actors } }, ({ queries }) => queries.actors.rows())`,
    `Game.System("Game/Move", { queries: { actors: Actors } }, ({ queries }) => { for (const e of queries.actors.each()) void queries.actors.data.pos.get(e) })`
  ],
  invalid: [
    {
      code: `Game.System("Game/Move", { queries: { actors: Actors } }, ({ queries }) => { for (const row of queries.actors.rows()) void row })`,
      errors: [{ messageId: "rowsInSystem" }]
    }
  ]
})

tester.run("check-stream-lagged", plugin.rules["check-stream-lagged"]!, {
  valid: [
    `Game.System("Game/Clean", { removed: { pos: Game.System.readRemoved(Pos) } }, ({ removed }) => { if (removed.pos.lagged()) rebuild(); for (const id of removed.pos.all()) void id })`,
    `Game.System("Game/Clean", { despawned: { gone: Game.System.readDespawned() } }, ({ despawned }) => { if (despawned.gone.lagged()) rebuild(); for (const id of despawned.gone.all()) void id })`
  ],
  invalid: [
    {
      code: `Game.System("Game/Clean", { removed: { pos: Game.System.readRemoved(Pos) } }, ({ removed }) => { for (const id of removed.pos.all()) void id })`,
      errors: [{ messageId: "unchecked", data: { stream: "removed.pos" } }]
    },
    {
      code: `Game.System("Game/Clean", { despawned: { gone: Game.System.readDespawned() } }, ({ despawned }) => { for (const id of despawned.gone.all()) void id })`,
      errors: [{ messageId: "unchecked", data: { stream: "despawned.gone" } }]
    }
  ]
})

tester.run("no-intl-in-function", plugin.rules["no-intl-in-function"]!, {
  valid: [
    `const fmt = new Intl.NumberFormat("en"); export const coins = (n: number) => fmt.format(n)`
  ],
  invalid: [
    {
      code: `export const coins = (n: number) => new Intl.NumberFormat("en").format(n)`,
      errors: [{ messageId: "insideFunction", data: { name: "Intl.NumberFormat" } }]
    }
  ]
})

tester.run("no-dom-replace-in-render", plugin.rules["no-dom-replace-in-render"]!, {
  valid: [
    `export const makeIcon = (el: HTMLElement) => { el.innerHTML = "<svg></svg>" }`,
    `export const renderHud = (label: HTMLElement, score: number) => { label.textContent = String(score) }`
  ],
  invalid: [
    {
      code: `export const renderHud = (panel: HTMLElement, score: number) => { panel.innerHTML = "<button>Pause</button>" + score }`,
      errors: [{ messageId: "rewrite" }]
    },
    {
      code: `export const updateMenu = (panel: HTMLElement) => { panel.replaceChildren() }`,
      errors: [{ messageId: "rewrite" }]
    }
  ]
})

tester.run("no-duplicate-name", plugin.rules["no-duplicate-name"]!, {
  valid: [
    `const A = Game.StateMachine("Game/Flow", { A: {} }); const B = Game.StateMachine("Game/Phase", { A: {} })`,
    `const S1 = Game.EntityScope("Game/Level"); const S2 = Game.EntityScope("Game/Wave")`
  ],
  invalid: [
    {
      code: `const A = Game.StateMachine("Game/Flow", { A: {} }); const B = Game.StateMachine("Game/Flow", { B: {} })`,
      errors: [{ messageId: "duplicate", data: { category: "state machine", name: "Game/Flow" } }]
    },
    {
      code: `const S1 = Game.EntityScope("Game/Level"); const S2 = Game.EntityScope("Game/Level")`,
      errors: [{ messageId: "duplicate", data: { category: "entity scope", name: "Game/Level" } }]
    }
  ]
})

tester.run("no-mutate-after-write", plugin.rules["no-mutate-after-write"]!, {
  valid: [
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const e of queries.moved.each()) { const next = { x: 1, y: 2 }; next.x = 3; queries.moved.data.pos.set(e, next) } })`
  ],
  invalid: [
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const e of queries.moved.each()) { const next = { x: 1, y: 2 }; queries.moved.data.pos.set(e, next); next.x = 99 } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/Emit", { events: { hit: Game.System.writeEvent(Hit) } }, ({ events }) => { const payload = { ids: [1] }; events.hit.emit(payload); payload.ids.push(2) })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "payload" } }]
    }
  ]
})
