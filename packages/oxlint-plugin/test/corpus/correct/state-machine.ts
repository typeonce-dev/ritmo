/**
 * Correct state code that `no-state-spread` must leave alone: a spread of a
 * value under the tag the code has just shown it to have, which changes
 * fields of one state and moves nothing.
 */
import { Contact, Game } from "./game.ts"

type Body =
  | { readonly _tag: "ground"; readonly platform: number | null; readonly ticks: number }
  | { readonly _tag: "air"; readonly vy: number; readonly coyote: number; readonly ticks: number }

/** One step of a body, state by state. Each case has a body of its own that leaves. */
export const step = (body: Body, jump: boolean): Body => {
  let next: Body
  switch (body._tag) {
    case "ground": {
      if (jump) return { _tag: "air", vy: 2, coyote: 0, ticks: body.ticks + 1 }
      next = { ...body, _tag: "ground", ticks: body.ticks + 1 }
      break
    }
    case "air": {
      next = { ...body, _tag: "air", vy: body.vy - 1, ticks: body.ticks + 1 }
      break
    }
  }
  return next
}

/** Gravity for a body in the air: anything else leaves first. */
export const fall = (current: Body, gravity: number): Body => {
  if (current._tag !== "air") return current
  return { ...current, _tag: "air", vy: current.vy - gravity }
}

/** The bodies still in their coyote time, each with one tick less of it. */
export const coyotes = (bodies: ReadonlyArray<Body>): ReadonlyArray<Body> => {
  const out: Array<Body> = []
  for (const body of bodies) {
    if (!(body._tag === "air") || body.coyote === 0) continue
    out.push({ ...body, _tag: "air", coyote: body.coyote - 1 })
  }
  return out
}

/** A body has two states, so one that is not on the ground is in the air: the type knows, and the code does not test for it. */
export const drift = (body: Body, wind: number): Body => {
  if (body._tag === "ground") return body
  return { ...body, _tag: "air", vy: body.vy + wind }
}

export const settle = (body: Body): Body => {
  switch (body._tag) {
    case "ground":
      return body
    default:
      return { ...body, _tag: "air", coyote: 0 }
  }
}

export const slow = (body: Body): Body => (body._tag !== "air" ? body : { ...body, _tag: "air", vy: body.vy / 2 })

const isAir = (body: Body): body is Extract<Body, { readonly _tag: "air" }> => body._tag === "air"

/** The tag kept in a `const`, a guard named for the state, and a loop that runs while the body is in it. */
export const glide = (start: Body, lift: number): Body => {
  let body = start
  const tag = start._tag
  if (tag === "air") body = { ...start, _tag: "air", vy: start.vy + lift }
  if (body._tag === "ground" && body.platform !== null) return body
  if (!isAir(body)) return body
  body = { ...body, _tag: "air", ticks: body.ticks + 1 }
  while (body._tag === "air" && body.vy > 0) body = { ...body, _tag: "air", vy: body.vy - 1 }
  return body
}

/** The same, on an entity state's slot: rows on the ground are skipped, and the rest keep their state. */
export const Fall = Game.System("Corpus/Fall", {
  queries: { bodies: Game.Query({ selection: { contact: Game.Query.write(Contact) } }) }
}, ({ queries }) => {
  for (const { count, contact } of queries.bodies.each()) {
    for (let i = 0; i < count; i++) {
      const current = contact[i]!
      if (current._tag !== "air") continue
      contact.set(i, { ...current, _tag: "air", vy: current.vy - 1 })
    }
  }
})
