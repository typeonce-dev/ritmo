---
"@typeonce/ritmo": patch
---

Skip sorting a whole batch of unchanged `setIfChanged` requests when every value is already the current object. Mixed batches still run in definition order. Tracing still reports every unchanged request.
