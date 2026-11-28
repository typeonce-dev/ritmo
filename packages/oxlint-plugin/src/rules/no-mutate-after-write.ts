import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl } from "../internal/ast.ts"
import { createSystemTracker, rootOf, unwrap } from "../internal/system.ts"

const mutatingMethods = new Set([
  "push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill",
  "set", "add", "delete", "clear"
])

const writeMethods = new Set(["set", "setRaw", "emit"])

/**
 * Once a value is handed to the world via `set`, `setRaw`, `emit`, or a
 * `Command.spawn` / `Command.insert` entry, the world owns it: mutating the
 * same object or array afterwards bypasses change detection and rollback (and
 * throws on a debug runtime, which freezes written values).
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Do not mutate a local object or array after passing it to set, setRaw, emit, or a spawn/insert command.",
      url: docsUrl("no-mutate-after-write")
    },
    messages: {
      mutatedAfterWrite:
        "`{{name}}` was handed to the world and then mutated in place: the world owns written values (a debug runtime freezes them, and in-place mutation bypasses change detection and rollback). Construct a new value instead of mutating `{{name}}`."
    },
    schema: []
  },
  create(context) {
    const { variableOf, systemOf } = createSystemTracker(context, true)
    // Maps variable -> earliest end-offset where it was handed to a world write.
    const handedAt = new Map<unknown, number>()
    const pendingMutations: Array<{ readonly variable: unknown; readonly name: string; readonly node: ESTree.Node }> = []

    const markHanded = (expr: ESTree.Node | undefined, endOffset: number): void => {
      if (expr === undefined || expr.type === "SpreadElement") return
      const node = unwrap(expr)
      if (node.type !== "Identifier") return
      const variable = variableOf(node)
      if (variable === undefined) return
      const prev = handedAt.get(variable)
      if (prev === undefined || endOffset < prev) handedAt.set(variable, endOffset)
    }

    const recordMutation = (target: ESTree.Node, reportNode: ESTree.Node): void => {
      if (systemOf(reportNode) === undefined) return
      // Only property/element mutations (e.g. `next.x = 99`, `next.push(1)`), not reassigning the variable itself (`next = newObj`).
      if (target.type !== "MemberExpression" && reportNode.type !== "CallExpression") return
      const root = rootOf(target)
      if (root.type !== "Identifier") return
      const variable = variableOf(root)
      if (variable === undefined) return
      pendingMutations.push({ variable, name: root.name, node: reportNode })
    }

    return {
      CallExpression(node) {
        if (systemOf(node) === undefined) return
        const method = calledMethod(node)
        if (method === undefined) return
        if (writeMethods.has(method) && node.callee.type === "MemberExpression") {
          // `data.pos.set(entity, next)` (2 args) or `resources.x.set(next)` / `events.x.emit(next)` (1 arg).
          const valueArg = method === "emit" ? node.arguments[0]
            : node.arguments.length >= 2 ? node.arguments[1]
            : node.arguments[0]
          markHanded(valueArg, node.range[1])
        } else if (method === "spawn" || method === "extend" || method === "insert") {
          for (const arg of node.arguments) {
            if (arg.type === "ArrayExpression" && arg.elements.length >= 2) {
              const second = arg.elements[1]
              if (second !== null && second !== undefined) markHanded(second, node.range[1])
            }
          }
        }
        if (mutatingMethods.has(method) && node.callee.type === "MemberExpression") {
          recordMutation(node.callee.object, node)
        }
      },
      AssignmentExpression(node) {
        if (node.left.type === "MemberExpression") {
          recordMutation(node.left, node)
        }
      },
      UpdateExpression(node) {
        if (node.argument.type === "MemberExpression") {
          recordMutation(node.argument, node)
        }
      },
      "Program:exit"() {
        for (const { variable, name, node } of pendingMutations) {
          const at = handedAt.get(variable)
          if (at !== undefined && node.range[0] > at) {
            context.report({ node, messageId: "mutatedAfterWrite", data: { name } })
          }
        }
      }
    }
  }
})
