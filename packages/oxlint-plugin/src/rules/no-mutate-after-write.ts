import { defineRule } from "@oxlint/plugins"
import type { ESTree, Variable } from "@oxlint/plugins"

import { calledMethod, docsUrl } from "../internal/ast.ts"
import { batchesOf } from "../internal/batches.ts"
import { createSystemTracker, isFunction, rootOf, unwrap } from "../internal/system.ts"

const mutatingMethods = new Set([
  "push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill",
  "set", "add", "delete", "clear"
])

const writeMethods = new Set(["set", "setRaw", "emit"])

const exits = new Set(["BreakStatement", "ReturnStatement", "ContinueStatement", "ThrowStatement"])

const isLoop = (node: ESTree.Node): boolean =>
  node.type === "ForStatement" || node.type === "ForOfStatement" || node.type === "ForInStatement" || node.type === "WhileStatement" || node.type === "DoWhileStatement"

const contains = (outer: ESTree.Node, node: ESTree.Node): boolean => outer.range[0] <= node.range[0] && outer.range[1] >= node.range[1]

/**
 * Whether the code at `mutation` never runs after the write at `hand` in one
 * pass, though it comes later in the file: they are in the two branches of
 * one `if` or `?:`, in two cases of a `switch` (the writing one ending in an
 * exit), or the block that writes ends in `return`, `throw`, or `continue`.
 *
 * Only for a variable declared inside every loop and function between the
 * two: one declared outside is the same object on the next pass or the next
 * run, where the mutation does come after the write.
 */
const neverAfter = (hand: ESTree.Node, mutation: ESTree.Node, declared: ESTree.Node | undefined): boolean => {
  if (declared === undefined) return false
  // The node that holds both, and the part of it the write is in.
  let side = hand
  let fork = hand.parent
  while (fork !== null && !contains(fork, mutation)) {
    side = fork
    fork = fork.parent
  }
  if (fork === null) return false
  const apart =
    ((fork.type === "IfStatement" || fork.type === "ConditionalExpression") && fork.test !== side &&
      (fork.consequent === side) !== contains(fork.consequent, mutation)) ||
    (fork.type === "SwitchStatement" && side.type === "SwitchCase" && exits.has(side.consequent.at(-1)?.type ?? ""))
  // `if (c) { col[i] = value; continue }  value.x = 2`: the block that writes leaves before the mutation.
  const leaves = (): boolean => {
    let left: "function" | "pass" | undefined
    for (let inner = hand, block = hand.parent; block !== null && block !== fork; inner = block, block = block.parent) {
      // Its `return` leaves only that function.
      if (isFunction(block)) return false
      // A `continue` starts the next pass of a loop the mutation is not in.
      if (isLoop(block) && left === "pass") left = undefined
      if (left !== undefined || block.type !== "BlockStatement") continue
      const last = block.body.at(-1)
      if (last === undefined || last === inner || last.range[0] < inner.range[1]) continue
      if (last.type === "ReturnStatement" || last.type === "ThrowStatement") left = "function"
      if (last.type === "ContinueStatement" && last.label === null) left = "pass"
    }
    return left !== undefined
  }
  if (!apart && !leaves()) return false
  for (let around = fork.parent; around !== null; around = around.parent) {
    if (contains(around, declared)) return true
    if (isLoop(around) || isFunction(around)) return false
  }
  return false
}

/**
 * Once a value is handed to the world via `write`, `set`, `setRaw`, `emit`, a
 * write to a batch's column (`col[i] = value`), or a `Command.spawn` /
 * `Command.insert` entry, the world owns it: mutating the same object or
 * array afterwards bypasses change detection and rollback (and throws on a
 * debug runtime, which freezes written values).
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Do not mutate a local object or array after passing it to write, set, setRaw, emit, a column write, or a spawn/insert command.",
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
    const batches = batchesOf(context)
    // For each variable, in any order: where its value was handed to the world (and the node handed), and where it was given a new one.
    const events = new Map<Variable, Array<{ readonly kind: "hand" | "reassign"; readonly at: number; readonly node?: ESTree.Node }>>()
    const pendingMutations: Array<{ readonly variable: Variable; readonly name: string; readonly node: ESTree.Node }> = []

    const pushEvent = (variable: Variable, kind: "hand" | "reassign", at: number, node?: ESTree.Node): void => {
      let list = events.get(variable)
      if (list === undefined) {
        list = []
        events.set(variable, list)
      }
      list.push(node === undefined ? { kind, at } : { kind, at, node })
    }

    const markHanded = (expr: ESTree.Node | undefined, endOffset: number): void => {
      if (expr === undefined || expr.type === "SpreadElement") return
      const node = unwrap(expr)
      if (node.type !== "Identifier") return
      const variable = variableOf(node)
      if (variable === undefined) return
      pushEvent(variable, "hand", endOffset, node)
    }

    const isWorldWriteReceiver = (receiver: ESTree.Node): boolean => {
      const path = contextPath(receiver)
      if (path !== undefined) {
        const head = path[0]
        if (head === "resources" || head === "events") return path.length >= 2
        if (head === "queries") return path.length === 2
      }
      return false
    }

    /** `col[i] = value`, `batch.col[i] = value`, `position.x[i] = value`: a write to a column of a query's batch. */
    const isColumnIndexedWrite = (target: ESTree.MemberExpression): boolean =>
      target.computed && batches.resolve(target.object)?.role === "column"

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
        if ((writeMethods.has(method) || method === "write") && node.callee.type === "MemberExpression" && isWorldWriteReceiver(node.callee.object)) {
          const valueArg = method === "emit" ? node.arguments[0]
            : (method === "write" || (method === "setRaw" && node.arguments.length >= 3)) ? node.arguments[2]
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
          // The writes before the mutation, since the variable last got a new value.
          let hands: Array<ESTree.Node | undefined> = []
          for (const ev of sorted) {
            if (ev.at >= node.range[0]) break
            if (ev.kind === "hand") hands.push(ev.node)
            else hands = []
          }
          const declared = variable.defs[0]?.node
          if (hands.some((hand) => hand === undefined || !neverAfter(hand, node, declared))) {
            context.report({ node, messageId: "mutatedAfterWrite", data: { name } })
          }
        }
      }
    }
  }
})
