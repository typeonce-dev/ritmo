---
"@typeonce/ritmo": patch
---

`ritmo` skill: `playbooks/state-and-upgrades.md` shows `Snapshot.migrations("<fingerprint>")` for a game with no migrations yet, says that saves written before carry no `schema` stamp and load as before, and lists two more 0.28 changes that still compile (`missing-oxlint-rule`, and the `schema` stamp in a test that compares whole snapshots). `references/effect.md`, `zod.md`, and `schemas.md` drop the prose rule against `Schema.declare` and `z.unknown().refine`, which `ritmo-devtools lint` now reports as `save-schema-unconstrained`; `playbooks/languages.md` again says to make each `Intl` formatter once, outside a message.
