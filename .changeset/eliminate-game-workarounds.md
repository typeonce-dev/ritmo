---
"@typeonce/ritmo": minor
"@typeonce/ritmo-browser": minor
"@typeonce/ritmo-devtools": minor
"@typeonce/ritmo-pixi": minor
---

Add typed helpers to eliminate real-game casts and explicit generic workarounds:

- **`@typeonce/ritmo`:**
  - `Clock.hzRaw(hz)` validates a dynamic step rate and returns `Result<Clock.Step, Clock.InvalidHz>`, removing `as 120` casts when reading rates from config or replays.
  - `Snapshot.resource(snapshot, descriptor)` and `Snapshot.components(snapshot, descriptor)` decode constructed resources and components from a `WorldSnapshot` through their descriptors' schemas, removing `WorldSnapshot` casts.
- **`@typeonce/ritmo-browser`:**
  - `Gamepad.isButtonName(value)` narrows unknown/string values to `Gamepad.Button`, removing casts on `Gamepad.buttonNames`.
- **`@typeonce/ritmo-pixi`:**
  - `PixiNodeRegistry.make(container)` infers narrower node types (`Sprite`, `Graphics`) contextually from the descriptor or service provision while keeping unannotated calls as `Container`, removing explicit `<Sprite>` / `<Graphics>` generic arguments.
- **`@typeonce/ritmo-devtools`:**
  - `Playback.constant(descriptor)` now returns `Value | undefined` instead of `unknown`.
  - `ReplaySession` exposes the typed `runtime` returned by `make(playback)`.
  - `Replay.sent(record, eventDescriptor)` returns typed event payloads sent during a recorded tick.
