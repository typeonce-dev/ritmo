import { Random } from "@typeonce/ritmo"

declare const seed: number

// ---case Random.result builds a state---
export const state = Random.result(seed)

// ---case Random.InvalidState names its failure---
export type Failure = Random.InvalidState
