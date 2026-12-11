---
"@typeonce/ritmo": patch
"@typeonce/ritmo-devtools": patch
---

Fix `Replay.recorder` attached after the recorded schedule already ran: systems captured their services on their first run, so they kept calling the unwrapped `snapshot()` sources, the recorder saved no input, and the replay fed the game nothing. Systems now read their services from the runtime on every access.
