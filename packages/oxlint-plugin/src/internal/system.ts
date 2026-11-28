import type { Context, ESTree } from "@oxlint/plugins"

import { calledMethod, constValue, propertyKey, propertyName, receiverName } from "./ast.ts"

/** Unwraps expressions that pass a value through unchanged: `x!`, `(x)`, `x as T`, `a?.b`. */
export const unwrap = (node: ESTree.Node): ESTree.Node => {
  let current = node
  while (
    current.type === "TSNonNullExpression" || current.type === "ParenthesizedExpression" ||
    current.type === "TSAsExpression" || current.type === "TSSatisfiesExpression" || current.type === "ChainExpression"
  ) current = current.expression
  return current
}

/** The root identifier/expression of a member chain: `local` in `local.cache.targets`. */
export const rootOf = (node: ESTree.Node): ESTree.Node => {
  let current = unwrap(node)
  while (current.type === "MemberExpression") current = unwrap(current.object)
  return current
}

export const isFunction = (node: ESTree.Node | null | undefined): node is ESTree.ArrowFunctionExpression | ESTree.Function =>
  node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression" || node?.type === "FunctionDeclaration"

export const inside = (node: ESTree.Node, outer: ESTree.Node): boolean =>
  node.range[0] >= outer.range[0] && node.range[1] <= outer.range[1]

/** Whether `call` is `Game.System(...)` / `System(...)` (and optionally `Game.Inspector(...)` / `Inspector(...)`). */
export const isSystemCall = (call: ESTree.Node | null | undefined, includeInspector = true): call is ESTree.CallExpression => {
  if (call?.type !== "CallExpression") return false
  const method = calledMethod(call) ?? (call.callee.type === "Identifier" ? call.callee.name : undefined)
  return method === "System" || (includeInspector && method === "Inspector")
}

const runtimeNamePattern = /runtime$/i

const isMakeCall = (node: ESTree.Node | undefined): boolean => {
  if (node === undefined) return false
  const current = unwrap(node)
  return current.type === "CallExpression" && calledMethod(current) === "make" &&
    current.callee.type === "MemberExpression" && receiverName(current.callee.object) === "Runtime"
}

/** Whether `node` looks like a Ritmo `Runtime` receiver (`runtime`, `made.value` from `Runtime.make`, etc.). */
export const isRuntimeReceiver = (context: Context, node: ESTree.Node, seen = new Set<ESTree.Node>()): boolean => {
  const current = unwrap(node)
  if (seen.has(current)) return false
  seen.add(current)
  const name = receiverName(current)
  if (name !== undefined && runtimeNamePattern.test(name)) return true
  if (current.type === "MemberExpression" && propertyName(current) === "value") {
    const obj = unwrap(current.object)
    if (isMakeCall(obj)) return true
    const init = constValue(context, obj)
    if (isMakeCall(init)) return true
  }
  if (current.type === "Identifier") {
    const init = constValue(context, current)
    if (init !== undefined) return isRuntimeReceiver(context, init, seen)
  }
  return false
}

/** Creates per-file helpers for locating `Game.System` / `Game.Inspector` callbacks and resolving their context paths. */
export const createSystemTracker = (context: Context, includeInspector = true) => {
  const variableOf = (node: ESTree.Node) =>
    context.sourceCode.getScope(node).references.find((reference) => reference.identifier === node)?.resolved ?? undefined

  let named: Set<ESTree.Node> | undefined
  const namedSystems = (): Set<ESTree.Node> => {
    if (named !== undefined) return named
    named = new Set()
    for (const scope of context.sourceCode.scopeManager.scopes) {
      for (const reference of scope.references) {
        const call = reference.identifier.parent
        if (!isSystemCall(call, includeInspector) || !call.arguments.some((argument) => argument === reference.identifier)) continue
        for (const definition of reference.resolved?.defs ?? []) {
          if (definition.type === "FunctionName") named.add(definition.node)
          if (definition.type === "Variable" && definition.node.type === "VariableDeclarator" && isFunction(definition.node.init)) named.add(definition.node.init)
        }
      }
    }
    return named
  }

  const isSystem = (fn: ESTree.Node): boolean =>
    isFunction(fn) && ((isSystemCall(fn.parent, includeInspector) && fn.parent.arguments.some((argument) => argument === fn)) || namedSystems().has(fn))

  const systemOf = (node: ESTree.Node): ESTree.Node | undefined => {
    for (let current = node.parent; current; current = current.parent) if (isSystem(current)) return current
    return undefined
  }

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

  const fallbackRoots = new Set(["queries", "local", "removed", "despawned", "events", "resources", "services", "commands", "machines", "nextMachines"])

  const contextPath = (expression: ESTree.Node): ReadonlyArray<string> | undefined => {
    const node = unwrap(expression)
    if (node.type === "MemberExpression") {
      const name = propertyName(node)
      const object = name === undefined ? undefined : contextPath(node.object)
      return object === undefined || name === undefined ? undefined : [...object, name]
    }
    if (node.type !== "Identifier") return undefined
    const fallback = fallbackRoots.has(node.name) ? [node.name] : undefined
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

  return { variableOf, isSystem, systemOf, contextPath }
}
