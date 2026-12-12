---
"@typeonce/ritmo": minor
---

Add `queries.movers.transform("x", "vx", { addScaledBy: dt })` to integrate a numeric column across matching entities. For other uniform replacements, pass a callback such as `(value, delta) => value + delta`. Each pass uses the existing system transaction, readers and checkpoints. Deferred commands reuse their storage across ordinary frames and release discarded payloads.
