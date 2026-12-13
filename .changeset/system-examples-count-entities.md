---
"@typeonce/ritmo": patch
---

Fix two `Game.System` JSDoc examples that counted entities with `queries.enemies.each().length`, which is the number of batches (1 for three enemies stored together). They now call `queries.enemies.count()`.
