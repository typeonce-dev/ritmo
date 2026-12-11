---
"@typeonce/ritmo-math": patch
---

Optimize `Collide2` and `FlowField.setWalls`:

- `Collide2`: add AABB pre-rejection to `separate`, `clear`, and `sweepCircle`, and scalar `sweepBox`/`sweepSegment` helpers writing normals into a reusable buffer with `bestTime` early-out, cutting `math/collide-move-circle-1k` time by 55% and `math/collide-move-circle-segments-1k` time by 63% (allocations down 9.9%).
- `FlowField.setWalls`: replace per-cell `.some(...)` scans and temporary point/array allocations with direct wall writes and per-box expanded-AABB cell rasterization.
