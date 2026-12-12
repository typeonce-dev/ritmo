---
"@typeonce/ritmo": patch
---

Keep sparse saved entity IDs distinct and report changes above the signed 32-bit boundary. Reject unsafe integer IDs before restore. Query slots now reject foreign or replaced entities and stay expired after another invocation acquires the same query. Read `queries.x.data` inside each invocation and resolve a saved ID with `queries.x.get(id)`.

Use the commands supplied to the current system invocation. A retained command method now throws after that invocation ends. Refresh ordered queries with one merge when many entities change membership together.
