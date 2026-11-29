---
"@typeonce/ritmo-browser": minor
"@typeonce/ritmo-devtools": patch
---

- **Breaking (`@typeonce/ritmo-browser`):** `Keyboard.recording`, `Gamepad.recording`, and `Pointer.recording` (with their `Recording` types), and `Keyboard.parseTimeline`, `Gamepad.parseTimeline`, and `Pointer.parseTimeline` (with their `InvalidTimeline` errors) are removed: `Replay.recorder` from `@typeonce/ritmo-devtools` is the one way to record a play session, and it records every input service with the world. `scripted(bindings, timeline)` and the `Timeline` types stay, for timelines a test writes by hand. **Fix:** record the session with `Replay.recorder` instead of wrapping a device, and replay the file with `Replay.session`:

  ```diff
  - const keyboard = Keyboard.recording(Keyboard.actions(window, bindings))
  - copy(JSON.stringify(keyboard.timeline()))
  + const keyboard = Keyboard.actions(window, bindings)
  + const recorder = Replay.recorder(runtime, { schedule: simulate, name: "simulate", keep: 30, step, sink, hostClock: HostClock.standard })
  ```
- **`@typeonce/ritmo-devtools`:** the README's "Recording a browser session" section, which taught device timelines, is gone; "Replays" is the way.
