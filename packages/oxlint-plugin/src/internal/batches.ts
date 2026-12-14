import type { Context, ESTree, Variable } from "@oxlint/plugins"

import { propertyKey, propertyName } from "./ast.ts"
import { createSystemTracker, inside, isFunction, unwrap } from "./system.ts"

/**
 * One batch of a query's `each()`. Two roles are the same batch when their
 * `id` is the same node: the `for...of` or callback that binds it, or the
 * expression that picks it (`batches[k]`), which is a batch of its own every
 * time it is written (`picked`), since nothing says which batch `k` names.
 */
export interface Batch {
  readonly role: "batch"
  readonly id: ESTree.Node
  readonly picked: boolean
}

/** The batches of one `each()` call. */
export interface BatchList {
  readonly role: "batches"
  readonly call: ESTree.CallExpression
}

/** What an expression is, when the file shows it comes from a query's `each()`. */
export type Role =
  | BatchList
  | Batch
  /** `batch.count`: the live rows of one batch. */
  | { readonly role: "count"; readonly batch: Batch }
  /** A column of one batch (`batch.hp`), or a struct field of one (`batch.position.x`). */
  | { readonly role: "column"; readonly batch: Batch }
  /** `queries.x.each().length`: how many batches there are. */
  | { readonly role: "batchesLength"; readonly of: BatchList }
  /** `column.length`: the capacity of the chunk, not its live rows. */
  | { readonly role: "columnLength"; readonly batch: Batch }
  /** `batches.entries()`, and one `[index, batch]` of it. */
  | { readonly role: "entries" }
  | { readonly role: "entry"; readonly id: ESTree.Node }
  /**
   * The index of a batch: a callback's second parameter, or the first of an
   * `entries()` pair. `of` is the `id` of the batch bound beside it.
   */
  | { readonly role: "batchIndex"; readonly of: ESTree.Node }

/** `for (let i = start; i < bound; i++)`, or its twin counting down. */
export interface IndexLoop {
  readonly statement: ESTree.ForStatement
  readonly variable: Variable
  readonly name: string
  readonly direction: "up" | "down"
  readonly start: ESTree.Node
  readonly operator: string
  readonly bound: ESTree.Node
  /**
   * The batch whose `count` bounds the index, when one does: the bound going
   * up (`i < count`, `i <= count`), the start going down (`i = count - 1`, or
   * `i = count`, which is `whole`).
   */
  readonly count: { readonly batch: Batch; readonly node: ESTree.Node; readonly whole: boolean } | undefined
}

export interface Batches {
  /** Whether the file can hold a query's `each()` at all: every other answer is `undefined` when it cannot. */
  readonly active: boolean
  /** The variable an identifier reads or writes, when a declaration in the file binds it. */
  readonly variableOf: (node: ESTree.Node) => Variable | undefined
  /** Whether `node` is `queries.x.each()` of a system's context. */
  readonly isEach: (node: ESTree.Node) => boolean
  /** Whether `node` is `queries.x.eachById(...)` of a system's context. */
  readonly isEachById: (node: ESTree.Node) => boolean
  /** The name of the query a method is called on: `enemies` for `queries.enemies.each()` and `queries.enemies.count()`, however `queries` was taken apart. */
  readonly queryOf: (call: ESTree.CallExpression) => string | undefined
  /** What an expression is: the batches, one batch, its count, a column. */
  readonly resolve: (expression: ESTree.Node | null | undefined) => Role | undefined
  /** What a variable holds. Only a `const`, and a parameter nothing assigns, hold one thing. */
  readonly roleOfVariable: (variable: Variable | null | undefined) => Role | undefined
  /** A `for` statement read as a loop over an index, when it is one. */
  readonly loopOf: (statement: ESTree.ForStatement) => IndexLoop | undefined
}

/** Array methods whose callback takes one batch, then its index. */
const callbacks = new Set(["map", "forEach", "filter", "find", "findLast", "findIndex", "findLastIndex", "some", "every", "flatMap"])
/** Array methods whose callback takes the value so far first. */
const reducers = new Set(["reduce", "reduceRight"])

/** The value of a number literal. */
export const numberOf = (raw: ESTree.Node): number | undefined => {
  const node = unwrap(raw)
  return node.type === "Literal" && typeof node.value === "number" ? node.value : undefined
}

