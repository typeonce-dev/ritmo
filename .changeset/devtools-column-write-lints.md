---
"@typeonce/ritmo-devtools": patch
---

**The report's lints carry core's two new codes: `write-past-count` and `non-number-written` (both `warning`).** A session's `run` counts them in `lintWarnings`, `report()` prints them, and `ritmo-devtools lint` and `Lint.run` fail on them, as on any other warning, when the lint target runs the ticks that make them: neither ticks the game itself.

`write-past-count` is a row of a batch column assigned at or past the batch's `count`. `non-number-written` is `null`, `undefined`, a boolean, or a string given to a component stored as numbers. The session's own warnings are unchanged, and one write still has one report: a non-number write that a session warning already names from the number the column then holds (a NaN that `write` or `update` stored, a number outside the declared range, a number the save refuses) is not counted by the lint. The README's "Report warnings" section has both codes and names the three warnings.
