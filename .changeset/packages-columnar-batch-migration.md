---
"@typeonce/ritmo-render": patch
"@typeonce/ritmo-pixi": patch
"@typeonce/ritmo-browser": patch
"@typeonce/ritmo-devtools": patch
"@typeonce/ritmo-netcode": patch
---

Migrate internal query iteration to `@typeonce/ritmo`'s chunked SoA columnar batch API and hoist steady-state `RenderSync` iteration for lower frame time and allocations.
