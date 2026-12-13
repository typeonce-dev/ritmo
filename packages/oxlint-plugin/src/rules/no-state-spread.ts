import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl, globalPath, propertyKey, propertyName, receiverName, stringValue } from "../internal/ast.ts"

/** The `_tag` property of an object literal, if it has one written out. */
const isTag = (node: ESTree.Node): node is ESTree.ObjectProperty =>
  node.type === "Property" && node.kind === "init" &&
  ((!node.computed && node.key.type === "Identifier" && node.key.name === "_tag") || stringValue(node.key) === "_tag")

const unwrap = (node: ESTree.Node): ESTree.Node =>
  node.type === "TSAsExpression" || node.type === "TSNonNullExpression" || node.type === "TSSatisfiesExpression" || node.type === "ParenthesizedExpression" || node.type === "ChainExpression"
    ? unwrap(node.expression)
    : node

/** One part of a value being built, in order: a field written out, or a value spread into it. */
type Part = { readonly tag: ESTree.ObjectProperty } | { readonly spread: ESTree.Node }

/** The parts of an object literal, with literals spread into it read as their own parts (`{ ...a, ...{ _tag } }`). */
const partsOf = (literal: ESTree.ObjectExpression): ReadonlyArray<Part> =>
  literal.properties.flatMap((property): ReadonlyArray<Part> => {
    if (property.type === "SpreadElement") {
      const argument = unwrap(property.argument)
      return argument.type === "ObjectExpression" ? partsOf(argument) : [{ spread: property.argument }]
    }
    return isTag(property) ? [{ tag: property }] : []
  })

const exits = new Set(["BreakStatement", "ReturnStatement", "ThrowStatement", "ContinueStatement"])

/**
 * Whether what follows `statement` never runs after it: it is a `break`,
 * `return`, `throw`, or `continue`, a block that ends with one, or an `if`
 * whose two branches both do.
 */
const leaves = (statement: ESTree.Node | null | undefined): boolean => {
  if (statement === undefined || statement === null) return false
  if (statement.type === "BlockStatement") return leaves(statement.body.at(-1))
  if (statement.type === "IfStatement") return leaves(statement.consequent) && leaves(statement.alternate)
  return exits.has(statement.type)
}

/** The statements `node` is one of, when it is in a list of them: a block, a `case`, the file. */
const siblingsOf = (node: ESTree.Node): ReadonlyArray<ESTree.Node> | undefined => {
  const parent = node.parent
  if (parent === null) return undefined
  if (parent.type === "BlockStatement" || parent.type === "Program") return parent.body
  return parent.type === "SwitchCase" ? parent.consequent : undefined
}

/** The function (or the program) `node` is in. */
const functionOf = (node: ESTree.Node): ESTree.Node | undefined => {
  let current = node.parent
  while (current !== null && current.type !== "ArrowFunctionExpression" && current.type !== "FunctionExpression" && current.type !== "FunctionDeclaration" && current.type !== "Program") {
    current = current.parent
  }
  return current ?? undefined
}

