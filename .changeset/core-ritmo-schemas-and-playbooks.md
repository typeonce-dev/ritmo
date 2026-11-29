---
"@typeonce/ritmo": patch
---

Expose Standard JSON Schema v1 (`~standard.jsonSchema.input`) on every Ritmo-owned schema (`Clock.resource`, `Random.codec`, `Descriptor.Tag`, `Descriptor.EntityState` / `StateMachine` codecs) so `ritmo-devtools lint` fingerprints them cleanly, update `references/effect.md` (`Schema.toStandardJSONSchemaV1`), `references/zod.md`, and `references/schemas.md` (guard-refined integer schemas), and update `playbooks/netcode.md`, `playbooks/state-and-upgrades.md`, and `playbooks/ui-and-render.md`.
