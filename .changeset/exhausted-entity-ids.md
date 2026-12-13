---
"@typeonce/ritmo": minor
---

**Breaking** for code that explicitly types a spawning schedule as infallible.
A system declaring `Game.System.spawns(...)` now carries
`System.EntityIdExhausted` in its failure union, including through nested
schedules. This extends the failure inference introduced in 0.23. The
system body and its command calls stay the same.

**Fix** by removing an explicit `Result.Result<void, never>` annotation
from the tick result. Check `result.ok` before advancing the game and
handle `result.error.error._tag === "EntityIdExhausted"` for a spawning
system with no other failure. The failing system's reservations, writes
and deferred commands roll back.
