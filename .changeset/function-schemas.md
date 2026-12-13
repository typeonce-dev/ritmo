---
"@typeonce/ritmo": patch
---

**A schema that is a function works as a component's single schema and as a state's data.** Every ArkType type is a function, and Ritmo told a schema from a record of fields, and a state with data from a state without, by asking for an object. So `Descriptor.ConstructedComponent(type("number"))("Game/Speed")` threw at its declaration (`Cannot read properties of undefined`), and in `Descriptor.EntityState("Game/Door", { open: {}, locked: type({ key: "number" }) })` or a `Game.StateMachine` the state `locked` was taken for one without data: its `key` was dropped from every value and never validated. Both now work as they do with a Zod or Valibot schema. An ArkType type as a field of a component, and as a resource's schema, already worked.
