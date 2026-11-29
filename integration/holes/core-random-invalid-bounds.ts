// Rule (Random.ts:108,116): "Random.range needs min <= max; Random.integer needs whole bounds with min < maxExclusive."
import { Random } from "@typeonce/ritmo"

const rng = Random.make(1)
// Breaking the rule: literal inverted or non-integer bounds compile and throw at runtime!
export const a = rng.range(10, 5)
export const b = rng.integer(5, 5)
export const c = rng.integer(1.5, 5)
