---
"@typeonce/ritmo": patch
---

Release checkpoint payloads even when game code retains expired handles. Rewinding an expired handle still reports its original release reason and destination tick in traces. Rewind also discards unused page references from the abandoned write journal.
