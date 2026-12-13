import plugin from "@typeonce/oxlint-plugin-ritmo"
import { correctShapes } from "./correct-shapes.ts"
import { tester } from "./tester.ts"

const rule = plugin.rules["no-state-spread"]!

tester.run("no-state-spread", rule, {
  valid: [
    // Correct code written to break the rule after it was tightened.
    ...correctShapes["no-state-spread"],
    // A move writes the new state's fields.
    "data.contact.transition({ from: \"ground\", to: \"air\", data: { vy: 2, coyote: 0 } })",
    "const next = { _tag: \"air\", vy: body.vy, coyote: 0 }",
    // Spreading to change fields of the same state.
    "data.contact.update({ state: \"air\", data: (air) => ({ ...air, vy: air.vy - 1 }) })",
    "if (air._tag === \"air\") data.contact.set(entity, { ...air, vy: air.vy - 1 })",
    // The tag written before the spread names the state the spread's fields belong to.
    "const value = { _tag: to, ...data }",
    "if (data._tag === \"air\") emit({ _tag: \"Landed\", ...data })",
    // Keeping the spread value's own tag.
    "if (value._tag === \"air\") copy = { ...value, extra: 1, _tag: value._tag }",
    // Other keys, and computed keys.
    "if (base._tag === \"air\") node = { ...base, tag: \"air\" }",
    // Plain values tagged for an event: nothing says they are a state.
    "const position = data.position.get(entity)\nevents.explosion.emit({ ...position, _tag: \"Explosion\" })",
    "events.hit.emit(Object.assign({}, position, { _tag: \"Hit\" }))",
    "const popped = { ...body, _tag: \"air\", vy: 2 }",
    // A rest given back a tag that may be its own (core's state codec, internal/states.ts).
    "const tag = raw[\"_tag\"]\nconst { _tag, ...data } = raw\nreturn { _tag: tag, ...data }",
    // A slot read is a state's only when the same function moves that slot.
    "const contact = data.contact.get(entity)\nnext = { ...contact, _tag: \"air\" }",
    "Game.System(\"Game/A\", spec, ({ data }) => { data.contact.transition(entity, { from: \"ground\", to: \"air\", data: { vy: 0, coyote: 0 } }) })\nGame.System(\"Game/B\", spec, ({ data }) => { next = { ...data.contact.get(entity), _tag: \"air\" } })",
    // A slot's row by index is a state's only when the same function moves that slot.
    "for (let i = 0; i < count; i++) next = { ...contact[i], _tag: \"air\" }",
    "contact.transition(i, { from: \"ground\", to: \"air\", data: { vy: 2 } })\nconst same = { ...contact[i], vy: 1 }\nconst kept = { ...contact[i]!, _tag: contact[i]._tag }\nconst seeded = { ...defaults[i], _tag: \"air\" }\nevents.landed.emit({ _tag: \"Landed\", ...contact[i] })",
    // Another object's `transition` is not an entity state's move: that one writes `{ from, to }` out.
    "anim.transition(\"fade\", 200)\nconst frame = { ...anim.get(0), _tag: \"frame\" }",
    "anim.transition(\"fade\", 200)\nconst frame = { ...anim[0], _tag: \"frame\" }",
    "anim.transition(0, options)\nconst frame = { ...anim[0], _tag: \"frame\" }",
    // The tag the value is known to have, written again: fields of the same state.
    "const current = contact[i]\nif (current._tag === \"air\") contact.set(i, { ...current, _tag: \"air\", vy: 2 })",
    "const next = body._tag === \"air\" ? { ...body, _tag: \"air\", vy: 0 } : body",
    "if (ready && \"air\" === body._tag) next = { ...body, _tag: \"air\", vy: 0 }",
    "switch (state._tag) {\n  case \"idle\":\n    return { ...state, _tag: \"idle\", since: 0 }\n  case \"hurt\":\n    return { ...state, _tag: \"hurt\", stun: 20 }\n}",
    // The case before it has a braced body that leaves.
    "switch (body._tag) {\n  case \"ground\": {\n    next = { ...body, _tag: \"ground\", platform: null }\n    break\n  }\n  case \"air\": {\n    next = { ...body, _tag: \"air\", vy: body.vy - 1 }\n    break\n  }\n}",
    "for (const body of bodies) switch (body._tag) {\n  case \"ground\": { if (body.platform === null) { moved.push(body); continue } else { continue } }\n  case \"air\": moved.push({ ...body, _tag: \"air\", vy: 0 })\n}",
    "function step(body) { switch (body._tag) {\n  case \"ground\": { { return body } }\n  case \"air\": return { ...body, _tag: \"air\", vy: 0 }\n} }",
    // A test that leaves first: what follows is in the tested state.
    "function fall(current) {\n  if (current._tag !== \"air\") return current\n  return { ...current, _tag: \"air\", vy: current.vy - 1 }\n}",
    "for (let i = 0; i < count; i++) {\n  const current = contact[i]\n  if (current._tag !== \"air\") continue\n  contact.set(i, { ...current, _tag: \"air\", vy: current.vy - 1 })\n}",
    "function fall(current) {\n  if (!(current._tag === \"air\")) { throw new Error(\"not in the air\") }\n  for (const step of steps) out.push({ ...current, _tag: \"air\", vy: step })\n}",
    "function fall(current) {\n  if (frozen || \"air\" != current._tag) return current\n  return { ...current, _tag: \"air\", vy: 0 }\n}",
    "const next = body._tag !== \"air\" ? body : { ...body, _tag: \"air\", vy: 0 }",
    "if (body._tag !== \"air\") skipped += 1\nelse next = { ...body, _tag: \"air\", vy: 0 }",
    // The tag kept in a `const`, and a guard named for the state.
    "const tag = body._tag\nif (tag === \"air\") next = { ...body, _tag: \"air\", vy: 0 }",
    "const settle = (previous) => {\n  const { _tag } = previous\n  return _tag === \"air\" ? { _tag: \"ground\", ...previous, _tag: \"air\" } : previous\n}",
    "function fall(body) {\n  log(body._tag)\n  if (!isAir(body)) return body\n  return { ...body, _tag: \"air\", vy: 0 }\n}",
    "while (body._tag === \"air\" && body.vy > 0) body = { ...body, _tag: \"air\", vy: body.vy - 1 }",
    // Other states ruled out, and the tag written is not one of them: only the type knows whether it is the one left.
    "function fall(body) {\n  if (body._tag === \"ground\") return body\n  return { ...body, _tag: \"air\", vy: body.vy - 1 }\n}",
    "function fall(body) {\n  if (body._tag === \"ground\" || body._tag === \"crouch\") return body\n  return { ...body, _tag: \"air\", vy: body.vy - 1 }\n}",
    "const next = body._tag === \"ground\" ? body : { ...body, _tag: \"air\", vy: 0 }",
    "if (body._tag !== \"ground\") next = { ...body, _tag: \"air\", vy: 0 }",
    "switch (body._tag) {\n  case \"ground\":\n    return body\n  default:\n    return { ...body, _tag: \"air\", vy: 0 }\n}"
  ],
  invalid: [
    {
      // An entity state's batch slot, read by index next to its move.
      code: "if (jump) contact.transition(i, { from: \"ground\", to: \"air\", data: { vy: 2 } })\ncontact.set(i, { ...contact[i]!, _tag: \"air\" })",
      errors: [{ messageId: "spread", data: { spread: "contact[i]!" } }]
    },
    {
      code: "contact.transition(i, { from: \"ground\", to: \"air\", data: { vy: 2 } })\nconst current = contact[i]!\ncontact.set(i, { ...current, _tag: \"air\", vy: 2 })",
      errors: [{ messageId: "spread", data: { spread: "current" } }]
    },
    {
      code: "mode.update(i, { state: \"idle\", data: (idle) => ({ ...idle }) })\nmode.set(i, Object.assign({}, mode[i], { _tag: \"run\" }))",
      errors: [{ messageId: "spread", data: { spread: "mode[i]" } }]
    },
    {
      // Tested for one state, tagged as another.
      code: "if (body._tag !== \"air\") next = { ...body, _tag: \"air\" }",
      errors: [{ messageId: "spread", data: { spread: "body" } }]
    },
    {
      // A case reached from the one before it.
      code: "switch (state._tag) {\n  case \"idle\":\n  case \"hurt\":\n    return { ...state, _tag: \"hurt\", stun: 20 }\n}",
      errors: [{ messageId: "spread", data: { spread: "state" } }]
    },
    {
      // A braced case that runs on into the next.
      code: "switch (state._tag) {\n  case \"idle\": {\n    ticks += 1\n  }\n  case \"hurt\":\n    return { ...state, _tag: \"hurt\", stun: 20 }\n}",
      errors: [{ messageId: "spread", data: { spread: "state" } }]
    },
    {
      // A test that leaves for another state, or only sometimes, or that does not leave.
      code: "function land(current) {\n  if (current._tag !== \"ground\") return current\n  return { ...current, _tag: \"air\", vy: 0 }\n}",
      errors: [{ messageId: "spread", data: { spread: "current" } }]
    },
    {
      code: "function fall(current) {\n  if (frozen && current._tag !== \"air\") return current\n  return { ...current, _tag: \"air\", vy: 0 }\n}",
      errors: [{ messageId: "spread", data: { spread: "current" } }]
    },
    {
      code: "function fall(current) {\n  if (current._tag !== \"air\") log(current)\n  return { ...current, _tag: \"air\", vy: 0 }\n}",
      errors: [{ messageId: "spread", data: { spread: "current" } }]
    },
    {
      // The state ruled out is the one written, in a `default:` too.
      code: "function fall(body) {\n  if (body._tag === \"air\") return body\n  return { ...body, _tag: \"air\", vy: 0 }\n}",
      errors: [{ messageId: "spread", data: { spread: "body" } }]
    },
    {
      code: "switch (body._tag) {\n  case \"air\":\n    return body\n  default:\n    return { ...body, _tag: \"air\", vy: 0 }\n}",
      errors: [{ messageId: "spread", data: { spread: "body" } }]
    },
    {
      // Ruled out of one state, then shown to be in another.
      code: "function fall(body) {\n  if (body._tag === \"crouch\") return body\n  if (body._tag === \"ground\") return { ...body, _tag: \"air\", vy: 0 }\n  return body\n}",
      errors: [{ messageId: "spread", data: { spread: "body" } }]
    },
    {
      // A guard named for another state.
      code: "function jump(body) {\n  log(body._tag)\n  if (!isGround(body)) return body\n  return { ...body, _tag: \"air\", vy: 2 }\n}",
      errors: [{ messageId: "spread", data: { spread: "body" } }]
    },
    {
      // The test that leaves comes after the value is built.
      code: "function fall(current) {\n  const next = { ...current, _tag: \"air\", vy: 0 }\n  if (current._tag !== \"air\") return current\n  return next\n}",
      errors: [{ messageId: "spread", data: { spread: "current" } }]
    },
    {
      // shape-brawl src/sim/fighter.ts: the breaker kept `grounded` while moving the body into the air.
      code: "if (body._tag === \"ground\") {\n  const popped = { ...body, _tag: \"air\", vy: 2 }\n}",
      errors: [{ messageId: "spread", data: { spread: "body" } }]
    },
    {
      code: "switch (state._tag) {\n  case \"idle\":\n    return { ...state, _tag: \"hurt\", stun: 20 }\n}",
      errors: [{ messageId: "spread", data: { spread: "state" } }]
    },
    {
      code: "if (current.action._tag === \"windup\") {\n  const value = { ...current.action, \"_tag\": next }\n}",
      errors: [{ messageId: "spread", data: { spread: "current.action" } }]
    },
    {
      code: "const settle = (previous) => {\n  const { _tag } = previous\n  return _tag === \"ground\" ? { _tag: \"ground\", ...previous, _tag: \"air\" } : previous\n}",
      errors: [{ messageId: "spread", data: { spread: "previous" } }]
    },
    {
      // A state machine's value: the conversation's fields would survive into Exploring.
      code: "const talking = machines.mode.get()\nnextMachines.mode.set({ ...talking, _tag: \"Exploring\" })",
      errors: [{ messageId: "spread", data: { spread: "talking" } }]
    },
    {
      code: "nextMachines.mode.set({ ...ctx.machines.mode.get(), _tag: \"Exploring\" })",
      errors: [{ messageId: "spread", data: { spread: "ctx.machines.mode.get()" } }]
    },
    {
      code: "const queued = nextMachines.mode.getPending()\nif (queued !== undefined) nextMachines.mode.set({ ...queued, _tag: \"Exploring\" })",
      errors: [{ messageId: "spread", data: { spread: "queued" } }]
    },
    {
      // An entity state's slot: the same function moves it with transition.
      code: "const contact = data.contact.get(entity)\nif (jump) data.contact.set(entity, { ...contact, _tag: \"air\", vy: 2, coyote: 0 })\nelse data.contact.transition(entity, { from: \"air\", to: \"ground\", data: { platform: null } })",
      errors: [{ messageId: "spread", data: { spread: "contact" } }]
    },
    {
      code: "data.contact.update(entity, { state: \"air\", data: (air) => ({ ...air, vy: 0 }) })\nreset(entity, { ...data.contact.get(entity), _tag: \"ground\", platform: null })",
      errors: [{ messageId: "spread", data: { spread: "data.contact.get(entity)" } }]
    },
    // The same re-tag written other ways.
    {
      code: "if (ground._tag === \"ground\") next = Object.assign({}, ground, { _tag: \"air\" })",
      errors: [{ messageId: "spread", data: { spread: "ground" } }]
    },
    {
      code: "if (ground._tag === \"ground\") next = { ...ground, ...{ _tag: \"air\" } }",
      errors: [{ messageId: "spread", data: { spread: "ground" } }]
    },
    {
      code: "const { _tag, ...rest } = ground\nnext = { _tag: \"air\", ...rest }",
      errors: [{ messageId: "spread", data: { spread: "rest" } }]
    }
  ]
})
