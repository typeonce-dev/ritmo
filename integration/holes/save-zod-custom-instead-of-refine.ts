// Rule (references/schemas.md, references/zod.md): "Wrap the guard with z.unknown().refine(guard), not z.custom(guard) which types it unknown."
import { Descriptor, Entity, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Root = Schema.defineRoot("Game")

// Breaking the rule: z.custom(Entity.isHandle(Root)) compiles and widens the component's value type to `unknown`!
export const Target = Descriptor.ConstructedComponent(z.custom(Entity.isHandle(Root)))("Game/Target")
