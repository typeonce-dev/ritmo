// Rule (playbooks/state-and-upgrades.md 0.11): "keyboard and pointer snapshots group their fields; Object.values(snapshot) now walks the groups."
import { Keyboard } from "@typeonce/ritmo-browser"

const bindings = { jump: [" "] } as const
const kb = Keyboard.scripted(bindings, [])
const snapshot = kb.snapshot()
// Breaking the rule: walking Object.values(snapshot) instead of snapshot.actions or snapshot.used.
export const anyPressed = Object.values(snapshot).some((v) => Boolean(v))
