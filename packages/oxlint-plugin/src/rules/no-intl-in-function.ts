import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { docsUrl, globalPath } from "../internal/ast.ts"
import { isFunction } from "../internal/system.ts"

const intlConstructors = new Set([
  "Intl.NumberFormat",
  "Intl.DateTimeFormat",
  "Intl.Collator",
  "Intl.PluralRules",
  "Intl.ListFormat",
  "Intl.RelativeTimeFormat",
  "Intl.DisplayNames",
  "Intl.Segmenter",
  "Intl.DurationFormat"
])

const enclosingFunction = (node: ESTree.Node): ESTree.Node | undefined => {
  for (let current = node.parent; current; current = current.parent) {
    if (isFunction(current)) return current
  }
  return undefined
}

const insideReturn = (fn: ESTree.Node, outer: ESTree.Node): boolean => {
  for (let current = fn.parent; current && current !== outer; current = current.parent) {
    if (current.type === "CallExpression") return false
    if (current.type === "ReturnStatement") return true
  }
  return false
}

/**
 * Constructing an `Intl.*` formatter is expensive compared to calling `.format()`.
 * Create each formatter once at module level (or inside a one-time factory that
 * captures it for returned functions) rather than constructing and calling it
 * inside a message or render function.
 */
export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Construct Intl formatters once at module level instead of inside a function.",
      url: docsUrl("no-intl-in-function")
    },
    messages: {
      insideFunction:
        "`new {{name}}(...)` constructs an `Intl` formatter on every call. Make the formatter once at module level (`const formatter = new {{name}}(...)`) and call `.format(...)` inside the message function."
    },
    schema: []
  },
  create(context) {
    return {
      NewExpression(node) {
        const name = globalPath(context, node.callee)
        if (name === undefined || !intlConstructors.has(name)) return
        const fn = enclosingFunction(node)
        if (fn === undefined) return
        // Allow one-time locale factories: `const make = (loc) => { const fmt = new Intl.NumberFormat(loc); return (n) => fmt.format(n) }`
        // where the constructed formatter is stored in a variable and only referenced inside inner functions (not used directly in `fn`).
        const decl = node.parent
        if (decl?.type === "VariableDeclarator" && decl.init === node) {
          const vars = context.sourceCode.getDeclaredVariables(decl)
          const refs = vars.flatMap((v) => v.references.filter((r) => r.identifier !== decl.id))
          if (refs.length > 0 && refs.every((r) => {
            const refFn = enclosingFunction(r.identifier)
            return refFn !== undefined && refFn !== fn && insideReturn(refFn, fn)
          })) {
            return
          }
        }
        context.report({ node, messageId: "insideFunction", data: { name } })
      }
    }
  }
})
