import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

const rule = plugin.rules["handle-runtime-result"]!

tester.run("handle-runtime-result", rule, {
  valid: [
    "const ran = runtime.tick(update); if (!ran.ok) report(ran.error)",
    "if (!runtime.tick(setup).ok) throw new Error(\"setup failed\")",
    "void runtime.tick(render)",
    "replay.rewind(5)",
    "const step = () => runtime.tick(update)",
    // Game wrappers and other libraries with methods of the same name (inkline-town headless.ts, spirit-call tests).
    "runtime.tick()",
    // Kept as a Result, or read through it
    "const saved = runtime.snapshot(); if (saved.ok) persist(saved.value)",
    "state.save = runtime.snapshot()",
    "const saved = cached ?? runtime.snapshot()",
    "void runtime.snapshot()",
    // Other libraries' methods of the same name
    "log(`${runtime.checksum(file)}`)",
    // A helper that takes the Result checks it (spirit-call tests and main.ts)
    "expectOk(run.runtime.tick(Game.Schedule(FaceNorth)))",
    // A callback whose result its caller keeps.
    "const results = updates.map((u) => runtime.tick(u))",
    // The last expression of a sequence is its value.
    "const ran = (draw(), runtime.tick(update))",
    // `.ok` read through a test, `void` in a callback.
    "if (runtime.restore(save).ok) resume()",
    "updates.forEach((u) => { const ran = runtime.tick(u); if (!ran.ok) report(ran.error) })",
    // Destructured from something not named like a runtime, or not a Result method.
    "const { tick } = clock\ntick(update)",
    "const { debug } = runtime\ndebug.nameSchedules({})",
    "const { restore: load } = t.runtime\nexpectOk(load(save))",
    // Receivers that cannot be told from a runtime by syntax.
    "game.tick(update)",
    "let made = Game.Runtime.make(options)\nmade = other\nmade.value.tick(update)",
    "const world = Game.Runtime.make(options)\nworld.tick(update)",
    // Netcode session & syncTest Result methods handled properly.
    "const stepped = session.advance(input); if (!stepped.ok) handleError(stepped.error)",
    "const saved = session.snapshot(); if (saved.ok) persist(saved.value)",
    "expectOk(session.advance(input))",
    "session.leave()",
    "const st = Netcode.syncTest(makeRuntime, opts)\nif (st.ok) { const r = st.value.advance(input); if (!r.ok) fail(r.error) }"
  ],
  invalid: [
    {
      // spirit-call src/main.ts
      code: "runtime.tick(setup)\nruntime.tick(fixedUpdate)",
      errors: [
        { messageId: "tick", data: { call: "runtime.tick" } },
        { messageId: "tick", data: { call: "runtime.tick" } }
      ]
    },
    { code: "t.runtime.restore(save)", errors: [{ messageId: "restore", data: { call: "t.runtime.restore" } }] },
    { code: "runtime.rewind(history.get(wrong))", errors: [{ messageId: "rewind", data: { call: "runtime.rewind" } }] },
    { code: "this.runtime.tryTick(schedule)", errors: [{ messageId: "tick", data: { call: "this.runtime.tryTick" } }] },
    {
      // inkline-town: a save written through a parameter typed unknown saved the Result itself
      code: "persist(runtime.snapshot())",
      errors: [{ messageId: "unchecked", data: { call: "runtime.snapshot" } }]
    },
    { code: "log(`hash ${runtime.checksum()}`)", errors: [{ messageId: "unchecked", data: { call: "runtime.checksum" } }] },
    { code: "upload(runtime.snapshot() as unknown)", errors: [{ messageId: "unchecked", data: { call: "runtime.snapshot" } }] },
    { code: "JSON.stringify(runtime.restore(save))", errors: [{ messageId: "unchecked", data: { call: "runtime.restore" } }] },
    { code: "results.push({ ran: runtime.tick(update) })", errors: [{ messageId: "unchecked", data: { call: "runtime.tick" } }] },
    { code: "\"hash \" + runtime.checksum()", errors: [{ messageId: "unchecked", data: { call: "runtime.checksum" } }] },
    { code: "runtime.snapshot()", errors: [{ messageId: "dropped", data: { call: "runtime.snapshot" } }] },
    // A callback whose caller drops what it returns.
    {
      code: "updates.forEach((u) => runtime.tick(u))",
      errors: [{ messageId: "tick", data: { call: "runtime.tick" } }]
    },
    {
      code: "window.addEventListener(\"load\", () => runtime.restore(save))",
      errors: [{ messageId: "restore", data: { call: "runtime.restore" } }]
    },
    // A sequence drops every value but its last.
    {
      code: "runtime.tick(update), draw()",
      errors: [{ messageId: "tick", data: { call: "runtime.tick" } }]
    },
    // A Result is an object: tested as a boolean, it is always true.
    {
      code: "if (!runtime.tick(update)) stop()",
      errors: [{ messageId: "truthy", data: { call: "runtime.tick" } }]
    },
    {
      code: "if (runtime.restore(save)) resume()",
      errors: [{ messageId: "truthy", data: { call: "runtime.restore" } }]
    },
    {
      code: "const ok = runtime.rewind(checkpoint) ? \"rewound\" : \"stale\"",
      errors: [{ messageId: "truthy", data: { call: "runtime.rewind" } }]
    },
    {
      code: "while (runtime.tryTick(update) && frames-- > 0) draw()",
      errors: [{ messageId: "truthy", data: { call: "runtime.tryTick" } }]
    },
    // A method destructured from a runtime.
    {
      code: "const { tick } = runtime\ntick(update)",
      errors: [{ messageId: "tick", data: { call: "tick" } }]
    },
    {
      code: "const { restore: load } = t.runtime\nload(save)",
      errors: [{ messageId: "restore", data: { call: "load" } }]
    },
    {
      code: "const { snapshot } = runtime\npersist(snapshot())",
      errors: [{ messageId: "unchecked", data: { call: "snapshot" } }]
    },
    // A const made by Game.Runtime.make in the file, whatever its name.
    {
      code: "const made = Game.Runtime.make(options)\nmade.value.tick(update)",
      errors: [{ messageId: "tick", data: { call: "made.value.tick" } }]
    },
    {
      code: "const made = Game.Runtime.make(options)\nconst game = made.value\ngame.tick(update)\nif (game.restore(save)) resume()",
      errors: [
        { messageId: "tick", data: { call: "game.tick" } },
        { messageId: "truthy", data: { call: "game.restore" } }
      ]
    },
    {
      code: "world.tick(update)",
      options: [{ runtimePattern: "^world$" }],
      errors: [{ messageId: "tick", data: { call: "world.tick" } }]
    },
    // Netcode session and syncTest Result methods dropped, tested truthy, or passed unchecked.
    { code: "session.drop(seat)", errors: [{ messageId: "drop", data: { call: "session.drop" } }] },
    { code: "syncTest.advance(input)", errors: [{ messageId: "advance", data: { call: "syncTest.advance" } }] },
    {
      code: "const made = Netcode.rollback(makeRt, opts)\nconst peer = made.value\npeer.drop(1)\npeer.advance(input)\npeer.render(draw)",
      errors: [
        { messageId: "drop", data: { call: "peer.drop" } },
        { messageId: "advance", data: { call: "peer.advance" } },
        { messageId: "render", data: { call: "peer.render" } }
      ]
    },
    {
      code: "peer.drop(1)",
      options: [{ sessionPattern: "^peer$" }],
      errors: [{ messageId: "drop", data: { call: "peer.drop" } }]
    }
  ]
})