const inactive: Batches = {
  active: false,
  variableOf: () => undefined,
  isEach: () => false,
  isEachById: () => false,
  queryOf: () => undefined,
  resolve: () => undefined,
  roleOfVariable: () => undefined,
  loopOf: () => undefined
}

const analyses = new WeakMap<ESTree.Program, Batches>()

/**
 * The file's batches, shared by every rule that asks: which expressions are
 * the batches of `queries.x.each()`, one batch, its `count`, or one of its
 * columns. Every rule about batches takes what an `each()` call is from here
 * (`isEach`), so no two of them disagree on which calls are a query's.
 * `no-kept-query-values` takes only that: it follows a batch through what
 * this analysis does not (a `let`, `filter`, `slice`, a returned value), so
 * it keeps its own tracking from the `each()` call on. The other rules read
 * the batch, its count, and its columns from here too.
 *
 * A receiver is a query only as `queries.<name>` (or a query destructured
 * from `queries`), where `queries` is a function's parameter, a part of one,
 * or a name the file does not declare. A `queries` the file declares itself
 * (`const queries = db.prepare()`, an import), `this.each()`, and every other
 * receiver (`grid.each()`, `$(sel).each()`) is never one.
 *
 * Nothing is computed until a rule asks, and a variable's role is computed
 * once, from its one definition.
 */
export const batchesOf = (context: Context): Batches => {
  const program = context.sourceCode.ast
  const known = analyses.get(program)
  if (known !== undefined) return known
  // No `each` or `eachById` in the text, no batches: most files stop here.
  const made = /\beach(?:ById)?\b/.test(context.sourceCode.text) ? analyse(context) : inactive
  analyses.set(program, made)
  return made
}

