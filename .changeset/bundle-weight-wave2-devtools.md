---
"@typeonce/ritmo-devtools": patch
---

Use `Inspector.run(runtime, ...)` and `Events.send(runtime, ...)` internally in `Session`, `Replay`, and `Determinism` so `Target` and `Recordable` accept wave-2 runtimes without `runtime.inspect` or `runtime.send`.
