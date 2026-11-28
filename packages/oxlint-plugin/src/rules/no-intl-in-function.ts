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

const isInsideFunction = (node: ESTree.Node): boolean => {
  for (let current = node.parent; current; current = current.parent) {
    if (isFunction(current)) return true
  }
  return false
}

/**
 * Constructing an `Intl.*` formatter is expensive compared to calling `.format()`.
 * Create each formatter once at module level rather than inside a message or
 * render function.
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
        if (!isInsideFunction(node)) return
        context.report({ node, messageId: "insideFunction", data: { name } })
      }
    }
  }
})
