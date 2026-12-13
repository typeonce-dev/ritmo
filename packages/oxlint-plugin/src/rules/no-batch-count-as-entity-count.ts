import { defineRule } from "@oxlint/plugins"
import type { Context, ESTree, Variable } from "@oxlint/plugins"

import { docsUrl, globalPath, propertyKey, propertyName } from "../internal/ast.ts"
import { batchesOf, numberOf } from "../internal/batches.ts"
import { isFunction, unwrap } from "../internal/system.ts"

const comparisons = new Set(["<", "<=", ">", ">=", "===", "!==", "==", "!="])
const arithmetic = new Set(["+", "-", "*", "/", "%", "**", "|", "&", "^", "<<", ">>", ">>>"])
const wrappers = new Set(["TSNonNullExpression", "ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "ChainExpression"])
const tests = new Set(["IfStatement", "WhileStatement", "DoWhileStatement", "ForStatement", "ConditionalExpression"])
/** The same comparison with its sides swapped: `1 <= n` is `n >= 1`. */
const swapped: { readonly [operator: string]: string } = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" }

/** Whether a name says the value counts batches: `batchCount`, `enemyChunks`, `"enemy-batches"`. */
const named = (name: unknown): boolean => typeof name === "string" && /batch|chunk/i.test(name)

/** Whether `node`'s value is only read as true or false. */
const inBooleanPosition = (context: Context, node: ESTree.Node): boolean => {
  let current = node
  for (;;) {
    const parent = current.parent
    if (parent === null) return false
    if (parent.type === "UnaryExpression" && parent.operator === "!") return true
    if (tests.has(parent.type) && "test" in parent && parent.test === current) return true
    if (parent.type === "CallExpression" && parent.arguments[0] === current && globalPath(context, parent.callee) === "Boolean") return true
    if (parent.type === "LogicalExpression" && parent.operator !== "??") {
      if (parent.left === current) return true
    } else if (!wrappers.has(parent.type)) return false
    current = parent
  }
}

/** `node` with the arithmetic and wrappers around it: `batches.length - 1` for `batches.length`. */
const withArithmetic = (node: ESTree.Node): ESTree.Node => {
  let top = node
  for (;;) {
    const parent = top.parent
    if (parent === null) return top
    const passes = wrappers.has(parent.type) ||
      (parent.type === "BinaryExpression" && arithmetic.has(parent.operator)) ||
      (parent.type === "UnaryExpression" && (parent.operator === "-" || parent.operator === "+"))
    if (!passes) return top
    top = parent
  }
}

/** The names an index expression is made of: `k` in `k + 1`. */
const identifiersOf = (raw: ESTree.Node, found: Array<ESTree.Node> = []): Array<ESTree.Node> => {
  const node = unwrap(raw)
  if (node.type === "Identifier") found.push(node)
  else if (node.type === "BinaryExpression" && arithmetic.has(node.operator)) {
    identifiersOf(node.left, found)
    identifiersOf(node.right, found)
  } else if (node.type === "UnaryExpression") identifiersOf(node.argument, found)
  return found
}

/** The name a function is known by: its own, or that of the `const`, property, or method that holds it. */
const functionName = (fn: ESTree.Node): string | undefined => {
  if ((fn.type === "FunctionDeclaration" || fn.type === "FunctionExpression") && fn.id !== null) return fn.id.name
  const holder = fn.parent
  if (holder?.type === "VariableDeclarator" && holder.id.type === "Identifier") return holder.id.name
  if (holder?.type === "Property" || holder?.type === "MethodDefinition") return holder.key.type === "Identifier" && !holder.computed ? holder.key.name : undefined
  return undefined
}

/**
 * `queries.x.each()` returns one batch per storage chunk, so its `length` is
 * the number of chunks: 0 for no entity, 1 for three, 3 for five thousand.
 * Read as the number of entities it is right in a small test and wrong in the
 * game. `queries.x.count()` is the number of entities.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Count entities with queries.x.count(): the length of queries.x.each() is the number of batches.",
      url: docsUrl("no-batch-count-as-entity-count")
    },
    messages: {
      batchCount:
        "`{{text}}` is the number of batches, not of entities: `each()` returns one batch per storage chunk, so three entities stored together give 1 and five thousand give 3. Use `{{query}}.count()` for how many entities match, or add up `count` over the batches. If the number of batches is what this needs, keep it in a `const` named for it (`batchCount`)."
    },
    schema: []
  },
  create(context) {
    const batches = batchesOf(context)
    if (!batches.active) return {}
    const { resolve, roleOfVariable, variableOf } = batches
    const text = (node: ESTree.Node): string => context.sourceCode.getText(node)

    /** Whether `top` is handed to the batches themselves: `batches[top]`, `batches.at(top)`, `batches.slice(0, top)`. */
    const goesToBatches = (top: ESTree.Node): boolean => {
      const parent = top.parent
      if (parent?.type === "MemberExpression") return parent.computed && parent.property === top && resolve(parent.object)?.role === "batches"
      return parent?.type === "CallExpression" && parent.arguments.some((argument) => argument === top) &&
        parent.callee.type === "MemberExpression" && resolve(parent.callee.object)?.role === "batches"
    }

    /** Whether the variable indexes the batches somewhere: `batches[k]`, `batches.at(k + 1)`, a callback's index, the index of `entries()`. */
    const isBatchIndex = (variable: Variable | undefined): boolean =>
      variable !== undefined &&
      (roleOfVariable(variable)?.role === "batchIndex" || variable.references.some((reference) => goesToBatches(withArithmetic(reference.identifier))))

    const mentionsBatchIndex = (node: ESTree.Node): boolean => identifiersOf(node).some((identifier) => isBatchIndex(variableOf(identifier)))

    /** Whether the other side of a comparison is named as a number of batches: `expectedBatches`, `stats.chunks`. */
    const namesBatches = (raw: ESTree.Node): boolean => {
      const node = unwrap(raw)
      return node.type === "MemberExpression" ? named(propertyName(node)) : identifiersOf(node).some((identifier) => identifier.type === "Identifier" && named(identifier.name))
    }

    /**
     * Whether the expression `top` is part of is named for what it is: the
     * variable or property it ends up in (`const perBatch = new Float64Array(n)`,
     * `stats.enemyBatches = n`, `{ batches: n }`), the function it is handed
     * to or a string beside it (`recordBatches(n)`, `record("enemy-batches", n)`),
     * or the text around it (`${n} batches`).
     */
    const isNamed = (top: ESTree.Node): boolean => {
      for (let current = top, parent = top.parent; parent !== null; current = parent, parent = parent.parent) {
        switch (parent.type) {
          case "VariableDeclarator":
            return parent.init === current && parent.id.type === "Identifier" && named(parent.id.name)
          case "AssignmentExpression":
            if (parent.right !== current) return false
            return parent.left.type === "Identifier" ? named(parent.left.name) : parent.left.type === "MemberExpression" && named(propertyName(parent.left))
          case "Property":
            if (parent.value === current && parent.parent.type === "ObjectExpression" && named(propertyKey(parent))) return true
            break
          case "TemplateLiteral":
            if (parent.quasis.some((quasi) => named(quasi.value.raw))) return true
            break
          case "CallExpression":
          case "NewExpression": {
            if (!parent.arguments.some((argument) => argument === current)) return false
            const callee = unwrap(parent.callee)
            if (named(callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" ? propertyName(callee) : undefined)) return true
            if (parent.arguments.some((argument) => argument.type === "Literal" && named(argument.value))) return true
            // `expect(queries.x.each().length).toBe(2)`: a test's own claim, which fails by itself when it is wrong.
            let root = callee
            while (root.type === "MemberExpression" || root.type === "CallExpression") root = unwrap(root.type === "MemberExpression" ? root.object : root.callee)
            if (root.type === "Identifier" && (root.name === "expect" || root.name === "assert")) return true
            break
          }
          // `const countBatches = () => queries.x.each().length`
          case "ArrowFunctionExpression":
            return parent.body === current && named(functionName(parent))
          // `function chunks() { return queries.x.each().length }`
          case "ReturnStatement": {
            let fn: ESTree.Node | null = parent.parent
            while (fn !== null && !isFunction(fn)) fn = fn.parent
            return fn !== null && named(functionName(fn))
          }
          default:
            // Anything that is not an expression ends the search: a statement holds no name for the value.
            if (parent.type.endsWith("Statement") || parent.type.endsWith("Declaration") || parent.type === "Program") return false
        }
      }
      return false
    }

    /**
     * Whether a read of the number of batches stays one: tested for none or
     * some (which is true of entities too), used to index the batches, named
     * for what it is, or a test's own claim.
     */
    const isBatchUse = (read: ESTree.Node, depth = 0): boolean => {
      if (inBooleanPosition(context, read)) return true
      const top = withArithmetic(read)
      const bare = unwrap(top) === unwrap(read)
      const parent = top.parent
      if (parent === null) return false
      // `batches[batches.length - 1]`, `batches.at(batches.length - 1)`, `batches.slice(0, batches.length - 1)`
      if (goesToBatches(top)) return true
      if (parent.type === "BinaryExpression" && comparisons.has(parent.operator)) {
        const other = parent.left === top ? parent.right : parent.left
        const value = numberOf(other)
        const operator = parent.left === top ? parent.operator : swapped[parent.operator] ?? parent.operator
        // `=== 0`, `> 0`, `>= 1`, `< 1`: none, or some.
        if (bare && (value === 0 || (value === 1 && (operator === ">=" || operator === "<")))) return true
        // `k < batches.length`, `k === batches.length - 1`, `n === expectedBatches`
        if (mentionsBatchIndex(other) || namesBatches(other)) return true
      }
      if (parent.type === "VariableDeclarator" && parent.init === top && parent.id.type === "Identifier") {
        const variable = context.sourceCode.getDeclaredVariables(parent)[0]
        // `let k = batches.length - 1`
        if (isBatchIndex(variable)) return true
        // `const n = queries.x.each().length; if (n === 0) return`: never assigned again, and every read is one of these.
        const reads = variable === undefined || !bare || depth > 3 ? [] : variable.references.filter((reference) => reference.identifier !== parent.id)
        if (reads.length > 0 && reads.every((reference) => !reference.isWrite() && isBatchUse(reference.identifier, depth + 1))) return true
      }
      // `k = batches.length - 1`
      if (parent.type === "AssignmentExpression" && parent.right === top && parent.left.type === "Identifier" && isBatchIndex(variableOf(parent.left))) return true
      return isNamed(top)
    }

    /** Whether everything the code reads from a `const` holding the batches is their `length`. */
    const lengthOnly = (variable: Variable): boolean =>
      variable.references.every((reference) => {
        const identifier = reference.identifier
        const parent = identifier.parent
        // Its own declaration.
        if (reference.isWrite() && !reference.isRead()) return true
        if (parent?.type === "MemberExpression" && parent.object === identifier) return propertyName(parent) === "length"
        // `const { length } = batches`
        if (parent?.type !== "VariableDeclarator" || parent.init !== identifier || parent.id.type !== "ObjectPattern") return false
        const [only] = parent.id.properties
        return parent.id.properties.length === 1 && only?.type === "Property" && propertyKey(only) === "length"
      })

    /** Reads of a number of batches, judged once the whole file is known. */
    const reads: Array<{ readonly read: ESTree.Node; readonly source: ESTree.Node; readonly call: ESTree.CallExpression }> = []
    /** Queries whose batches a function picks one of (`queries.x.each()[0]`), by function and query. */
    const picked = new Set<string>()
    const ids = new Map<ESTree.Node, number>()
    const inFunction = (at: ESTree.Node, query: string): string => {
      let fn: ESTree.Node | null = at.parent
      while (fn !== null && !isFunction(fn)) fn = fn.parent
      if (fn !== null && !ids.has(fn)) ids.set(fn, ids.size)
      return `${fn === null ? -1 : ids.get(fn)}:${query}`
    }
    const queryOf = (call: ESTree.CallExpression): string => (call.callee.type === "MemberExpression" ? text(call.callee.object) : "queries.x")

    /**
     * Whether `read`, taken straight from `call`, is compared with a number
     * in a function that also picks one of that query's batches: a test for
     * one batch before working on it (`if (queries.x.each().length === 1) use(queries.x.each()[0])`).
     */
    const isBatchTest = (read: ESTree.Node, call: ESTree.CallExpression): boolean => {
      const parent = read.parent
      if (parent?.type !== "BinaryExpression" || !comparisons.has(parent.operator)) return false
      return numberOf(parent.left === read ? parent.right : parent.left) !== undefined && picked.has(inFunction(read, queryOf(call)))
    }

    /** Reports `read`, the number of batches of `source` (the `each()` call, or a `const` holding it), when it is not used as one. */
    const check = (read: ESTree.Node, source: ESTree.Node, call: ESTree.CallExpression): void => {
      const from = unwrap(source)
      // A `const` that is also looped over, indexed, or passed on holds batches the code works with: their number may be meant.
      const variable = from.type === "Identifier" ? variableOf(from) : undefined
      if (from.type !== "CallExpression" && (variable === undefined || !lengthOnly(variable))) return
      if (isBatchUse(read) || (from.type === "CallExpression" && isBatchTest(read, call))) return
      context.report({ node: read, messageId: "batchCount", data: { text: text(read), query: queryOf(call) } })
    }

    return {
      MemberExpression(node) {
        if (propertyName(node) !== "length") return
        const role = resolve(node)
        if (role?.role === "batchesLength") reads.push({ read: node, source: node.object, call: role.of.call })
      },
      CallExpression(node) {
        // `queries.x.each()[0]`, `queries.x.each().at(0)`
        if (node.callee.type !== "MemberExpression" || propertyName(node.callee) !== "each" || !batches.isEach(node)) return
        let top: ESTree.Node = node
        while (top.parent !== null && wrappers.has(top.parent.type)) top = top.parent
        const parent = top.parent
        if (parent?.type !== "MemberExpression" || parent.object !== top) return
        const name = propertyName(parent)
        if (name === "at" || (parent.computed && name === undefined)) picked.add(inFunction(node, queryOf(node)))
      },
      // `const { length } = queries.x.each()`, read later as `length`.
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || node.init === null || node.init === undefined) return
        for (const variable of context.sourceCode.getDeclaredVariables(node)) {
          const role = roleOfVariable(variable)
          if (role?.role !== "batchesLength") continue
          for (const reference of variable.references) {
            if (reference.isRead()) reads.push({ read: reference.identifier, source: node.init, call: role.of.call })
          }
        }
      },
      "Program:exit"() {
        for (const { read, source, call } of reads) check(read, source, call)
      }
    }
  }
})