const analyse = (context: Context): Batches => {
  const { contextPath } = createSystemTracker(context, true)
  const roles = new Map<Variable, Role | undefined>()
  const eachCalls = new WeakMap<ESTree.Node, boolean>()
  const eachByIdCalls = new WeakMap<ESTree.Node, boolean>()

  let resolved: Map<ESTree.Node, Variable> | undefined
  const variableOf = (node: ESTree.Node): Variable | undefined => {
    if (resolved === undefined) {
      resolved = new Map()
      for (const scope of context.sourceCode.scopeManager.scopes) {
        for (const reference of scope.references) if (reference.resolved !== null) resolved.set(reference.identifier, reference.resolved)
      }
    }
    return resolved.get(node)
  }

  /**
   * Whether the name a path starts from can be a system's context: a
   * parameter, a name nothing in the file declares, or a `const` taken from
   * one of those.
   */
  const fromContext = (raw: ESTree.Node, depth = 0): boolean => {
    let node = unwrap(raw)
    while (node.type === "MemberExpression") node = unwrap(node.object)
    if (node.type !== "Identifier" || depth > 8) return false
    const variable = variableOf(node)
    if (variable === undefined || variable.defs.length === 0) return true
    const [definition] = variable.defs
    if (variable.defs.length !== 1 || definition === undefined) return false
    if (definition.type === "Parameter") return true
    if (definition.type !== "Variable" || definition.node.type !== "VariableDeclarator") return false
    if (definition.parent?.type !== "VariableDeclaration" || definition.parent.kind !== "const") return false
    const init = definition.node.init
    return init !== null && init !== undefined && fromContext(init, depth + 1)
  }

  const queryOf = (call: ESTree.CallExpression): string | undefined => {
    if (call.callee.type !== "MemberExpression") return undefined
    const path = contextPath(call.callee.object)
    return path !== undefined && path.length === 2 && path[0] === "queries" && fromContext(call.callee.object) ? path[1] : undefined
  }

  const isEach = (raw: ESTree.Node): boolean => {
    const node = unwrap(raw)
    if (node.type !== "CallExpression" || node.arguments.length !== 0 || node.callee.type !== "MemberExpression") return false
    if (propertyName(node.callee) !== "each") return false
    const cached = eachCalls.get(node)
    if (cached !== undefined) return cached
    const path = contextPath(node.callee.object)
    const found = path !== undefined && path.length === 2 && path[0] === "queries" && fromContext(node.callee.object)
    eachCalls.set(node, found)
    return found
  }

  const isEachById = (raw: ESTree.Node): boolean => {
    const node = unwrap(raw)
    if (node.type !== "CallExpression" || node.arguments.length !== 1 || node.callee.type !== "MemberExpression") return false
    if (propertyName(node.callee) !== "eachById") return false
    const cached = eachByIdCalls.get(node)
    if (cached !== undefined) return cached
    const path = contextPath(node.callee.object)
    const found = path !== undefined && path.length === 2 && path[0] === "queries" && fromContext(node.callee.object)
    eachByIdCalls.set(node, found)
    return found
  }

  /** The role of the static property `name` of a value. */
  const member = (object: Role | undefined, name: string | undefined): Role | undefined => {
    if (object === undefined || name === undefined) return undefined
    if (object.role === "batches") return name === "length" ? { role: "batchesLength", of: object } : undefined
    if (object.role === "batch") return name === "count" ? { role: "count", batch: object } : { role: "column", batch: object }
    if (object.role === "column") return name === "length" ? { role: "columnLength", batch: object.batch } : { role: "column", batch: object.batch }
    return undefined
  }

  const resolve = (expression: ESTree.Node | null | undefined): Role | undefined => {
    if (expression === null || expression === undefined) return undefined
    const node = unwrap(expression)
    if (node.type === "Identifier") return roleOfVariable(variableOf(node))
    if (node.type === "MemberExpression") {
      const object = resolve(node.object)
      if (object === undefined) return undefined
      const name = propertyName(node)
      if (name !== undefined) return member(object, name)
      // `batches[k]`
      return node.computed && object.role === "batches" ? { role: "batch", id: node, picked: true } : undefined
    }
    if (node.type !== "CallExpression") return undefined
    if (node.callee.type !== "MemberExpression") return undefined
    if (isEach(node)) return { role: "batches", call: node }
    const method = propertyName(node.callee)
    if (method !== "at" && method !== "entries") return undefined
    if (resolve(node.callee.object)?.role !== "batches") return undefined
    if (method === "at") return { role: "batch", id: node, picked: true }
    return node.arguments.length === 0 ? { role: "entries" } : undefined
  }

  /** The role of `binding`, a name in `pattern`, when the pattern takes a value of `role` apart. */
  const descend = (role: Role | undefined, pattern: ESTree.Node, binding: ESTree.Node): Role | undefined => {
    if (role === undefined) return undefined
    if (pattern === binding) return role
    if (pattern.type === "AssignmentPattern") return descend(role, pattern.left, binding)
    if (pattern.type === "ObjectPattern") {
      for (const property of pattern.properties) {
        if (property.type === "RestElement" || !inside(binding, property.value)) continue
        return descend(member(role, propertyKey(property)), property.value, binding)
      }
      return undefined
    }
    if (pattern.type !== "ArrayPattern") return undefined
    for (const [index, element] of pattern.elements.entries()) {
      if (element === null || element.type === "RestElement" || !inside(binding, element)) continue
      // `const [first] = queries.x.each()`
      if (role.role === "batches") return descend({ role: "batch", id: element, picked: true }, element, binding)
      // `for (const [k, batch] of batches.entries())`
      if (role.role !== "entry") return undefined
      const part: Role | undefined = index === 0 ? { role: "batchIndex", of: role.id } : index === 1 ? { role: "batch", id: role.id, picked: false } : undefined
      return descend(part, element, binding)
    }
    return undefined
  }

  const compute = (variable: Variable): Role | undefined => {
    const [definition] = variable.defs
    if (variable.defs.length !== 1 || definition === undefined) return undefined
    if (definition.type === "Variable") {
      const declarator = definition.node
      const declaration = definition.parent
      // Only a `const` keeps the one value it was given.
      if (declarator.type !== "VariableDeclarator" || declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") return undefined
      if (declarator.init !== null && declarator.init !== undefined) return descend(resolve(declarator.init), declarator.id, definition.name)
      const loop = declaration.parent
      if (loop?.type !== "ForOfStatement" || loop.left !== declaration || loop.await) return undefined
      const source = resolve(loop.right)
      if (source?.role === "batches") return descend({ role: "batch", id: loop, picked: false }, declarator.id, definition.name)
      if (source?.role === "entries") return descend({ role: "entry", id: loop }, declarator.id, definition.name)
      return undefined
    }
    // `queries.x.eachById((batch, i) => ...)` and `batches.forEach((batch, k) => ...)`
    const fn = definition.node
    if (definition.type !== "Parameter" || !isFunction(fn)) return undefined
    const call = fn.parent
    if (call?.type !== "CallExpression" || call.callee.type !== "MemberExpression" || call.arguments[0] !== fn) return undefined
    if (isEachById(call)) {
      if (variable.references.some((reference) => reference.isWrite())) return undefined
      const index = fn.params.findIndex((param) => inside(definition.name, param))
      const param = fn.params[index]
      if (param === undefined || param.type === "RestElement") return undefined
      return index === 0 ? descend({ role: "batch", id: fn, picked: false }, param, definition.name) : undefined
    }
    const method = propertyName(call.callee) ?? ""
    const first = reducers.has(method) ? 1 : callbacks.has(method) ? 0 : undefined
    if (first === undefined || resolve(call.callee.object)?.role !== "batches") return undefined
    if (variable.references.some((reference) => reference.isWrite())) return undefined
    const index = fn.params.findIndex((param) => inside(definition.name, param))
    const param = fn.params[index]
    if (param === undefined || param.type === "RestElement") return undefined
    if (index === first) return descend({ role: "batch", id: fn, picked: false }, param, definition.name)
    return index === first + 1 ? descend({ role: "batchIndex", of: fn }, param, definition.name) : undefined
  }

  const roleOfVariable = (variable: Variable | null | undefined): Role | undefined => {
    if (variable === undefined || variable === null) return undefined
    if (roles.has(variable)) return roles.get(variable)
    // `const a = b, b = a` is nothing.
    roles.set(variable, undefined)
    const role = compute(variable)
    roles.set(variable, role)
    return role
  }

  /** The step a `for` statement's update gives `name`: 1, -1, or neither. */
  const stepOf = (update: ESTree.Node | null, name: string): number | undefined => {
    if (update === null) return undefined
    if (update.type === "UpdateExpression" && update.argument.type === "Identifier" && update.argument.name === name) return update.operator === "++" ? 1 : -1
    if (update.type !== "AssignmentExpression" || update.left.type !== "Identifier" || update.left.name !== name || numberOf(update.right) !== 1) return undefined
    return update.operator === "+=" ? 1 : update.operator === "-=" ? -1 : undefined
  }

  const countOf = (direction: "up" | "down", start: ESTree.Node, bound: ESTree.Node): IndexLoop["count"] => {
    if (direction === "up") {
      const role = resolve(bound)
      return role?.role === "count" ? { batch: role.batch, node: bound, whole: true } : undefined
    }
    const from = unwrap(start)
    const whole = resolve(from)
    if (whole?.role === "count") return { batch: whole.batch, node: from, whole: true }
    if (from.type !== "BinaryExpression" || from.operator !== "-" || numberOf(from.right) !== 1) return undefined
    const role = resolve(from.left)
    return role?.role === "count" ? { batch: role.batch, node: from.left, whole: false } : undefined
  }

  const loopOf = (statement: ESTree.ForStatement): IndexLoop | undefined => {
    const { init, test, update } = statement
    if (init?.type !== "VariableDeclaration" || init.declarations.length !== 1) return undefined
    const declarator = init.declarations[0]
    if (declarator === undefined || declarator.id.type !== "Identifier" || declarator.init === null || declarator.init === undefined) return undefined
    const name = declarator.id.name
    if (test?.type !== "BinaryExpression" || test.left.type !== "Identifier" || test.left.name !== name) return undefined
    const step = stepOf(update, name)
    const direction = step === 1 && (test.operator === "<" || test.operator === "<=") ? "up"
      : step === -1 && (test.operator === ">" || test.operator === ">=") ? "down"
      : undefined
    const variable = context.sourceCode.getDeclaredVariables(declarator)[0]
    if (direction === undefined || variable === undefined) return undefined
    const start = declarator.init
    return { statement, variable, name, direction, start, operator: test.operator, bound: test.right, count: countOf(direction, start, test.right) }
  }

  return { active: true, variableOf, isEach, isEachById, queryOf, resolve, roleOfVariable, loopOf }
}
