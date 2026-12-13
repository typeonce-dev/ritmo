---
"@typeonce/ritmo": minor
---

**Breaking: a component schema that takes a number takes no string, object, or array, and does not decode to `any`.** Ritmo stores a schema of numbers in a `Float64Array` column, which holds only numbers, and picks the column by asking the schema: one that decodes `0` and refuses `""`, `{}`, `null`, `undefined`, and `true` got it. A schema that also takes a name of two characters or more refuses every one of those. So `Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))` compiled, got a `Float64Array`, and read `"ab"` back as `NaN` (saved as `null`) and `"12"` as `12`, on every path: spawn, insert, `write`, `update`, `setRaw`, `entryRaw`, and a batch column.

Nothing at runtime can find the string, object, or array such a schema takes, so the type is the check. As the single schema or as a field schema, these no longer compile:

- **A value that is a number and a string, a bigint, an object, or an array.** Stored wrongly until now: a union whose other member refuses `""` and `{}` (`z.union([z.int(), z.string().min(2)])`, `z.union([z.number(), z.object({ hp: z.number() })])`, `z.union([z.number(), z.array(z.number())])`), and literals or an enum that mix `0` with strings (`z.union([z.literal(0), z.literal("none")])`). Stored exactly until now, and rejected because nothing can tell a schema of their type from those: `z.union([z.number(), z.string()])`, `z.union([z.literal(1), z.literal(2), z.literal("none")])`, and `z.json()`.
- **A value typed `any`.** `z.any().refine(check)` with a check that takes an integer or a name was stored wrongly, like the union above. `z.any()` alone was stored exactly.

Schemas of other types (`string | undefined`, `boolean | null`, an object with optional fields, an empty object) are unchanged, and so are resources and the data of an entity state, which are not columns. `Descriptor.TransientComponent` field defaults keep the rule of this release's entry "A struct's number field is typed `number` alone", which also rejects `number | null` and `number | undefined`: a default is one value, with no schema to ask. None of that entry's fixes change.

For a number or something else, pass one object schema, which stores one object per entity:

```diff
- const Owner = Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))("Game/Owner")
+ const Owner = Descriptor.ConstructedComponent(z.object({ owner: z.union([z.int(), z.string().min(2)]) }))("Game/Owner")
```

```diff
- const Save = Descriptor.ConstructedComponent({ data: z.json(), at: z.number() })("Game/Save")
+ const Save = Descriptor.ConstructedComponent(z.object({ data: z.json(), at: z.number() }))("Game/Save")
```

For a number with a string that means "none", use `null`:

```diff
- const Health = Descriptor.ConstructedComponent({ hp: z.union([z.int(), z.literal("none")]) })("Game/Health")
+ const Health = Descriptor.ConstructedComponent({ hp: z.int().nullable() })("Game/Health")
```

For `any`, give the schema the type of what it saves, refined by the same check:

```diff
- const Level = Descriptor.ConstructedComponent(z.any().refine(isLevel))("Game/Level")
+ const Level = Descriptor.ConstructedComponent(z.int().min(0).refine(isLevel))("Game/Level")
```

Not breaking, fixed with it:

- **A number schema that also takes `null`, `undefined`, `true`, or `false` is stored as it is written.** These are all the values of their types, so Ritmo now tries each of the four, as saved input and through the schema's `"~encode"`, and gives the schema an array column when it takes any of them (a promise counts as taking it). `z.number().nullable()`, `.optional()`, `.nullish()`, and `z.union([z.number(), z.boolean()])` compile as before, as the single schema and as a field. Two were stored wrongly: `z.union([z.number(), z.literal(false)])` got a `Float64Array`, where `false` read back `0`, and so did a codec that decodes a saved `-1` to `null`, where `null` read back `0`. A number codec whose `"~encode"` checks nothing takes the four as well, so it gets an array column, stored exactly and slower to loop over: make `"~encode"` refuse what is not a number to keep the `Float64Array`.
- **A schema that takes a number and decodes it to something else is stored as it decodes.** A codec from a saved number to a string, a `Date`, or an object got a `Float64Array` column, because it takes numbers: the value a system wrote read back `NaN`, and the save failed with `UnencodableComponent`. Ritmo now also looks at what the schema decodes `0` to.
- **A staged batch keeps `-0` written over `0`, and `0` over `-0`.** A batch of a query with an `added`, `changed`, or `anyOf` filter, or a relation, writes back only the rows that changed, and compared them with `!==`, to which `-0` is `0`: the write was dropped. The write is now stored; it is still no change to a `changed` filter.
- **`Descriptor.ConstructedComponent` names the fix for its argument on every TypeScript version.** TypeScript 7 prints only the last overload's error, so a schema that decodes to `unknown`, a schema that transforms with no `"~encode"`, and a name passed in the first call all printed a mismatch with a record of schemas. Each now prints its fix.

One limit remains, as before: a schema whose type names `null`, `undefined`, or a boolean that the schema itself refuses (`z.number().nullable().refine((value) => Number.isFinite(value))`, `z.custom<number | null>(isNumber)`) gets the `Float64Array` column, and a system's write of that value is stored as a number (`null` as `0`, `undefined` as `NaN`). Such a component could not load a save that holds the value either. Type the schema as what it takes.