/**
 * A tagged value changes state by writing the new state's fields, never by
 * re-tagging a spread of the old one: the old state's fields would survive at
 * runtime while the type hides them.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Build a new state's value from its own fields, not by spreading the previous state and changing `_tag`.",
      url: docsUrl("no-state-spread")
    },
    messages: {
      spread:
        "This sets `_tag` over a spread of `{{spread}}`: every field of the previous state survives at runtime, though the type of the new state hides it, so it comes back when the value is saved, compared, or spread again. Move an entity state with `state.transition(i, { from, to, data })`, which takes the new state's fields; queue a state machine's move with `nextMachines.mode.transition({ from, to, data })`, which takes them too; anywhere else, write the new state's fields out: `{ _tag: \"air\", vy, coyote }`. Spread the previous value only to change fields of the same state."
    },
    schema: []
  },
  create(context) {
    const text = (node: ESTree.Node): string => context.sourceCode.getText(node)
    /** Values built by parts, checked at the end, once every `_tag` read and slot move of the file is known. */
    const built: Array<ReadonlyArray<Part>> = []
    /** `x._tag` reads, by the function they are in and the text of `x`. */
    const tagReads = new Set<string>()
    /** Slots moved as entity states (`data.contact.transition(...)`), by function and slot text. */
    const movedSlots = new Set<string>()
    const ids = new Map<ESTree.Node, number>()
    const scoped = (at: ESTree.Node, key: string): string => {
      const fn = functionOf(at)
      if (fn !== undefined && !ids.has(fn)) ids.set(fn, ids.size)
      return `${fn === undefined ? -1 : ids.get(fn)}:${key}`
    }

    const variableOf = (node: ESTree.Node) =>
      context.sourceCode.getScope(node).references.find((reference) => reference.identifier === node)?.resolved ?? undefined

    /** The declarator that binds `node` (a `let` or `const` in the file), and the binding in its pattern. */
    const declaratorOf = (node: ESTree.Node) => {
      const definition = node.type === "Identifier" ? variableOf(node)?.defs[0] : undefined
      return definition?.type === "Variable" && definition.node.type === "VariableDeclarator" ? { declarator: definition.node, name: definition.name } : undefined
    }

    /** Whether `node` reads a state machine's value: `machines.x.get()`, `nextMachines.x.getPending()`. */
    const isMachineRead = (node: ESTree.Node): boolean => {
      if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression" || node.arguments.length > 0) return false
      const machine = unwrap(node.callee.object)
      if (machine.type !== "MemberExpression") return false
      const view = receiverName(unwrap(machine.object))
      const method = calledMethod(node)
      return (method === "get" && view === "machines") || (method === "getPending" && view === "nextMachines")
    }

    /**
     * Whether `node` reads an entity state's slot that the same function
     * moves: `contact.get(i)` or `contact[i]` next to `contact.transition(i, { from, to })`.
     */
    const isStateSlotRead = (node: ESTree.Node): boolean => {
      if (node.type === "MemberExpression") return node.computed && movedSlots.has(scoped(node, text(unwrap(node.object))))
      return node.type === "CallExpression" && calledMethod(node) === "get" && node.callee.type === "MemberExpression" &&
        movedSlots.has(scoped(node, text(unwrap(node.callee.object))))
    }

    /** Whether the destructuring that binds `name` takes `_tag` out: `rest` in `const { _tag, ...rest } = ground`. */
    const isTaglessRest = (node: ESTree.Node): boolean => {
      const found = declaratorOf(node)
      const rest = found?.name.parent
      return rest?.type === "RestElement" && rest.parent.type === "ObjectPattern" &&
        rest.parent.properties.some((property) => property.type === "Property" && propertyKey(property) === "_tag")
    }

    /**
     * Whether the file shows that `raw` is a state's value: read from a state
     * machine or a moved entity state slot (`slot.get(i)`, `slot[i]`, directly
     * or through the variable it was stored in), or a value whose `_tag` the
     * same function reads
     * (`if (body._tag === "ground")`, `switch (state._tag)`, `const { _tag } = previous`).
     */
    const isState = (raw: ESTree.Node, at: ESTree.Node): boolean => {
      const node = unwrap(raw)
      if (isMachineRead(node) || isStateSlotRead(node)) return true
      if (tagReads.has(scoped(at, text(node)))) return true
      if (node.type !== "Identifier") return false
      const variable = variableOf(node)
      if (variable?.references.some((reference) => {
        const parent = reference.identifier.parent
        // `x._tag`, wherever the variable is read
        if (parent?.type === "MemberExpression" && parent.object === reference.identifier && propertyName(parent) === "_tag") return true
        // `const { _tag } = x`
        return parent?.type === "VariableDeclarator" && parent.init === reference.identifier && parent.id.type === "ObjectPattern" &&
          parent.id.properties.some((property) => property.type === "Property" && propertyKey(property) === "_tag")
      })) return true
      const found = declaratorOf(node)
      const init = found?.declarator.id === found?.name ? found?.declarator.init : undefined
      return init !== undefined && init !== null && (isMachineRead(unwrap(init)) || isStateSlotRead(unwrap(init)))
    }

    /** The value a `const` was declared with, when `node` names one declared alone: `tag` in `const tag = body._tag`. */
    const constInit = (node: ESTree.Node): ESTree.Node | undefined => {
      const found = declaratorOf(node)
      if (found === undefined || found.declarator.id !== found.name || found.declarator.parent.type !== "VariableDeclaration") return undefined
      return found.declarator.parent.kind === "const" ? found.declarator.init ?? undefined : undefined
    }

    /**
     * What the code around `at` shows of the state `value` is in, for a
     * `_tag` written as `tag` over a spread of it:
     *
     * - `"same"`: it is in state `tag` (`if (value._tag === "air")`,
     *   `case "air":`, after `if (value._tag !== "air") return`). Writing
     *   that tag again changes fields of one state.
     * - `"other"`: it is in another state, or may be (`if (value._tag === "ground")`,
     *   `if (value._tag !== "air")`, a `case` reached from the one before
     *   it), or nothing was tested at all.
     * - `"unknown"`: the code ruled other states out and `tag` is not one of
     *   them (`if (value._tag === "ground") return value`, then
     *   `{ ...value, _tag: "air" }`). Whether `tag` is the only state left is
     *   in the type, which the rule does not see.
     */
    const stateOf = (value: ESTree.Node, tag: string, at: ESTree.Node): "same" | "other" | "unknown" => {
      const name = text(unwrap(value))
      /** Whether `raw` reads the value's tag: `value._tag`, or a `const` taken from it (`const tag = value._tag`, `const { _tag } = value`). */
      const isItsTag = (raw: ESTree.Node): boolean => {
        const read = unwrap(raw)
        if (read.type === "MemberExpression") return propertyName(read) === "_tag" && text(unwrap(read.object)) === name
        if (read.type !== "Identifier") return false
        const init = constInit(read)
        if (init !== undefined) return isItsTag(init)
        const found = declaratorOf(read)
        const property = found?.name.parent
        return property?.type === "Property" && propertyKey(property) === "_tag" && property.parent.type === "ObjectPattern" &&
          property.parent.parent.type === "VariableDeclarator" && property.parent.parent.init !== null && text(unwrap(property.parent.parent.init)) === name
      }
      /** The states a test leaves the value in: one of `oneOf` when it names them, and none of `not`. */
      interface Known { readonly oneOf: ReadonlySet<string> | undefined; readonly not: ReadonlySet<string> }
      const nothing: Known = { oneOf: undefined, not: new Set() }
      const both = (a: Known, b: Known): Known => ({
        oneOf: a.oneOf === undefined ? b.oneOf : b.oneOf === undefined ? a.oneOf : new Set([...a.oneOf].filter((state) => b.oneOf?.has(state))),
        not: new Set([...a.not, ...b.not])
      })
      const either = (a: Known, b: Known): Known => ({
        oneOf: a.oneOf === undefined || b.oneOf === undefined ? undefined : new Set([...a.oneOf, ...b.oneOf]),
        not: new Set([...a.not].filter((state) => b.not.has(state)))
      })
      /** What a test says of the value when it is `true`, and when it is not. */
      const read = (raw: ESTree.Node, truth: boolean): Known => {
        const test = unwrap(raw)
        if (test.type === "UnaryExpression" && test.operator === "!") return read(test.argument, !truth)
        if (test.type === "LogicalExpression" && (test.operator === "&&" || test.operator === "||")) {
          const join = (test.operator === "&&") === truth ? both : either
          return join(read(test.left, truth), read(test.right, truth))
        }
        if (test.type === "BinaryExpression" && ["===", "==", "!==", "!="].includes(test.operator)) {
          const state = isItsTag(test.left) ? stringValue(unwrap(test.right)) : isItsTag(test.right) ? stringValue(unwrap(test.left)) : undefined
          if (state === undefined) return nothing
          const equal = (test.operator === "===" || test.operator === "==") === truth
          return equal ? { oneOf: new Set([state]), not: new Set() } : { oneOf: undefined, not: new Set([state]) }
        }
        // `isAir(value)`: a guard named for the state it tests.
        if (test.type === "CallExpression" && test.arguments.some((argument) => text(unwrap(argument)) === name)) {
          const callee = unwrap(test.callee)
          const guard = callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" ? propertyName(callee) : undefined
          if (guard?.toLowerCase().includes(tag.toLowerCase())) return truth ? { oneOf: new Set([tag]), not: new Set() } : { oneOf: undefined, not: new Set([tag]) }
        }
        return nothing
      }
      let known = nothing
      for (let current = at, parent = at.parent; parent !== null; current = parent, parent = parent.parent) {
        // `if (value._tag !== "air") return` before it, in the same block or one around it.
        for (const statement of siblingsOf(current) ?? []) {
          if (statement.range[1] <= current.range[0] && statement.type === "IfStatement" && leaves(statement.consequent)) known = both(known, read(statement.test, false))
        }
        if (parent.type === "IfStatement" || parent.type === "ConditionalExpression") {
          if (parent.consequent === current) known = both(known, read(parent.test, true))
          if (parent.alternate === current) known = both(known, read(parent.test, false))
        }
        if ((parent.type === "WhileStatement" || parent.type === "ForStatement") && parent.body === current && parent.test !== null) known = both(known, read(parent.test, true))
        if (parent.type === "LogicalExpression" && parent.right === current && parent.operator !== "??") known = both(known, read(parent.left, parent.operator === "&&"))
        if (parent.type !== "SwitchCase") continue
        const all = parent.parent
        if (all.type !== "SwitchStatement" || !isItsTag(all.discriminant)) continue
        // The cases that run on into this one: the value is in the state of any of them.
        const reached: Array<ESTree.SwitchCase> = [parent]
        for (let index = all.cases.indexOf(parent) - 1; index >= 0; index--) {
          const before = all.cases[index]
          if (before === undefined || leaves(before.consequent.at(-1))) break
          reached.unshift(before)
        }
        const states = reached.map((one) => (one.test === null ? undefined : stringValue(unwrap(one.test))))
        if (reached.some((one) => one.test === null)) {
          // `default:` is every state no `case` names.
          const named = all.cases.flatMap((one) => (one.test === null ? [] : [stringValue(unwrap(one.test))]))
          if (reached.length === 1 && named.every((state) => state !== undefined)) known = both(known, { oneOf: undefined, not: new Set(named.flatMap((state) => (state === undefined ? [] : [state]))) })
        } else if (states.every((state) => state !== undefined)) {
          known = both(known, { oneOf: new Set(states.flatMap((state) => (state === undefined ? [] : [state]))), not: new Set() })
        }
      }
      if (known.oneOf !== undefined) return known.oneOf.size === 1 && known.oneOf.has(tag) ? "same" : "other"
      return known.not.has(tag) || known.not.size === 0 ? "other" : "unknown"
    }

    const check = (parts: ReadonlyArray<Part>): void => {
      const spreads = parts.flatMap((part, index) => ("spread" in part ? [{ node: part.spread, index }] : []))
      for (const [index, part] of parts.entries()) {
        if (!("tag" in part)) continue
        // The state spread before this `_tag`. A `_tag` before a spread names the state the spread's fields are, unless they are a rest
        // that took its tag out and the new tag names a state (`{ _tag: "air", ...rest }`; `{ _tag: tag, ...rest }` may put the same one back).
        const state = spreads.filter((spread) => spread.index < index && isState(spread.node, part.tag)).at(-1) ??
          (stringValue(unwrap(part.tag.value)) === undefined ? undefined : spreads.find((spread) => isTaglessRest(unwrap(spread.node))))
        if (state === undefined) continue
        // `{ ...value, _tag: value._tag }` keeps the state it spreads.
        const tag = unwrap(part.tag.value)
        if (tag.type === "MemberExpression" && propertyName(tag) === "_tag" && text(unwrap(tag.object)) === text(unwrap(state.node))) continue
        // `if (air._tag === "air") next = { ...air, _tag: "air", vy }` writes the tag it already has; after
        // `if (body._tag === "ground") return`, `{ ...body, _tag: "air" }` may do the same, which only the type knows.
        const written = stringValue(tag)
        if (written !== undefined && stateOf(state.node, written, part.tag) !== "other") continue
        context.report({ node: part.tag, messageId: "spread", data: { spread: text(state.node) } })
      }
    }

    return {
      MemberExpression(node) {
        if (propertyName(node) === "_tag") tagReads.add(scoped(node, text(unwrap(node.object))))
      },
      CallExpression(node) {
        const method = calledMethod(node)
        // `contact.transition(i, { from, to })`, `contact.update(i, { state, data })`: an entity state's slot. The keys are
        // written out, so another object's `transition` (`anim.transition("fade", 200)`) is not taken for one.
        if (node.callee.type === "MemberExpression" && node.arguments.length === 2 && (method === "transition" || method === "update")) {
          const move = node.arguments[1]
          const keys = move?.type === "ObjectExpression" ? move.properties.map((property) => (property.type === "Property" ? propertyKey(property) : undefined)) : []
          if (method === "transition" ? keys.includes("from") && keys.includes("to") : keys.includes("state")) {
            movedSlots.add(scoped(node, text(unwrap(node.callee.object))))
          }
        }
        // `Object.assign({}, ground, { _tag: "air" })`
        if (globalPath(context, node.callee) === "Object.assign") {
          built.push(node.arguments.flatMap((argument): ReadonlyArray<Part> => {
            if (argument.type === "SpreadElement") return []
            const value = unwrap(argument)
            return value.type === "ObjectExpression" ? partsOf(value) : [{ spread: argument }]
          }))
        }
      },
      ObjectExpression(node) {
        // A literal spread into another is checked as part of it.
        if (node.parent.type === "SpreadElement" && node.parent.parent.type === "ObjectExpression") return
        built.push(partsOf(node))
      },
      "Program:exit"() {
        for (const parts of built) check(parts)
      }
    }
  }
})
