import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl, globalPath, receiverName } from "../internal/ast.ts"
import { isRuntimeReceiver, unwrap } from "../internal/system.ts"

const objectWalkers = new Set(["Object.values", "Object.keys", "Object.entries"])
const sessionNamePattern = /(?:session|syncTest)$/i

/**
 * Keyboard, pointer, and controls snapshots group their fields (`{ actions,
 * vectors, used, ... }`). Walking the top-level object with `Object.values`,
 * `Object.keys`, or `Object.entries` walks the groups instead of actions.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Do not walk an input snapshot with Object.values, Object.keys, or Object.entries; read snapshot.actions or snapshot.used.",
      url: docsUrl("no-object-values-on-input-snapshot")
    },
    messages: {
      walked:
        "`{{call}}({{arg}})` walks the top-level groups of an input snapshot (`{ actions, vectors, used, ... }`), not its actions. Read `{{arg}}.actions` to inspect actions, or `{{arg}}.used` to check whether the player used the device."
    },
    schema: []
  },
  create(context) {
    const inputSnapshots = new Set<unknown>()

    const variableOf = (node: ESTree.Node) =>
      context.sourceCode.getScope(node).references.find((reference) => reference.identifier === node)?.resolved ?? undefined

    const isInputSnapshotCall = (expr: ESTree.Node): boolean => {
      const node = unwrap(expr)
      if (node.type !== "CallExpression" || calledMethod(node) !== "snapshot" || node.arguments.length !== 0) return false
      if (node.callee.type !== "MemberExpression") return false
      if (isRuntimeReceiver(context, node.callee.object)) return false
      const name = receiverName(node.callee.object)
      if (name !== undefined && sessionNamePattern.test(name)) return false
      return true
    }

    const isInputSnapshotExpr = (expr: ESTree.Node): boolean => {
      const node = unwrap(expr)
      if (isInputSnapshotCall(node)) return true
      if (node.type === "Identifier") {
        const variable = variableOf(node)
        if (variable !== undefined && inputSnapshots.has(variable)) return true
      }
      return false
    }

    return {
      VariableDeclarator(node) {
        if (node.init === null || node.init === undefined) return
        if (node.id.type !== "Identifier" || !isInputSnapshotCall(node.init)) return
        for (const variable of context.sourceCode.getDeclaredVariables(node)) inputSnapshots.add(variable)
      },
      AssignmentExpression(node) {
        if (node.left.type !== "Identifier" || !isInputSnapshotCall(node.right)) return
        const variable = variableOf(node.left)
        if (variable !== undefined) inputSnapshots.add(variable)
      },
      CallExpression(node) {
        const call = globalPath(context, node.callee)
        if (call === undefined || !objectWalkers.has(call)) return
        const first = node.arguments[0]
        if (first === undefined || first.type === "SpreadElement") return
        if (!isInputSnapshotExpr(first)) return
        context.report({
          node,
          messageId: "walked",
          data: { call, arg: context.sourceCode.getText(first) }
        })
      }
    }
  }
})
