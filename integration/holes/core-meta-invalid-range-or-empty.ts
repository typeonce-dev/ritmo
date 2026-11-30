// Rule (internal/meta.ts:39,46): "meta unit/hint must be non-empty string; range must be [min, max] with min <= max."
import { Descriptor } from "@typeonce/ritmo"
import { z } from "zod"

// Breaking the rule: a literal inverted range [100, 0] and empty unit/hint do not compile. Computed values compile, and the constructor throws if they are wrong.
export const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Game/Health", {
  meta: { hp: { unit: "", range: [100, 0], hint: "" } }
})
