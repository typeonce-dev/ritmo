---
"@typeonce/oxlint-plugin-ritmo": minor
---

Updated `ritmo/handle-runtime-result` and `ritmo/no-runtime-call-in-system` to check `Snapshot.save`, `Snapshot.restore`, `Snapshot.checksum`, and `Checkpoint.make(...).take` / `rewind` in place of the removed runtime methods.
