import { defineRule } from "@oxlint/plugins"

import { calledMethod, docsUrl } from "../internal/ast.ts"
import { createSystemTracker } from "../internal/system.ts"

/**
 * `queries.x.rows()` allocates a row object per matching entity on every call.
 * Inside a per-tick `Game.System`, loop over batches from `queries.x.each()`
 * (or `queries.x.eachById(...)` when ascending entity id order matters)
 * instead, or move snapshot reads into a `Game.Inspector`.
 */
export default defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description: "Use queries.x.each() or eachById() inside a Game.System instead of queries.x.rows().",
      url: docsUrl("no-rows-in-system")
    },
    messages: {
      rowsInSystem:
        "`{{call}}()` allocates an object per matching entity every tick. Inside a `Game.System`, loop over batches from `{{slot}}.each()` instead (or `{{slot}}.eachById((batch, i) => ...)` when ascending entity id order matters), or move plain-row reads into a `Game.Inspector`."
    },
    schema: []
  },
  create(context) {
    // Only flag `Game.System`, never `Game.Inspector` (inspectors are meant to return plain rows).
    const { systemOf, contextPath } = createSystemTracker(context, false)

    return {
      CallExpression(node) {
        if (calledMethod(node) !== "rows" || node.arguments.length !== 0) return
        if (node.callee.type !== "MemberExpression") return
        if (systemOf(node) === undefined) return
        const path = contextPath(node.callee.object)
        if (path === undefined || path[0] !== "queries" || path.length !== 2) return
        const slot = context.sourceCode.getText(node.callee.object)
        context.report({
          node,
          messageId: "rowsInSystem",
          data: { call: context.sourceCode.getText(node.callee), slot }
        })
      }
    }
  }
})
