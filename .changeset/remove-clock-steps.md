---
"@typeonce/ritmo": minor
---

- **Breaking:** `Clock.steps(duration)` is removed: it returned the duration's public `steps` field. **Fix:** read the field, as `step.hz`, `step.dt`, and `time.step` are read:

  ```diff
  - const bar = Clock.remaining(time, ready) / Clock.steps(cooldown)
  + const bar = Clock.remaining(time, ready) / cooldown.steps
  ```
