# Schemas with Zod

A Zod schema of plain data passes to Ritmo as it is. A value whose saved form differs (a `Date`, a `Map`, a class) is a `z.codec` from its saved form, passed through one helper in the game, so `runtime.snapshot()` saves it with Zod's own encode:

```ts
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"
import { z } from "zod"

/** A Zod schema as a Ritmo codec: decodes saved JSON, and encodes values back to it with Zod's own encode. */
export const codec = <Z extends z.ZodType>(schema: Z) => {
  const encode: StandardSchema<z.output<Z>, z.input<Z>> = {
    "~standard": {
      version: 1,
      vendor: "zod",
      validate: (value) => {
        // Ritmo encodes only values this schema decoded.
        const encoded = schema.safeEncode(value as z.output<Z>)
        return encoded.success ? { value: encoded.data } : { issues: encoded.error.issues }
      }
    }
  }
  return { "~standard": schema["~standard"], "~encode": encode }
}

const Born = Descriptor.ConstructedComponent(codec(z.codec(z.iso.datetime(), z.date(), {
  decode: (text) => new Date(text),
  encode: (date) => date.toISOString()
})))("Game/Born")
```

Ritmo's own types enter by refining their underlying integer wire schema (not `z.unknown().refine(guard)`, which emits `{}` in JSON Schema and hides field changes from the save-schema fingerprint):

- Deadline: `z.int().min(0).refine(Clock.isDeadline(step)).meta({ description: "ritmo/Clock.Deadline" })`
- Handle: `z.int().min(1).refine(Entity.isHandle(Root)).meta({ description: "ritmo/Entity.Handle" })`
- Random state (field inside a struct): `z.int().min(0).max(0xffffffff).refine(Random.is).meta({ description: "ritmo/Random.State" })` (a standalone random resource uses `Random.codec` directly).

**Check:** a test saves and restores every value through `JSON.stringify` and `JSON.parse`.
