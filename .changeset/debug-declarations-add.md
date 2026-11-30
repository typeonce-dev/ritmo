---
"@typeonce/ritmo": minor
"@typeonce/ritmo-devtools": patch
---

A debug runtime's declarations only add up, so no call loses one silently. `runtime.debug.nameSchedules({...})` and `runtime.debug.declareHostEvents([...])` replaced everything declared before, so a devtools `Session.make` or `Lint.run` that named its own schedules, or omitted `hostEvents`, wiped what the game had declared on the handle. Now each call adds: a schedule name given again moves to the new schedule and every other name stays, and host events stay declared. A game lists host events and host reads in `hostEvents` / `hostReads` of its devtools session or lint target, the one documented way; the handle methods are what devtools calls with them, and the lint fix texts name the options only.
