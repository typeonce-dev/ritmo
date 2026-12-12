---
"@typeonce/ritmo": patch
---

Reduce callback overhead for numeric query transforms on different columns. Numeric writes now defer allocating the object undo journal, ordered membership updates use a smaller change log, and rolling checkpoints can reuse storage after eviction. A transform now sees writes from a nested scaled transform to its input on subsequent rows. Existing systems and saves need no changes.
