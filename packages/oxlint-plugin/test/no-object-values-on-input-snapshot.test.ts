import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-object-values-on-input-snapshot", plugin.rules["no-object-values-on-input-snapshot"]!, {
  valid: [
    // Walking `.actions` of an input snapshot is the intended way.
    `const snap = kb.snapshot(); Object.values(snap.actions)`,
    `const snap = controls.snapshot(); Object.entries(snap.actions).some(([, a]) => a.pressed)`,
    // Walking a world snapshot's resources (from runtime.snapshot()) is unrelated to input snapshots.
    `const snap = runtime.snapshot(); if (snap.ok) Object.values(snap.value.resources)`,
    `const saved = gameRuntime.snapshot(); if (saved.ok) Object.keys(saved.value.machines)`
  ],
  invalid: [
    {
      code: `const snapshot = kb.snapshot(); Object.values(snapshot)`,
      errors: [{ messageId: "walked", data: { call: "Object.values", arg: "snapshot" } }]
    },
    {
      code: `Object.keys(pointer.snapshot())`,
      errors: [{ messageId: "walked", data: { call: "Object.keys", arg: "pointer.snapshot()" } }]
    },
    {
      code: `const input = controls.snapshot(); Object.entries(input)`,
      errors: [{ messageId: "walked", data: { call: "Object.entries", arg: "input" } }]
    }
  ]
})
