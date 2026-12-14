import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl, globalPath, propertyKey, propertyName } from "../internal/ast.ts"
import { batchesOf } from "../internal/batches.ts"

type Kind = "batches" | "batch" | "column"
type ReportKind = "batch" | "column"

/** Array methods whose callback's first parameter is one batch of the array they are called on. */
const callbacks = new Set(["map", "forEach", "filter", "find", "findLast", "some", "every", "flatMap"])
/** Array methods that return one batch of the array they are called on. */
const pickOne = new Set(["find", "findLast", "at"])
/** Array methods that return an array of batches from the array they are called on. */
const pickMany = new Set(["filter", "slice", "toSorted", "toReversed"])
/** Array methods that return what their callback returns, for each batch. */
const maps = new Set(["map", "flatMap"])
/** Collection methods that keep their argument. */
const keeps = new Set(["push", "unshift", "add", "set"])

/** Unwraps what passes a value through unchanged: `x!`, `(x)`, `x as T`, `a?.b`. */
const unwrap = (node: ESTree.Node): ESTree.Node => {
  let current = node
  while (
    current.type === "TSNonNullExpression" || current.type === "ParenthesizedExpression" ||
    current.type === "TSAsExpression" || current.type === "TSSatisfiesExpression" || current.type === "ChainExpression"
  ) current = current.expression
  return current
}

/** The root of a member chain: `local` in `local.cache.targets`. */
const rootOf = (node: ESTree.Node): ESTree.Node => {
  let current = unwrap(node)
  while (current.type === "MemberExpression") current = unwrap(current.object)
  return current
}

const isFunction = (node: ESTree.Node | null | undefined): node is ESTree.ArrowFunctionExpression | ESTree.Function =>
  node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression" || node?.type === "FunctionDeclaration"

/** Whether `call` is `Game.System(...)` or `Game.Inspector(...)`. */
const isSystemCall = (call: ESTree.Node | null | undefined): call is ESTree.CallExpression => {
  if (call?.type !== "CallExpression") return false
  const method = calledMethod(call)
  return method === "System" || method === "Inspector"
}

/** The expressions a function returns: its expression body, or the `return`s of its body's own statements. */
const returnedBy = (fn: ESTree.Node): ReadonlyArray<ESTree.Node> => {
  if (!isFunction(fn) || fn.body === null) return []
  if (fn.body.type !== "BlockStatement") return [fn.body]
  const found: Array<ESTree.Node> = []
  const visit = (statement: ESTree.Node | null | undefined): void => {
    if (statement === null || statement === undefined) return
    if (statement.type === "ReturnStatement" && statement.argument !== null) found.push(statement.argument)
    if (statement.type === "BlockStatement") statement.body.forEach(visit)
    if (statement.type === "IfStatement") {
      visit(statement.consequent)
      visit(statement.alternate)
    }
  }
  fn.body.body.forEach(visit)
  return found
}

const inside = (node: ESTree.Node, outer: ESTree.Node): boolean => node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1]

