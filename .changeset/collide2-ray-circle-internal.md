---
"@typeonce/ritmo-math": minor
---

- **Breaking:** `Collide2.rayCircle(ox, oy, dx, dy, cx, cy, r)` is no longer exported: it was the one function of the module that took loose numbers, and `Collide2.sweepCircleCircle` answers the same question with points. **Fix:** sweep a point (radius 0) into the circle. A start inside the circle now returns `0` (already touching) where `rayCircle` returned `undefined`, so a caller that treated `undefined` as "inside or missed" checks `0` for inside:

  ```diff
  - const t = Collide2.rayCircle(origin.x, origin.y, delta.x, delta.y, center.x, center.y, r)
  + const t = Collide2.sweepCircleCircle(origin, delta, 0, center, r)
  ```
