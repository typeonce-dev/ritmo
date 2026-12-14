---
"@typeonce/ritmo-devtools": minor
---

Updated `Replay.recorder`, `Replay.session`, `Session`, and `Fuzz` to use `Snapshot.save`, `Snapshot.restore`, and `Snapshot.checksum` from `@typeonce/ritmo`. `Replay.Recordable` and `Replay.Target` no longer require `snapshot`, `checksum`, or `restore` methods on the runtime.
