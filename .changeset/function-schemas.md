---
"@typeonce/ritmo": minor
---

**A schema that is a function works as a component's single schema and as a state's data.** Every ArkType type is a function, and Ritmo told a schema from a record of fields, and a state with data from a state without, by asking for an object.

- `Descriptor.ConstructedComponent(type("number"))("Game/Speed")` threw at its declaration (`Cannot read properties of null (reading '~encode')`). It now declares the component.
- In `Descriptor.EntityState("Game/Door", { open: {}, locked: type({ key: "number" }) })` the state `locked` was taken for one without data wherever its schema is asked: a save held `{ "_tag": "locked" }` with no `key`, and `setRaw`, `entryRaw`, and `restore` accepted any data for it and stored none. A typed spawn or `transition` kept the `key` in the world, so the loss showed only after a load. The data is now validated and saved.
- A `Game.StateMachine` state with an ArkType type as its data lost the data everywhere, also in `machines.x.get()`. It now keeps it.

An ArkType type as a field of a component, and as a resource's schema, already worked.

**Breaking** for a game that has saves made with an ArkType type as a state's data. Its save schema now describes that data, so the fingerprint `debug.describe().saveSchema` prints is another, and a save made before holds no data for those states: `restore` refuses it (`key must be a number (was missing)`).

**Fix**: the data was never saved, so a migration chooses it. Add a `Snapshot.migration` that gives each such state its data in an old save, and pin the new fingerprint in `Snapshot.migrations(...)`:

```ts
Snapshot.migration(2, (save) => ({
  ...save,
  entities: save.entities.map((entity) => {
    const door = entity.components["Game/Door"] as { readonly _tag: string } | undefined
    return door?._tag === "locked" ? { ...entity, components: { ...entity.components, "Game/Door": { _tag: "locked", key: 0 } } } : entity
  })
}))
```

<!-- breaking-check: skip the break is in saved data and at runtime: the declarations compiled before and compile now -->
