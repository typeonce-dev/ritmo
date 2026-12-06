import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-object-values-on-input-snapshot", plugin.rules["no-object-values-on-input-snapshot"]!, {
  valid: [
    // Walking `.actions` of an input snapshot is the intended way.
    `const snap = kb.snapshot(); Object.values(snap.actions)`,
    // Walking a world snapshot's resources (from runtime.snapshot()) is unrelated to input snapshots.
    `const snap = runtime.snapshot(); if (snap.ok) Object.values(snap.value.resources)`,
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
  ]
})
