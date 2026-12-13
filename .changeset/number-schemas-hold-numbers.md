---
"@typeonce/ritmo": minor
---

**Breaking: a component schema that takes a number takes numbers alone.** `Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))` compiled, was stored in a `Float64Array` column, and read `"ab"` back as `NaN` (saved as `null`), `"12"` as `12`, an object as `NaN`, and `false` as `0`, on every path: spawn, insert, `write`, `update`, `setRaw`, `entryRaw`, and a batch column.

Ritmo picks the column of a schema by asking it: a schema that decodes `0` and rejects `""`, `{}`, `null`, `undefined`, and `true` gets a `Float64Array`. A schema that also takes a name of two characters or more, an object with a required field, or the literal `"none"` rejects every one of those, and nothing at runtime can find the value it does take. So the type is the check: a single schema, or a field schema, whose value takes a number and something else (`number | string`, `number | undefined`, `number | null`, `1 | 2 | "none"`) no longer compiles. Schemas of other types (`string | undefined`, `boolean | null`, an object with optional fields) are unchanged, and so are resources and the data of an entity state, which are not columns.

This is the rule the columnar batch API of this release gave `Descriptor.TransientComponent` field defaults, now for schemas. None of that entry's fixes change.

For a number that can be absent, use a number that means absent:

```diff
- const Aim = Descriptor.ConstructedComponent({ target: z.int().optional(), range: z.number() })("Game/Aim")
+ const Aim = Descriptor.ConstructedComponent({ target: z.int().min(-1), range: z.number() })("Game/Aim") // -1 means absent
```

For a number or something else, pass one object schema, which stores one object per entity:

```diff
- const Owner = Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))("Game/Owner")
+ const Owner = Descriptor.ConstructedComponent(z.object({ owner: z.union([z.int(), z.string().min(2)]) }))("Game/Owner")
```

```diff
- const Aim = Descriptor.ConstructedComponent({ target: z.int().optional(), range: z.number() })("Game/Aim")
+ const Aim = Descriptor.ConstructedComponent(z.object({ target: z.int().optional(), range: z.number() }))("Game/Aim")
```

Not breaking, fixed with it:

- **A schema that takes a number and decodes it to something else is stored as it decodes.** A codec from a saved number to a string, a `Date`, or an object got a `Float64Array` column, because it takes numbers: the value a system wrote read back `NaN`, and the save failed with `UnencodableComponent`. Ritmo now also looks at what the schema decodes `0` to.
- **A staged batch keeps `-0` written over `0`, and `0` over `-0`.** A batch of a query with an `added`, `changed`, or `anyOf` filter, or a relation, writes back only the rows that changed, and compared them with `!==`, to which `-0` is `0`: the write was dropped. The write is now stored; it is still no change to a `changed` filter.
- **`Descriptor.ConstructedComponent` names the fix for its argument on every TypeScript version.** TypeScript 7 prints only the last overload's error, so a schema that decodes to `unknown`, a schema that transforms with no `"~encode"`, and a name passed in the first call all printed a mismatch with a record of schemas. Each now prints its fix.