/**
 * A batch from `queries.x.each()` and its columns (`entities`, component
 * columns, struct field columns) are views of live chunk storage for one run.
 * Kept in `local` state or in a variable outside the system, a batch throws
 * when a later run reads a column from it, or gives the chunk as it is by
 * then; a column throws nothing, and reads and writes whatever is stored in
 * those rows by then. Keep entity ids (`entities[i]`) or handles, individual
 * values (`col[i]`), or detached plain values from `Query.rows(queries.x)`.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Keep entity ids or plain values past a run, not batches or columns from queries.x.each().",
      url: docsUrl("no-kept-query-values")
    },
    messages: {
      batch:
        "`{{name}}` is a batch from `queries.x.each()`, kept past the run: it is a view of one storage chunk for that run, so a later run that reads a column from it gets an error (`used after the run that handed it out`) or the chunk as it is by then, holding other entities or none. Keep entity ids (`entities[i]`) or handles (`Game.Entity.handle(...)`) and resolve with `queries.x.get(...)`, or keep plain values from `Query.rows(queries.x)`.",
      column:
        "`{{name}}` is a column from `queries.x.each()`, kept past the run: it is the chunk's own storage, so a later run reads and writes through it whatever is stored in those rows by then (another entity's values, or a removed entity's old ones), and nothing throws. Read `queries.x.each()` again in each run, keep individual values (`col[i]`), or keep plain values from `Query.rows(queries.x)`."
    },
    schema: []
  },
  create(context) {
    const kinds = new Map<unknown, Kind>()
    /** `queries.x.each()` and `queries.x.eachById(...)` of a system's context, as every rule about batches reads them: `grid.each()` is the game's own. */
    const { isEach, isEachById } = batchesOf(context)
    const text = (node: ESTree.Node): string => context.sourceCode.getText(node)

    const variableOf = (node: ESTree.Node) =>
      context.sourceCode.getScope(node).references.find((reference) => reference.identifier === node)?.resolved ?? undefined

    /** Functions declared apart and passed to `Game.System(...)` by name (`Game.System(name, spec, run)`). */
    let named: Set<ESTree.Node> | undefined
    const namedSystems = (): Set<ESTree.Node> => {
      if (named !== undefined) return named
      named = new Set()
      for (const scope of context.sourceCode.scopeManager.scopes) {
        for (const reference of scope.references) {
          const call = reference.identifier.parent
          if (!isSystemCall(call) || !call.arguments.some((argument) => argument === reference.identifier)) continue
          for (const definition of reference.resolved?.defs ?? []) {
            if (definition.type === "FunctionName") named.add(definition.node)
            if (definition.type === "Variable" && definition.node.type === "VariableDeclarator" && isFunction(definition.node.init)) named.add(definition.node.init)
          }
        }
      }
      return named
    }

    /** Whether `fn` is a system's or an inspector's run: passed to `Game.System(...)` inline or by name. */
    const isSystem = (fn: ESTree.Node): boolean =>
      isFunction(fn) && ((isSystemCall(fn.parent) && fn.parent.arguments.some((argument) => argument === fn)) || namedSystems().has(fn))

    /** The system function that holds `node`, if any. */
    const systemOf = (node: ESTree.Node): ESTree.Node | undefined => {
      for (let current = node.parent; current; current = current.parent) if (isSystem(current)) return current
      return undefined
    }

    /** The keys from the top of a destructuring `pattern` down to `binding` in it (`["queries", "x"]` for `x` in `{ queries: { x } }`). */
    const keysTo = (binding: ESTree.Node, pattern: ESTree.Node): ReadonlyArray<string> | undefined => {
      const keys: Array<string> = []
      let current = binding
      while (current !== pattern) {
        const parent = current.parent
        if (parent === null) return undefined
        if (parent.type === "AssignmentPattern" && parent.left === current) {
          current = parent
          continue
        }
        if (parent.type !== "Property" || parent.value !== current || parent.parent.type !== "ObjectPattern") return undefined
        const key = propertyKey(parent)
        if (key === undefined) return undefined
        keys.unshift(key)
        current = parent.parent
      }
      return keys
    }

    /**
     * The part of the system's context an expression reads, as keys
     * (`["queries", "x"]` for `queries.x`, `q.x` after `({ queries: q })`,
     * `x` after `({ queries: { x } })`, and `ctx.queries.x`), when it reads
     * one. A name `queries` or `local` that resolves to nothing else is read
     * as that part.
     */
    const contextPath = (expression: ESTree.Node): ReadonlyArray<string> | undefined => {
      const node = unwrap(expression)
      if (node.type === "MemberExpression") {
        const name = propertyName(node)
        const object = name === undefined ? undefined : contextPath(node.object)
        return object === undefined || name === undefined ? undefined : [...object, name]
      }
      if (node.type !== "Identifier") return undefined
      const fallback = node.name === "queries" || node.name === "local" ? [node.name] : undefined
      const definition = variableOf(node)?.defs[0]
      if (definition === undefined) return fallback
      if (definition.type === "Parameter" && isSystem(definition.node)) {
        const param = (definition.node as ESTree.ArrowFunctionExpression | ESTree.Function).params[0]
        return param === undefined ? fallback : keysTo(definition.name, param) ?? fallback
      }
      if (definition.type === "Variable" && definition.node.type === "VariableDeclarator" && definition.node.init !== null && definition.node.init !== undefined) {
        const keys = keysTo(definition.name, definition.node.id)
        const from = keys === undefined ? undefined : contextPath(definition.node.init)
        return from === undefined || keys === undefined ? fallback : [...from, ...keys]
      }
      return fallback
    }

    /** Marks the variables `declaration` declares under `names` (a declarator, a function's parameters). */
    const markNames = (declaration: ESTree.Node, names: ReadonlyArray<string>, kind: Kind): void => {
      if (names.length === 0) return
      for (const variable of context.sourceCode.getDeclaredVariables(declaration)) {
        if (names.includes(variable.name)) kinds.set(variable, kind)
      }
    }

    /** Marks every binding introduced by `pattern` according to the `kind` of value being bound to it. */
    const markPattern = (declaration: ESTree.Node, pattern: ESTree.Node, kind: Kind): void => {
      if (pattern.type === "Identifier") {
        markNames(declaration, [pattern.name], kind)
        return
      }
      if (pattern.type === "AssignmentPattern") {
        markPattern(declaration, pattern.left, kind)
        return
      }
      if (pattern.type === "RestElement") {
        markPattern(declaration, pattern.argument, kind)
        return
      }
      if (pattern.type === "ArrayPattern") {
        if (kind !== "batches") return
        for (const element of pattern.elements) {
          if (element === null) continue
          if (element.type === "RestElement") markPattern(declaration, element.argument, "batches")
          else markPattern(declaration, element, "batch")
        }
        return
      }
      if (pattern.type === "ObjectPattern") {
        if (kind === "batch") {
          for (const property of pattern.properties) {
            if (property.type === "RestElement") {
              markPattern(declaration, property.argument, "batch")
              continue
            }
            if (propertyKey(property) === "count") continue
            markPattern(declaration, property.value, "column")
          }
          return
        }
        if (kind === "column") {
          for (const property of pattern.properties) {
            if (property.type === "RestElement") {
              markPattern(declaration, property.argument, "column")
              continue
            }
            if (propertyKey(property) === "length") continue
            markPattern(declaration, property.value, "column")
          }
        }
      }
    }

    /** Marks the `index`th parameter of a callback over batches. */
    const markCallback = (callback: ESTree.Node | undefined, index: number, kind: Kind): void => {
      if (callback === undefined || !isFunction(callback)) return
      const param = callback.params[index]
      if (param !== undefined) markPattern(callback, param, kind)
    }

    /** What a callback over batches returns: a batch, column, or plain value. */
    const returnKind = (callback: ESTree.Node | undefined): Kind | undefined => {
      if (callback === undefined) return undefined
      for (const returned of returnedBy(callback)) {
        const found = keptIn(returned)
        if (found) return found.kind
      }
      return undefined
    }

    /** What a value is, when it is plainly one of the run's batches or columns. */
    const kindOf = (expression: ESTree.Node): Kind | undefined => {
      const node = unwrap(expression)
      if (isEach(node)) return "batches"
      if (node.type === "Identifier") return kinds.get(variableOf(node))
      if (node.type === "MemberExpression") {
        const objectKind = kindOf(node.object)
        if (objectKind === undefined) return undefined
        if (node.computed) {
          if (objectKind === "batches") return "batch"
          if (objectKind === "batch") return propertyName(node) === "count" ? undefined : "column"
          // `entities[i]`, `position[i]`, `px[i]`: a single entity id or value.
          return undefined
        }
        const prop = propertyName(node)
        if (objectKind === "batches") return undefined
        if (objectKind === "batch") return prop === "count" ? undefined : "column"
        return prop === "length" ? undefined : "column"
      }
      if (node.type === "CallExpression" && node.callee.type === "MemberExpression") {
        const method = calledMethod(node) ?? ""
        // `Array.from(queries.x.each())`, or what its map returns.
        if (globalPath(context, node.callee) === "Array.from") {
          const [source, map] = node.arguments
          if (source === undefined || source.type === "SpreadElement" || kindOf(source) !== "batches") return undefined
          if (map === undefined) return "batches"
          markCallback(map, 0, "batch")
          return returnKind(map)
        }
        if (kindOf(node.callee.object) !== "batches") return undefined
        if (pickOne.has(method)) return "batch"
        if (pickMany.has(method)) return "batches"
        // `.map((batch) => batch)`: whatever the callback returns for each batch.
        if (maps.has(method)) {
          markCallback(node.arguments[0], 0, "batch")
          return returnKind(node.arguments[0])
        }
        // `.reduce((best, batch) => ...)`: what the callback returns, or the initial value.
        if (method === "reduce" || method === "reduceRight") {
          const [reducer, initial] = node.arguments
          markCallback(reducer, 1, "batch")
          return returnKind(reducer) ?? (initial === undefined || initial.type === "SpreadElement" ? undefined : kindOf(initial))
        }
        return undefined
      }
      if (node.type === "LogicalExpression") return kindOf(node.left) ?? kindOf(node.right)
      if (node.type === "ConditionalExpression") return kindOf(node.consequent) ?? kindOf(node.alternate)
      return undefined
    }

    /** The batch or column a kept value holds: itself, a field or element of a literal, or what a closure captures. */
    const keptIn = (expression: ESTree.Node): { readonly node: ESTree.Node; readonly kind: Kind } | undefined => {
      const node = unwrap(expression)
      const kind = kindOf(node)
      if (kind !== undefined) return { node, kind }
      if (node.type === "ObjectExpression") {
        for (const property of node.properties) {
          const found = property.type === "Property" ? keptIn(property.value) : keptIn(property.argument)
          if (found) return found
        }
      }
      if (node.type === "ArrayExpression") {
        for (const element of node.elements) {
          const found = element === null ? undefined : keptIn(element.type === "SpreadElement" ? element.argument : element)
          if (found) return found
        }
      }
      if (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") {
        for (const scope of context.sourceCode.scopeManager.scopes) {
          if (scope.block !== node) continue
          for (const reference of scope.through) {
            const captured = kinds.get(reference.resolved)
            if (captured !== undefined) return { node: reference.identifier, kind: captured }
          }
        }
      }
      return undefined
    }

    const report = (found: { readonly node: ESTree.Node; readonly kind: Kind }): void => {
      const messageId: ReportKind = found.kind === "column" ? "column" : "batch"
      context.report({ node: found.node, messageId, data: { name: text(found.node) } })
    }

    /** Whether an expression is the system's `local` state (`whole`), or a part of it (`local.x`, `targets` after `const { targets } = local`). */
    const isLocal = (node: ESTree.Node, whole = false): boolean => {
      // `local.byId[key]` has no static path: its object `local.byId` does.
      for (let current = unwrap(node), depth = 0; ; current = unwrap(current.object), depth += 1) {
        const path = contextPath(current)
        if (path !== undefined) return path[0] === "local" && (whole || path.length + depth >= 2)
        if (current.type !== "MemberExpression") return false
      }
    }

    /** Whether writing to `target` keeps the value past the run: `local` state, or a variable outside the system. */
    const outlivesRun = (target: ESTree.Node, at: ESTree.Node): boolean => {
      if (isLocal(target)) return true
      const root = rootOf(target)
      if (root.type !== "Identifier") return false
      const system = systemOf(at)
      const variable = variableOf(root)
      const declared = variable?.defs[0]?.node
      return system !== undefined && declared !== undefined && !inside(declared, system)
    }

    return {
      VariableDeclarator(node) {
        if (node.init === null || node.init === undefined) return
        // `const [first] = queries.x.each()`, `const { position } = batch`, `const { x } = position`
        const kind = kindOf(node.init)
        if (kind !== undefined) markPattern(node, node.id, kind)
      },
      ForOfStatement(node) {
        if (kindOf(node.right) === "batches" && node.left.type === "VariableDeclaration") {
          for (const declaration of node.left.declarations) markPattern(declaration, declaration.id, "batch")
        }
      },
      CallExpression(node) {
        // `Object.assign(local, { target: batch })`
        if (globalPath(context, node.callee) === "Object.assign") {
          const [target, ...sources] = node.arguments
          if (target === undefined || target.type === "SpreadElement" || !(isLocal(target, true) || outlivesRun(target, node))) return
          for (const source of sources) {
            const found = source.type === "SpreadElement" ? undefined : keptIn(source)
            if (found) report(found)
          }
          return
        }
        const method = calledMethod(node)
        if (method === undefined || node.callee.type !== "MemberExpression") return
        // `queries.x.eachById((batch, i) => ...)`
        if (isEachById(node)) {
          markCallback(node.arguments[0], 0, "batch")
          return
        }
        // `queries.x.each().map((batch) => ...)`
        if (callbacks.has(method) && kindOf(node.callee.object) === "batches") {
          markCallback(node.arguments[0], 0, "batch")
          return
        }
        if ((method === "reduce" || method === "reduceRight") && kindOf(node.callee.object) === "batches") {
          markCallback(node.arguments[0], 1, "batch")
          return
        }
        // `local.targets.push(batch)`, `local.byId.set(id, position)`
        if (keeps.has(method) && outlivesRun(node.callee.object, node)) {
          for (const argument of node.arguments) {
            const found = argument.type === "SpreadElement" ? undefined : keptIn(argument)
            if (found) report(found)
          }
        }
      },
      AssignmentExpression(node) {
        if (!outlivesRun(node.left, node)) return
        const found = keptIn(node.right)
        if (found) report(found)
      }
    }
  }
})
