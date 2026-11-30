---
"@typeonce/ritmo-netcode": patch
"@typeonce/ritmo-devtools": patch
---

`Netcode.rollback`, `Netcode.lockstep`, `Netcode.syncTest`, and `Fuzz.run` over a `network` no longer check at compile time that every component and resource has a schema or is transient: `@typeonce/ritmo` no longer has a descriptor that is neither, so every runtime can save and restore.
