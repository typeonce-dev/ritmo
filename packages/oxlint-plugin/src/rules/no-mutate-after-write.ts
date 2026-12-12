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
    const { variableOf, systemOf, contextPath } = createSystemTracker(context, true)
    // Maps variable -> list of intervals [handedEnd, nextReassignStart] where the variable holds a world-owned value.
    const events = new Map<unknown, Array<{ readonly kind: "hand" | "reassign"; readonly at: number }>>()
    const pendingMutations: Array<{ readonly variable: unknown; readonly name: string; readonly node: ESTree.Node }> = []
    const batchVars = new Set<unknown>()
    const columnVars = new Set<unknown>()

    const isEachCall = (node: ESTree.Node): boolean => {
      const expr = unwrap(node)
      if (expr.type !== "CallExpression" || calledMethod(expr) !== "each" || expr.callee.type !== "MemberExpression") return false
      const path = contextPath(expr.callee.object)
      return path !== undefined && path[0] === "queries" && path.length >= 2
    }

    const recordBinding = (id: ESTree.Node | null | undefined, target: Set<unknown>): void => {
      if (id === null || id === undefined) return
      if (id.type === "Identifier") {
        const variable = variableOf(id)
        if (variable !== undefined) target.add(variable)
      }
    }

    const pushEvent = (variable: unknown, kind: "hand" | "reassign", at: number): void => {
      let list = events.get(variable)
      if (list === undefined) {
        list = []
        events.set(variable, list)
      }
      list.push({ kind, at })
    }

    const markHanded = (expr: ESTree.Node | undefined, endOffset: number): void => {
      if (expr === undefined || expr.type === "SpreadElement") return
      const node = unwrap(expr)
      if (node.type !== "Identifier") return
      const variable = variableOf(node)
      if (variable === undefined) return
      pushEvent(variable, "hand", endOffset)
    }

    const isWorldWriteReceiver = (receiver: ESTree.Node): boolean => {
      const path = contextPath(receiver)
      if (path !== undefined) {
        const head = path[0]
        if (head === "resources" || head === "events") return path.length >= 2
        if (head === "queries") return path.length >= 4 && path[2] === "data"
      }
      // Match objects returned by `queries.x.get(id)` / `single()`: `match.data.pos.set(next)`
      const expr = unwrap(receiver)
      if (expr.type === "MemberExpression") {
        const parent = unwrap(expr.object)
        if (parent.type === "MemberExpression" && !parent.computed && parent.property.type === "Identifier" && parent.property.name === "data") {
          return true
        }
      }
      return false
    }

    const isColumnIndexedWrite = (target: ESTree.MemberExpression): boolean => {
      if (!target.computed) return false
      const obj = unwrap(target.object)
      if (obj.type === "Identifier") {
        const variable = variableOf(obj)
        return variable !== undefined && columnVars.has(variable)
      }
      if (obj.type === "MemberExpression" && !obj.computed) {
        const base = unwrap(obj.object)
        if (base.type === "Identifier") {
          const variable = variableOf(base)
          return variable !== undefined && (batchVars.has(variable) || columnVars.has(variable))
        }
      }
      return false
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
      ForOfStatement(node) {
        if (systemOf(node) === undefined || !isEachCall(node.right)) return
        const left = node.left
        const pattern = left.type === "VariableDeclaration" ? left.declarations[0]?.id : left
        if (pattern === undefined) return
        if (pattern.type === "Identifier") {
          recordBinding(pattern, batchVars)
        } else if (pattern.type === "ObjectPattern") {
          for (const prop of pattern.properties) {
            if (prop.type === "Property") recordBinding(prop.value, columnVars)
          }
        }
      },
      VariableDeclarator(node) {
        if (systemOf(node) === undefined || node.init === null || node.init === undefined) return
        const init = unwrap(node.init)
        if (init.type === "MemberExpression" && !init.computed) {
          const base = unwrap(init.object)
          if (base.type === "Identifier") {
            const variable = variableOf(base)
            if (variable !== undefined && batchVars.has(variable)) recordBinding(node.id, columnVars)
          }
        } else if (init.type === "Identifier" && node.id.type === "ObjectPattern") {
          const variable = variableOf(init)
          if (variable !== undefined && batchVars.has(variable)) {
            for (const prop of node.id.properties) {
              if (prop.type === "Property") recordBinding(prop.value, columnVars)
            }
          }
        }
      },
      CallExpression(node) {
        if (systemOf(node) === undefined) return
        const method = calledMethod(node)
        if (method === undefined) return
        if (writeMethods.has(method) && node.callee.type === "MemberExpression" && isWorldWriteReceiver(node.callee.object)) {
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
        if (mutatingMethods.has(method) && node.callee.type === "MemberExpression" && !isWorldWriteReceiver(node.callee.object)) {
          recordMutation(node.callee.object, node)
        }
      },
      AssignmentExpression(node) {
        if (systemOf(node) === undefined) return
        if (node.left.type === "Identifier") {
          const variable = variableOf(node.left)
          if (variable !== undefined) pushEvent(variable, "reassign", node.range[1])
          return
        }
        if (node.left.type === "MemberExpression") {
          if (isColumnIndexedWrite(node.left)) {
            markHanded(node.right, node.range[1])
            return
          }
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
          const list = events.get(variable)
          if (list === undefined) continue
          const sorted = list.slice().sort((a, b) => a.at - b.at)
          let handed = false
          for (const ev of sorted) {
            if (ev.at >= node.range[0]) break
            handed = ev.kind === "hand"
          }
          if (handed) {
            context.report({ node, messageId: "mutatedAfterWrite", data: { name } })
          }
        }
      }
    }
  }
})
