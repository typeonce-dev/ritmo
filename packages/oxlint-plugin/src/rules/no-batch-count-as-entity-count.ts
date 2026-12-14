import { defineRule } from "@oxlint/plugins"
import type { Context, ESTree, Variable } from "@oxlint/plugins"

import { docsUrl, globalPath, propertyKey, propertyName, stringValue } from "../internal/ast.ts"
import { batchesOf, numberOf } from "../internal/batches.ts"
import { isFunction, unwrap } from "../internal/system.ts"

const comparisons = new Set(["<", "<=", ">", ">=", "===", "!==", "==", "!="])
const arithmetic = new Set(["+", "-", "*", "/", "%", "**", "|", "&", "^", "<<", ">>", ">>>"])
const wrappers = new Set(["TSNonNullExpression", "ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "ChainExpression"])
const tests = new Set(["IfStatement", "WhileStatement", "DoWhileStatement", "ForStatement", "ConditionalExpression"])
/** The same comparison with its sides swapped: `1 <= n` is `n >= 1`. */
const swapped: { readonly [operator: string]: string } = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" }
/** What a value is part of, as far as a name beside it can say what the value is. */
const statements = new Set(["ExpressionStatement", "ReturnStatement", "ThrowStatement", "VariableDeclarator", "PropertyDefinition"])
/** Functions of `node:assert` that no other library is known to export under the same name. */
const assertions = new Set(["strictEqual", "deepEqual", "deepStrictEqual", "notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual"])
const assertModule = /^(node:)?assert(\/strict)?$/

/** Whether a name says the value counts batches: `batchCount`, `enemyChunks`, `"enemy-batches"`. */
const named = (name: unknown): boolean => typeof name === "string" && /batch|chunk/i.test(name)

/** Whether `node` ends what a value is part of: a statement, a declaration, or the file. */
const isBoundary = (node: ESTree.Node): boolean =>
  node.type.endsWith("Statement") || node.type.endsWith("Declaration") || node.type === "SwitchCase" || node.type === "Program"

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

/**
 * The expression `top` is handed to, when that one is still a number made
 * from it: a call it is an argument of (`Math.floor(n / 2)`), or the `?:`,
 * `??`, or `||` that chooses it.
 */
const throughMath = (top: ESTree.Node): ESTree.Node | undefined => {
  const parent = top.parent
  if (parent === null) return undefined
  if (parent.type === "CallExpression") return parent.arguments.some((argument) => argument === top) ? parent : undefined
  if (parent.type === "ConditionalExpression") return parent.test === top ? undefined : parent
  return parent.type === "LogicalExpression" ? parent : undefined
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

/** The functions around `node`, innermost first, then the file. */
const scopesAround = (node: ESTree.Node): ReadonlyArray<ESTree.Node> => {
  const found: Array<ESTree.Node> = []
  for (let current = node.parent; current !== null; current = current.parent) {
    if (isFunction(current) || current.type === "Program") found.push(current)
  }
  return found
}

/**
 * `queries.x.each()` returns one batch per set of components (archetype),
 * split every 4096 entities, so its `length` is the number of batches: 0 for
 * no entity, 1 for three with the same components, 2 for five thousand. Read
 * as the number of entities it is right in a small test and wrong in the game.
 * `queries.x.count()` is the number of entities.
 *
 * The rule reports only what nothing marks as a number of batches: a name
 * with `batch` or `chunk` anywhere in the statement, `count()` of the same
 * query beside it, a function that works with the batches themselves, and
 * index math on them all leave it silent.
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
        "`{{text}}` is the number of batches, not of entities: `each()` returns one batch per set of components (archetype), split every 4096 entities, so three matching entities with the same components give 1 and five thousand give 2. Use `{{query}}.count()` for how many entities match, or add up `count` over the batches. If the number of batches is what this needs, keep it in a `const` named for it (`batchCount`)."
    },
    schema: []
  },
  create(context) {
    const batches = batchesOf(context)
    if (!batches.active) return {}
    const { resolve, roleOfVariable, variableOf, queryOf } = batches
    const text = (node: ESTree.Node): string => context.sourceCode.getText(node)

    /** Reads of a number of batches, judged once the whole file is known. */
    const reads: Array<{ readonly read: ESTree.Node; readonly source: ESTree.Node; readonly call: ESTree.CallExpression }> = []
    /** Every `each()` of a query: its own text names nothing but the query. */
    const eachCalls: Array<ESTree.Node> = []
    /** Where the code works with a query's batches themselves: loops over them, picks one, takes them apart, hands them on. */
    const sites: Array<{ readonly node: ESTree.Node; readonly query: string }> = []
    /** Every `queries.x.count()`: code that calls it beside the number of batches tells the two apart. */
    const countCalls: Array<{ readonly node: ESTree.Node; readonly query: string }> = []
    /** What the code indexes the batches with, when it is not a variable: `local.cursor` of `batches[local.cursor]`. */
    const indexTexts = new Set<string>()
    /** Variables that start from a property: `k` of `let k = local.next`, which makes `local.next` an index when `k` is one. */
    const seeded: Array<{ readonly variable: Variable; readonly from: string }> = []

    /** Whether `top` is handed to the batches themselves: `batches[top]`, `batches.at(top)`, `batches.slice(0, top)`. */
    const goesToBatches = (top: ESTree.Node): boolean => {
      const parent = top.parent
      if (parent?.type === "MemberExpression") return parent.computed && parent.property === top && resolve(parent.object)?.role === "batches"
      return parent?.type === "CallExpression" && parent.arguments.some((argument) => argument === top) &&
        parent.callee.type === "MemberExpression" && resolve(parent.callee.object)?.role === "batches"
    }

    /** Whether a number made from `node` indexes the batches: `batches[node - 1]`, `batches.at(Math.floor(node / 2))`. */
    const indexesBatches = (node: ESTree.Node): boolean => {
      for (let top: ESTree.Node | undefined = withArithmetic(node); top !== undefined;) {
        if (goesToBatches(top)) return true
        const next = throughMath(top)
        top = next === undefined ? undefined : withArithmetic(next)
      }
      return false
    }

    /** Whether the variable indexes the batches somewhere: `batches[k]`, `batches.at(k + 1)`, a callback's index, the index of `entries()`. */
    const isBatchIndex = (variable: Variable | undefined): boolean =>
      variable !== undefined &&
      (roleOfVariable(variable)?.role === "batchIndex" || variable.references.some((reference) => indexesBatches(reference.identifier)))

    const mentionsBatchIndex = (node: ESTree.Node): boolean => identifiersOf(node).some((identifier) => isBatchIndex(variableOf(identifier)))

    /**
     * Whether `region` holds something the code indexes the batches with: a
     * variable (`k / batches.length` for the `k` of `batches[k]`), or a
     * property (`local.cursor = (local.cursor + 1) % batches.length`, then
     * `batches[local.cursor]`).
     */
    const holdsBatchIndex = (region: ESTree.Node): boolean => {
      const within = (node: ESTree.Node): boolean => node.range[0] >= region.range[0] && node.range[1] <= region.range[1]
      const source = text(region)
      for (const index of indexTexts) if (source.includes(index)) return true
      if (seeded.some(({ variable, from }) => source.includes(from) && isBatchIndex(variable))) return true
      return context.sourceCode.scopeManager.scopes.some((scope) =>
        scope.references.some((reference) => reference.resolved !== null && within(reference.identifier) && isBatchIndex(reference.resolved)))
    }

    /**
     * Whether a number made from `read` indexes the batches, there or through
     * the variable it is kept in: `batches[n - 1]`, `const mid = Math.floor(n / 2)`
     * then `batches[mid]`, `k = n - 1` then `batches.at(k)`.
     */
    const reachesBatches = (read: ESTree.Node): boolean => {
      for (let top: ESTree.Node | undefined = withArithmetic(read); top !== undefined;) {
        if (goesToBatches(top)) return true
        const parent = top.parent
        if (parent?.type === "VariableDeclarator" && parent.init === top && parent.id.type === "Identifier") {
          return isBatchIndex(context.sourceCode.getDeclaredVariables(parent)[0])
        }
        if (parent?.type === "AssignmentExpression" && parent.right === top && parent.left.type === "Identifier") return isBatchIndex(variableOf(parent.left))
        const next = throughMath(top)
        top = next === undefined ? undefined : withArithmetic(next)
      }
      return false
    }

    /**
     * Whether the function `read` is in works with the batches of `query`
     * themselves, there, in a function inside it, or in one around it.
     */
    const worksWithBatches = (read: ESTree.Node, query: string | undefined): boolean => {
      if (query === undefined) return false
      const around = scopesAround(read)
      const own = around[0]
      return sites.some((site) => {
        if (site.query !== query) return false
        const theirs = scopesAround(site.node)
        const inner = theirs[0]
        if (inner === own) return true
        // The file is not a function: code at its top says nothing about a function, nor a function about it.
        return (own !== undefined && own.type !== "Program" && theirs.includes(own)) || (inner !== undefined && inner.type !== "Program" && around.includes(inner))
      })
    }

    /** Whether `raw` is the length of something, or a variable that starts from one: `pool.length`, `k` of `let k = pool.length`. */
    const isLength = (raw: ESTree.Node): boolean => {
      const node = unwrap(raw)
      if (node.type === "MemberExpression") return propertyName(node) === "length"
      const definition = node.type === "Identifier" ? variableOf(node)?.defs[0] : undefined
      const init = definition?.type === "Variable" && definition.node.type === "VariableDeclarator" ? definition.node.init : undefined
      return init !== undefined && init !== null && unwrap(init).type === "MemberExpression" && isLength(init)
    }

    /** Whether `top` is the size of an array: `new Float64Array(top)`, `Array(top)`, `Array.from({ length: top })`, `pool.length = top`. */
    const sizesArray = (top: ESTree.Node): boolean => {
      const parent = top.parent
      if (parent === null) return false
      if (parent.type === "AssignmentExpression") {
        return parent.operator === "=" && parent.right === top && parent.left.type === "MemberExpression" && propertyName(parent.left) === "length"
      }
      if ((parent.type === "NewExpression" || parent.type === "CallExpression") && parent.arguments[0] === top) {
        const callee = unwrap(parent.callee)
        return callee.type === "Identifier" && /^([A-Z]\w*)?Array$/.test(callee.name)
      }
      if (parent.type !== "Property" || parent.value !== top || propertyKey(parent) !== "length" || parent.parent.type !== "ObjectExpression") return false
      const call = parent.parent.parent
      return call.type === "CallExpression" && call.arguments[0] === parent.parent && call.callee.type === "MemberExpression" && propertyName(call.callee) === "from"
    }

    /** The statement `node` is part of, or the condition it is in: where a name beside it says what it is. */
    const regionOf = (node: ESTree.Node): ESTree.Node => {
      let current = node
      for (let parent = current.parent; parent !== null; current = parent, parent = parent.parent) {
        if (statements.has(parent.type)) return parent
        if (isBoundary(parent)) return current
      }
      return current
    }

    /**
     * Whether a name, a property, or a string in `region` has `batch` or
     * `chunk` in it. An `each()` call, another read of the number of batches,
     * and the query's own name say nothing: `queries.chunks.each().length` is
     * still the number of batches of a query named `chunks`.
     */
    const mentionsBatches = (region: ESTree.Node, query: string | undefined): boolean => {
      const within = (node: ESTree.Node): boolean => node.range[0] >= region.range[0] && node.range[1] <= region.range[1]
      // `queries.x.count() / queries.x.each().length`: code that counts the entities beside it knows this is another number.
      if (countCalls.some((call) => call.query === query && within(call.node))) return true
      const silent = [...eachCalls, ...reads.map(({ read }) => read)].filter(within)
      return context.sourceCode.getTokens(region).some((token) =>
        token.value !== query && named(token.value) && !silent.some((node) => token.range[0] >= node.range[0] && token.range[1] <= node.range[1]))
    }

    /**
     * Whether a function around `node` is named for batches: by its own name
     * (`function chunkStats()`), by a string beside it in the call it is
     * handed to (`Game.Inspector("Debug/Batches", spec, () => ...)`,
     * `it("splits into two chunks", () => ...)`), or by the `const` that call
     * is kept in.
     */
    const inNamedFunction = (node: ESTree.Node): boolean => {
      for (let fn = node.parent; fn !== null; fn = fn.parent) {
        if (!isFunction(fn)) continue
        if (named(functionName(fn))) return true
        const call = fn.parent
        if (call?.type !== "CallExpression" || !call.arguments.some((argument) => argument === fn)) continue
        const says = call.arguments.some((argument) =>
          named(stringValue(argument)) || (argument.type === "TemplateLiteral" && argument.quasis.some((quasi) => named(quasi.value.raw))))
        if (says) return true
        const holder = call.parent
        if (holder?.type === "VariableDeclarator" && holder.init === call && holder.id.type === "Identifier" && named(holder.id.name)) return true
      }
      return false
    }

    /** Whether `top` is handed to a function of this file whose parameter there is named for batches: `makeScratch(n)` for `(batchCount) => ...`. */
    const toNamedParameter = (top: ESTree.Node): boolean => {
      const call = top.parent
      if (call?.type !== "CallExpression" && call?.type !== "NewExpression") return false
      const index = call.arguments.findIndex((argument) => argument === top)
      const callee = unwrap(call.callee)
      if (index < 0 || callee.type !== "Identifier") return false
      const variable = variableOf(callee)
      const definition = variable?.defs.length === 1 ? variable.defs[0] : undefined
      const fn = definition?.type === "FunctionName" ? definition.node
        : definition?.type === "Variable" && definition.node.type === "VariableDeclarator" ? definition.node.init
        : undefined
      if (!isFunction(fn)) return false
      // A `this` parameter is a type, not an argument.
      const params = fn.params.filter((param) => !(param.type === "Identifier" && param.name === "this"))
      const param = params[index]
      const binding = param?.type === "AssignmentPattern" ? param.left : param
      return binding?.type === "Identifier" && named(binding.name)
    }

    /** Whether `callee` is a test's assertion: `expect(...)`, `assert.equal`, `strictEqual` of `node:assert`. */
    const isAssertion = (callee: ESTree.Node): boolean => {
      const names: Array<string | undefined> = []
      let root = unwrap(callee)
      while (root.type === "MemberExpression" || root.type === "CallExpression") {
        if (root.type === "MemberExpression") names.push(propertyName(root))
        root = unwrap(root.type === "MemberExpression" ? root.object : root.callee)
      }
      if (root.type !== "Identifier") return false
      // `expect(n).toBe(2)`, `assert.equal(n, 2)`, `t.assert.strictEqual(n, 2)`
      if (root.name === "expect" || root.name === "assert" || names.includes("expect") || names.includes("assert")) return true
      const variable = variableOf(root)
      const definition = variable?.defs[0]
      const imported = definition?.type === "ImportBinding" && definition.parent?.type === "ImportDeclaration" ? definition.parent.source.value : undefined
      // `import { ok } from "node:assert"`, `import * as check from "node:assert/strict"`
      if (typeof imported === "string" && assertModule.test(imported)) return true
      // `strictEqual(n, 2)`, `check.deepStrictEqual(n, 2)`: a name the file imports or does not declare.
      const called = names[0] ?? root.name
      const own = names.length === 0 && definition !== undefined && definition.type !== "ImportBinding"
      return assertions.has(called) && !own
    }

    /** Whether `read` is an argument of a test's assertion, which fails by itself when the number is wrong. */
    const isClaim = (read: ESTree.Node): boolean => {
      for (let current = read, parent = read.parent; parent !== null; current = parent, parent = parent.parent) {
        if (isBoundary(parent) || isFunction(parent)) return false
        if (parent.type === "CallExpression" && parent.arguments.some((argument) => argument === current) && isAssertion(parent.callee)) return true
      }
      return false
    }

    /**
     * The variable a number made from `read` is kept in (`const n = read`,
     * `const mid = Math.floor(read / 2)`), and whether it is `read` itself.
     */
    const keptIn = (read: ESTree.Node): { readonly declarator: ESTree.VariableDeclarator; readonly exact: boolean } | undefined => {
      const bare = withArithmetic(read)
      for (let top: ESTree.Node | undefined = bare; top !== undefined;) {
        const parent = top.parent
        if (parent?.type === "VariableDeclarator" && parent.init === top && parent.id.type === "Identifier") {
          return { declarator: parent, exact: top === bare && unwrap(bare) === unwrap(read) }
        }
        const next = throughMath(top)
        top = next === undefined ? undefined : withArithmetic(next)
      }
      return undefined
    }

    /**
     * Whether a read of the number of batches stays one: tested for none or
     * some (which is true of entities too), part of index math on the
     * batches, compared or used as a size in a function that works with
     * those batches, named for what it is, or a test's own claim. A number
     * `derived` from it (`n - 1`, `Math.ceil(n / 4)`) is not a test for none
     * or some any more.
     */
    const isBatchUse = (read: ESTree.Node, query: string | undefined, depth = 0, derived = false): boolean => {
      if (!derived && inBooleanPosition(context, read)) return true
      // `batches[batches.length - 1]`, `batches.at(Math.floor(batches.length / 2))`, `let k = batches.length - 1`
      if (reachesBatches(read)) return true
      const top = withArithmetic(read)
      const bare = unwrap(top) === unwrap(read)
      const parent = top.parent
      if (parent === null) return false
      if (parent.type === "BinaryExpression" && comparisons.has(parent.operator)) {
        const other = parent.left === top ? parent.right : parent.left
        const value = numberOf(other)
        const operator = parent.left === top ? parent.operator : swapped[parent.operator] ?? parent.operator
        // `=== 0`, `> 0`, `>= 1`, `< 1`: none, or some.
        if (bare && !derived && (value === 0 || (value === 1 && (operator === ">=" || operator === "<")))) return true
        // `k < batches.length`, `k === batches.length - 1`
        if (mentionsBatchIndex(other)) return true
        // `if (queries.x.each().length === 1) { const [only] = queries.x.each() }`, `while (pool.length < queries.x.each().length)`
        // before a loop over the batches: a test for one batch, and a pool with a slot for each.
        if ((value !== undefined || isLength(other)) && worksWithBatches(read, query)) return true
      }
      // `switch (queries.x.each().length) { case 1: ... }` next to the code that takes the batches.
      if (parent.type === "SwitchStatement" && parent.discriminant === top && worksWithBatches(read, query)) return true
      // `new Uint32Array(queries.x.each().length + 1)` next to a loop over the batches: one slot for each.
      if (sizesArray(top) && worksWithBatches(read, query)) return true
      // `const n = queries.x.each().length; if (n === 0) return`: never assigned again, and every read is one of these.
      const kept = depth < 4 ? keptIn(read) : undefined
      if (kept !== undefined) {
        const variable = context.sourceCode.getDeclaredVariables(kept.declarator)[0]
        const uses = variable?.references.filter((reference) => reference.identifier !== kept.declarator.id) ?? []
        if (uses.length > 0 && uses.every((reference) => !reference.isWrite() && isBatchUse(reference.identifier, query, depth + 1, derived || !kept.exact))) return true
      }
      // `const { length: batchCount } = queries.x.each()`
      if (read.type === "Identifier" && named(read.name)) return true
      const region = regionOf(read)
      return mentionsBatches(region, query) || holdsBatchIndex(region) || inNamedFunction(read) || toNamedParameter(top) || isClaim(read)
    }

    /** Whether a `const` declared with `pattern` takes only `length`: `const { length } = batches`. */
    const takesLength = (pattern: ESTree.Node): boolean => {
      if (pattern.type !== "ObjectPattern") return false
      const [only] = pattern.properties
      return pattern.properties.length === 1 && only?.type === "Property" && propertyKey(only) === "length"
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
        return parent?.type === "VariableDeclarator" && parent.init === identifier && takesLength(parent.id)
      })

    /**
     * Records where the batches `expression` holds are worked with: anything
     * but a read of their `length`. A `const` that only holds them is
     * followed to where it is used.
     */
    const noteUses = (expression: ESTree.Node, query: string, depth = 0): void => {
      let top = expression
      while (top.parent !== null && wrappers.has(top.parent.type)) top = top.parent
      const parent = top.parent
      if (parent === null) return
      if (parent.type === "MemberExpression" && parent.object === top && propertyName(parent) === "length") return
      if (parent.type === "VariableDeclarator" && parent.init === top) {
        if (takesLength(parent.id)) return
        const variable = parent.id.type === "Identifier" ? context.sourceCode.getDeclaredVariables(parent)[0] : undefined
        if (variable !== undefined && depth < 4 && roleOfVariable(variable)?.role === "batches") {
          for (const reference of variable.references) {
            if (reference.identifier !== parent.id) noteUses(reference.identifier, query, depth + 1)
          }
          return
        }
      }
      sites.push({ node: expression, query })
    }

    /** Reports `read`, the number of batches of `source` (the `each()` call, or a `const` holding it), when it is not used as one. */
    const check = (read: ESTree.Node, source: ESTree.Node, call: ESTree.CallExpression): void => {
      const from = unwrap(source)
      // A `const` that is also looped over, indexed, or passed on holds batches the code works with: their number may be meant.
      const variable = from.type === "Identifier" ? variableOf(from) : undefined
      if (from.type !== "CallExpression" && (variable === undefined || !lengthOnly(variable))) return
      if (isBatchUse(read, queryOf(call))) return
      const query = call.callee.type === "MemberExpression" ? text(call.callee.object) : "queries.x"
      context.report({ node: read, messageId: "batchCount", data: { text: text(read), query } })
    }

    return {
      MemberExpression(node) {
        // `batches[local.cursor]`
        if (node.computed && unwrap(node.property).type === "MemberExpression" && resolve(node.object)?.role === "batches") indexTexts.add(text(unwrap(node.property)))
        if (propertyName(node) !== "length") return
        const role = resolve(node)
        if (role?.role === "batchesLength") reads.push({ read: node, source: node.object, call: role.of.call })
      },
      CallExpression(node) {
        if (node.callee.type !== "MemberExpression") return
        const method = propertyName(node.callee)
        // `batches.at(local.cursor)`
        const [first] = node.arguments
        if (method === "at" && first !== undefined && unwrap(first).type === "MemberExpression" && resolve(node.callee.object)?.role === "batches") indexTexts.add(text(unwrap(first)))
        if (node.arguments.length !== 0 || (method !== "each" && method !== "count")) return
        const query = queryOf(node)
        if (method === "count") {
          if (query !== undefined) countCalls.push({ node, query })
          return
        }
        if (!batches.isEach(node)) return
        eachCalls.push(node)
        if (query !== undefined) noteUses(node, query)
      },
      VariableDeclarator(node) {
        if (node.init === null || node.init === undefined) return
        // `let k = local.next`
        if (node.id.type === "Identifier" && unwrap(node.init).type === "MemberExpression") {
          const variable = context.sourceCode.getDeclaredVariables(node)[0]
          if (variable !== undefined) seeded.push({ variable, from: text(unwrap(node.init)) })
        }
        // `const { length } = queries.x.each()`, read later as `length`.
        if (node.id.type !== "ObjectPattern") return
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
