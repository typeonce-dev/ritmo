// Rule (references/zod.md): "A value whose saved form differs (a Date) needs ~encode."
import { Descriptor } from "@typeonce/ritmo"
import { z } from "zod"

// Breaking the rule: transforming schema without ~encode.
export const Born = Descriptor.ConstructedComponent(
  z.string().transform((s) => new Date(s))
)("Game/Born")
