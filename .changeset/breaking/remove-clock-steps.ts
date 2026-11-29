import { Clock } from "@typeonce/ritmo"

const step = Clock.hz(60)
const cooldown = Clock.duration(step, 0.5)

// ---case Clock.steps reads a duration's steps---
export const steps = Clock.steps(cooldown)
