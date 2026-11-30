---
"@typeonce/ritmo": minor
---

- **Breaking:** `Random.result(n)` and its `Random.InvalidState` error are removed: `Random.seed` and `Random.is` already cover both of its uses. **Fix:** build a state from a number with `Random.seed(n)` (any number, reduced to an unsigned 32-bit integer as `Random.make` does), and check one that must already be a state with the guard `Random.is(n)`:

  ```diff
  - const rng = Random.result(seed)
  - if (!rng.ok) return
  - resources.rng.set(rng.value)
  + resources.rng.set(Random.seed(seed))
  ```
