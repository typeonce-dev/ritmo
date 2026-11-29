# Schemas with Effect

Effect schemas are not Standard Schemas on their own. Write one helper in the game and pass every schema through it, plain or not, so there is one way to give Ritmo a schema:

```ts
import { Schema } from "effect"

/** An Effect schema as a Ritmo codec: decodes saved JSON, encodes values back to it, and exposes Standard JSON Schema v1. */
export const codec = <S extends Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }>(schema: S) => {
  const json = Schema.toCodecJson(schema)
  return {
    "~standard": Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(json))["~standard"],
    "~encode": Schema.toStandardSchemaV1(Schema.flip(json))
  }
}
```

- Components, resources, and states with data take `codec(...)`: `Descriptor.ConstructedResource(codec(Schema.ReadonlyMap(Schema.String, Schema.Int)))("Game/Stock")`. `Schema.toCodecJson` gives every Effect type (`Option`, `ReadonlyMap`, `Date`, classes) a JSON form, so snapshots save them, and `Schema.toStandardJSONSchemaV1(...)` exposes `~standard.jsonSchema` so `ritmo-devtools lint` can fingerprint saved shapes. A schema that needs services cannot be used: Ritmo validates synchronously.
- Ritmo's own types enter by refining their underlying integer wire schema (never `Schema.declare`, which emits `{}` in JSON Schema and hides field changes from the save-schema fingerprint):
  - Deadline: `Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)), Schema.annotate({ description: "ritmo/Clock.Deadline" }), Schema.refine(Clock.isDeadline(step)))`
  - Handle: `Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)), Schema.annotate({ description: "ritmo/Entity.Handle" }), Schema.refine(Entity.isHandle(Root)))`
  - Random state (field inside a struct): `Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 0xffffffff })), Schema.annotate({ description: "ritmo/Random.State" }), Schema.refine(Random.is))` (a standalone random resource uses `Random.codec` directly).
- Saving to text is host code, with the same library. `restore` validates the whole save, so the text needs no schema of its own:

  <!-- example-check:
  import { Schema } from "effect"
  declare const storage: { setItem: (key: string, value: string) => void; getItem: (key: string) => string | null }
  -->
  ```ts
  const SaveText = Schema.fromJsonString(Schema.Unknown)
  const saved = runtime.snapshot()
  if (saved.ok) storage.setItem("save", Schema.encodeSync(SaveText)(saved.value))
  const loaded = runtime.restore(Schema.decodeUnknownSync(SaveText)(storage.getItem("save")))
  ```

**Check:** a test saves and restores every value through `JSON.stringify` and `JSON.parse`.
