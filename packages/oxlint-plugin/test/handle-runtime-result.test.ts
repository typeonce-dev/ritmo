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
    "const saved = Snapshot.save(runtime); if (saved.ok) persist(saved.value)",
    "state.save = Snapshot.save(runtime)",
    "const saved = cached ?? Snapshot.save(runtime)",
    "void Snapshot.save(runtime)",
    // Other libraries' methods of the same name
    "log(`${runtime.checksum(file)}`)",
    // A helper that takes the Result checks it (spirit-call tests and main.ts)
    "expectOk(run.runtime.tick(Game.Schedule(FaceNorth)))",
    // A callback whose result its caller keeps.
    "const results = updates.map((u) => runtime.tick(u))",
    // The last expression of a sequence is its value.
    "const ran = (draw(), runtime.tick(update))",
    // `.ok` read through a test, `void` in a callback.
    "if (Snapshot.restore(runtime, save).ok) resume()",
    "updates.forEach((u) => { const ran = runtime.tick(u); if (!ran.ok) report(ran.error) })",
    // Destructured from something not named like a runtime, or not a Result method.
    "const { tick } = clock\ntick(update)",
    "const { debug } = runtime\ndebug.nameSchedules({})",
    "const { rewind: goBack } = checkpoints\nexpectOk(goBack(mark))",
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
    { code: "Snapshot.restore(t.runtime, save)", errors: [{ messageId: "restore", data: { call: "Snapshot.restore" } }] },
    { code: "checkpoints.rewind(history.get(wrong))", errors: [{ messageId: "rewind", data: { call: "checkpoints.rewind" } }] },
    { code: "const cp = Checkpoint.make(runtime)\ncp.rewind(mark)", errors: [{ messageId: "rewind", data: { call: "cp.rewind" } }] },
    { code: "this.runtime.tryTick(schedule)", errors: [{ messageId: "tick", data: { call: "this.runtime.tryTick" } }] },
    {
      // inkline-town: a save written through a parameter typed unknown saved the Result itself
      code: "persist(Snapshot.save(runtime))",
      errors: [{ messageId: "unchecked", data: { call: "Snapshot.save" } }]
    },
    { code: "log(`hash ${Snapshot.checksum(runtime)}`)", errors: [{ messageId: "unchecked", data: { call: "Snapshot.checksum" } }] },
    { code: "upload(Snapshot.save(runtime) as unknown)", errors: [{ messageId: "unchecked", data: { call: "Snapshot.save" } }] },
    { code: "JSON.stringify(Snapshot.restore(runtime, save))", errors: [{ messageId: "unchecked", data: { call: "Snapshot.restore" } }] },
    { code: "results.push({ ran: runtime.tick(update) })", errors: [{ messageId: "unchecked", data: { call: "runtime.tick" } }] },
    { code: "\"hash \" + Snapshot.checksum(runtime)", errors: [{ messageId: "unchecked", data: { call: "Snapshot.checksum" } }] },
    { code: "Snapshot.save(runtime)", errors: [{ messageId: "dropped", data: { call: "Snapshot.save" } }] },
    // A callback whose caller drops what it returns.
    {
      code: "updates.forEach((u) => runtime.tick(u))",
      errors: [{ messageId: "tick", data: { call: "runtime.tick" } }]
    },
    {
      code: "window.addEventListener(\"load\", () => Snapshot.restore(runtime, save))",
      errors: [{ messageId: "restore", data: { call: "Snapshot.restore" } }]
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
      code: "if (Snapshot.restore(runtime, save)) resume()",
      errors: [{ messageId: "truthy", data: { call: "Snapshot.restore" } }]
    },
    {
      code: "const ok = checkpoints.rewind(checkpoint) ? \"rewound\" : \"stale\"",
      errors: [{ messageId: "truthy", data: { call: "checkpoints.rewind" } }]
    },
    {
      code: "while (runtime.tryTick(update) && frames-- > 0) draw()",
      errors: [{ messageId: "truthy", data: { call: "runtime.tryTick" } }]
    },
    // A method destructured from a runtime or checkpoint controller.
    {
      code: "const { tick } = runtime\ntick(update)",
      errors: [{ messageId: "tick", data: { call: "tick" } }]
    },
    {
      code: "const { rewind: goBack } = checkpoints\ngoBack(mark)",
      errors: [{ messageId: "rewind", data: { call: "goBack" } }]
    },
    // A const made by Game.Runtime.make in the file, whatever its name.
    {
      code: "const made = Game.Runtime.make(options)\nmade.value.tick(update)",
      errors: [{ messageId: "tick", data: { call: "made.value.tick" } }]
    },
    {
      code: "const made = Game.Runtime.make(options)\nconst game = made.value\ngame.tick(update)\nif (Snapshot.restore(game, save)) resume()",
      errors: [
        { messageId: "tick", data: { call: "game.tick" } },
        { messageId: "truthy", data: { call: "Snapshot.restore" } }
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
