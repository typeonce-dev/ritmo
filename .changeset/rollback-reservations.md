---
"@typeonce/ritmo": patch
---

Restore the next entity ID when a system or an entire exit phase fails or throws. A retry can reserve the same IDs. Keep IDs from successful work only. Earlier queued spawns still apply in order.
