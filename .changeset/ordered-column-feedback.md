---
"@typeonce/ritmo": patch
---

Reduce callback overhead for numeric query transforms on different columns. Numeric writes now defer allocating the object undo journal, ordered membership updates use a smaller change log, and rolling checkpoints can reuse storage after eviction. Existing systems and saves need no changes.
