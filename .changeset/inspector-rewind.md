---
"@typeonce/ritmo": patch
---

Refresh live query slots when an inspector rewinds a checkpoint. A surviving entity read again by the same or an enclosing inspector now returns its restored values.
An inspector also rejects a lost component when a nested tick reuses its storage for a different component.
