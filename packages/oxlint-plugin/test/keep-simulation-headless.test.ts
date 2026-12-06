import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

const rule = plugin.rules["keep-simulation-headless"]!

tester.run("keep-simulation-headless", rule, {
  valid: [
    "type Window = typeof window",
    // Input arrives through ritmo-browser and resources.
    "import { Keyboard } from \"@typeonce/ritmo-browser\"; const pressed = resources.input.get().jump.pressed",
    "import { Vec2 } from \"@typeonce/ritmo-math\"",
    // Fields and locals named like page globals (inkline-town sim/term.ts).
    "const term = { window: 12 }; const left = term.window - 1",
    "function open(location: { x: number }) { return location.x }",
    "class Shop { fetch = 0 }",
    "import { history } from \"./ledger.ts\"; history.push(entry)",
    "const self = worker(); const wide = self.innerWidth > 800",
    "function play(Audio: Player) { new Audio(\"hit\").play() }",
    // Types never run.
    "let context: AudioContext; let store: typeof localStorage",
    "const { innerWidth } = settings"
  ],
  invalid: [
    { code: "const muted = localStorage.getItem(\"muted\") === \"1\"", errors: [{ messageId: "io", data: { name: "localStorage" } }] },
    { code: "const data = await fetch(url)", errors: [{ messageId: "io", data: { name: "fetch" } }] },
    { code: "const socket = new WebSocket(url)", errors: [{ messageId: "network", data: { name: "WebSocket" } }] },
    { code: "const wide = window.innerWidth > 800", errors: [{ messageId: "page", data: { name: "window" } }] },
    // Reached through a global object, an alias, or destructuring.
    { code: "const muted = globalThis.localStorage.getItem(\"muted\")", errors: [{ messageId: "io", data: { name: "localStorage" } }] },
    { code: "const wide = self.innerWidth > 800", errors: [{ messageId: "page", data: { name: "innerWidth" } }] },
    { code: "const { localStorage: store } = globalThis", errors: [{ messageId: "io", data: { name: "localStorage" } }] },
    { code: "const g = globalThis; const data = await g.fetch(url)", errors: [{ messageId: "io", data: { name: "fetch" } }] },
    { code: "new Audio(\"hit.mp3\").play()", errors: [{ messageId: "audio", data: { name: "Audio" } }] },
    { code: "document.title = score.toString()", errors: [{ messageId: "page", data: { name: "document" } }] },
    { code: "import { Container } from \"pixi.js\"", errors: [{ messageId: "renderer", data: { source: "pixi.js" } }] },
    { code: "export { Sprite } from \"@pixi/sprite\"", errors: [{ messageId: "renderer", data: { source: "@pixi/sprite" } }] },
    { code: "const ui = await import(\"react-dom/client\")", errors: [{ messageId: "renderer", data: { source: "react-dom/client" } }] },
    {
      // inkline-town moved these out of its schema so the renderer can be swapped.
      code: "import type { Container } from \"pixi.js\"",
      errors: [{ messageId: "rendererType", data: { source: "pixi.js" } }]
    },
    { code: "import { type Container } from \"pixi.js\"", errors: [{ messageId: "rendererType", data: { source: "pixi.js" } }] },
    { code: "export type { Sprite } from \"pixi.js\"", errors: [{ messageId: "rendererType", data: { source: "pixi.js" } }] },
    {
      // A game's own renderer package, from the options.
      code: "import { draw } from \"@town/canvas/draw\"",
      options: [{ packages: ["@town/canvas"] }],
      errors: [{ messageId: "renderer", data: { source: "@town/canvas/draw" } }]
    }
  ]
})
