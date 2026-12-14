---
"@typeonce/ritmo-netcode": minor
---

`Netcode.rollback` and `Netcode.syncTest` now create their own `Checkpoint.make(runtime, { window })` controller sized to `maxRollback` / `rewind`, and call `Snapshot.save`, `Snapshot.restore`, and `Snapshot.checksum` directly. Games no longer configure `checkpoints` on `Game.Runtime.make`.
