// Rule (internal/meta.ts:39,46): "meta unit/hint must be non-empty string; range must be [min, max] with min <= max."
import { Descriptor } from "@typeonce/ritmo"
import { z } from "zod"

// Breaking the rule: inverted range [100, 0] and empty unit/hint compile and throw at runtime!
export const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Game/Health", {
  meta: { hp: { unit: "", range: [100, 0], hint: "" } }
})
