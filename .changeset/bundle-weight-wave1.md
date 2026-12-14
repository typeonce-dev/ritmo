---
"@typeonce/ritmo": minor
---

**Breaking: Opt-in `Debug.enable`, standalone `Snapshot` functions, and standalone `Checkpoint.make` for tree-shaking.**

Debug introspection, save/restore/checksum, and checkpoint/rewind are now opt-in capabilities imported by games that use them, so release builds that do not import them ship none of their code (about 82 KB minified / 25 KB gzip smaller in Vite production builds) with no runtime performance loss:

1. **`Debug.enable({ hostClock })` replaces plain `debug: { hostClock }`** (this replaces 0.7.0's `debug: { hostClock }` fix). Wrap the debug option in `Debug.enable(...)` so debug machinery is imported only when enabled (and dropped in dead `import.meta.env.DEV` branches):

   ```diff
   - import { HostClock } from "@typeonce/ritmo"
   + import { Debug, HostClock } from "@typeonce/ritmo"

     const runtime = Game.Runtime.make({
       services,
   -   debug: import.meta.env.DEV ? { hostClock: BrowserHostClock.make(window) } : undefined
   +   debug: import.meta.env.DEV ? Debug.enable({ hostClock: BrowserHostClock.make(window) }) : undefined
     }).value
   ```

2. **`Snapshot.save(runtime)`, `Snapshot.restore(runtime, data)`, and `Snapshot.checksum(runtime)` replace `runtime.snapshot()`, `runtime.restore(data)`, and `runtime.checksum()`:**

   ```diff
   + import { Snapshot } from "@typeonce/ritmo"

   - const saved = runtime.snapshot()
   - const loaded = runtime.restore(data)
   - const sum = runtime.checksum()
   + const saved = Snapshot.save(runtime)
   + const loaded = Snapshot.restore(runtime, data)
   + const sum = Snapshot.checksum(runtime)
   ```

3. **`Checkpoint.make(runtime, { window })` replaces `checkpoints` in `Game.Runtime.make`, `runtime.checkpoint(schedule)`, and `runtime.rewind(checkpoint)`:**

   ```diff
   + import { Checkpoint } from "@typeonce/ritmo"

   - const runtime = Game.Runtime.make({ services, checkpoints: 16 }).value
   - const mark = runtime.checkpoint(simulate)
   - const rewound = runtime.rewind(mark)
   + const runtime = Game.Runtime.make({ services }).value
   + const checkpoints = Checkpoint.make(runtime, { window: 16 })
   + const mark = checkpoints.take(simulate)
   + const rewound = checkpoints.rewind(mark)
   ```
