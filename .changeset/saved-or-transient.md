---
"@typeonce/ritmo": minor
---

- **Breaking:** every component and resource says whether a save keeps it. `Descriptor.Component<T>()` and `Descriptor.Resource<T>()` are removed: they stored values exactly as the transient form does, and only meant "not decided yet", which made `runtime.snapshot()`, `checksum()`, and `restore()` uncallable until each one was decided. With no undecided descriptor left, that gate is removed too: `Snapshot.Gate`, `Snapshot.Unvalidated`, the `UnvalidatedDescriptor` restore error (no descriptor can produce it), and `"plain"` in `Debug.Storage` (`describe()` reports `constructed` or `transient`). `Descriptor.Tag` is unchanged and still saved. **Fix:** choose `ConstructedComponent(schema)` if a save must keep the value and `TransientComponent<T>()` if not; the same for resources, with `ConstructedResource(schema)` and `TransientResource<T>()`:

  ```diff
  -const Position = Descriptor.Component<{ x: number; y: number }>()("Game/Position")
  -const Score = Descriptor.Resource<number>()("Game/Score")
  -const Sprite = Descriptor.Component<{ frame: number }>()("Game/Sprite")
  +const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")
  +const Score = Descriptor.ConstructedResource(z.int().min(0))("Game/Score")
  +const Sprite = Descriptor.TransientComponent<{ frame: number }>()("Game/Sprite")
  ```

  Code that behaved the same before and after picks `Transient*`: the storage is the same. A saved component that `Schema.requires` a transient one does not compile (it would load without it), so a component a saved one or a `Descriptor.Tag` requires is constructed. A game that had a plain descriptor now runs the save lints it used to skip: `ritmo-devtools lint` reports `save-schema-unpinned` once the game holds saved state (a tag, a relation, a machine, the clock, or the random state count), and `read-before-write` on a transient resource is a warning. This replaces the plain declarations in 0.23's fixes: a descriptor helper is `<const Name extends string>(name: Name) => Descriptor.TransientComponent<number>()(name)` (or `ConstructedComponent(schema)`), and `@typeonce/ritmo-render`'s `Sprite` / `Frame` split declares each with one of the two forms.
- `debug.describe()` (and `ritmo-devtools lint`) warns `transient-component-never-inserted`: in a game that saves entity data (a component with a schema other than a tag, or a pinned `Snapshot.migrations` fingerprint), a transient component a described query requires, that no described system inserts, on entities that also hold saved components. A restored entity keeps its saved components and has none of it, so those queries stop matching it. An entity kind that is transient throughout is not reported. The fix it names: declare the component with `ConstructedComponent(schema)`, or insert it again from a system that queries `added(...)` of a saved component.
- The `TransientResource` and `TransientDescriptor` JSDoc said a restore keeps a transient resource's current value; it takes the value the runtime was made with, as the `Snapshot` module says.
- Skills: `ritmo-prototype` says a prototype's components and resources are transient until graduation gives what a save must keep a schema, and the `ritmo` skill's `playbooks/state-and-upgrades.md` names the new lint and makes its save round trip assert transient values after a tick, the one check that catches a transient resource that should have been saved.
