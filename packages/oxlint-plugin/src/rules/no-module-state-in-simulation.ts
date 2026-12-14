import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl } from "../internal/ast.ts"
import { createSystemTracker, inside, rootOf } from "../internal/system.ts"

const mutatingMethods = new Set([
  "push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill",
  "set", "add", "delete", "clear"
])

/**
 * Simulation systems must never mutate module-level or closed-over variables:
 * module state survives `runtime.restore`, ignores `runtime.rewind` and failed
 * system rollback, and is shared across every runtime instance.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Do not mutate module-level or closed-over variables inside a Game.System or Game.Inspector.",
      url: docsUrl("no-module-state-in-simulation")
    },
    messages: {
      mutated:
        "`{{name}}` is declared outside this system and mutated inside it: module or closed-over state survives `Snapshot.restore`, ignores rollback/rewind, and is shared across runtimes. Move saved state to a component or resource, unsaved per-system state to `local`, and read `Checkpoint.rewindable`'s `.current` fresh each run."
    },
    schema: []
  },
  create(context) {
    const { variableOf, systemOf } = createSystemTracker(context, true)

    const checkTarget = (target: ESTree.Node, reportNode: ESTree.Node, allowImport = false): void => {
      const system = systemOf(reportNode)
      if (system === undefined) return
      const root = rootOf(target)
      if (root.type !== "Identifier") return
      const variable = variableOf(root)
      const def = variable?.defs[0]
      if (def === undefined || inside(def.node, system)) return
      if (allowImport && def.type === "ImportBinding") return
      context.report({ node: reportNode, messageId: "mutated", data: { name: root.name } })
    }

    return {
      AssignmentExpression(node) {
        checkTarget(node.left, node)
      },
      UpdateExpression(node) {
        checkTarget(node.argument, node)
      },
      CallExpression(node) {
        const method = calledMethod(node)
        if (method === undefined || !mutatingMethods.has(method) || node.callee.type !== "MemberExpression") return
        checkTarget(node.callee.object, node, true)
      }
    }
  }
})
