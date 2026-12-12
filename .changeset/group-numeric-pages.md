---
"@typeonce/ritmo": patch
---

Group numeric storage for large component columns to improve locality during movement and rollback. Small columns still allocate one page at a time. Existing systems and saves need no changes.
