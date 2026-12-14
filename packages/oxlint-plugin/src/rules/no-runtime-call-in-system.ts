import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl, receiverName } from "../internal/ast.ts"
import { createSystemTracker, isFunction, isRuntimeReceiver, unwrap } from "../internal/system.ts"

const forbiddenMethods = new Set([
  "tick", "tryTick"
])

const forbiddenSnapshotFunctions = new Set(["save", "checksum", "restore"])
const forbiddenEventsFunctions = new Set(["send", "reader"])
const forbiddenCheckpointMethods = new Set(["take", "rewind"])
const checkpointPattern = /checkpoints$/i

/**
 * Calling runtime operations (`tick`, `tryTick`, `Events.send`, `Events.reader`,
 * `Inspector.run`, `Snapshot.save`/`checksum`/`restore`, `checkpoints.take`/`rewind`)
 * while a schedule is running throws at runtime.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Do not call runtime methods inside a Game.System or Game.Inspector (or a callback invoked by one).",
      url: docsUrl("no-runtime-call-in-system")
    },
    messages: {
      duringTick:
        "Calling `runtime.{{method}}(...)` while a schedule is running throws at runtime. Call runtime methods between ticks in host code, and use `events`, `commands`, or `resources` inside a system."
    },
    schema: []
  },
  create(context) {
    const { variableOf, systemOf } = createSystemTracker(context, true)
    const calledBySystem = new Set<unknown>()
    const candidateCalls: Array<{ readonly node: ESTree.CallExpression; readonly method: string }> = []
    const assignedFunctions = new Map<unknown, Array<ESTree.Node>>()

    const recordFunction = (variable: unknown, fn: ESTree.Node | null | undefined): void => {
      if (variable === undefined || !isFunction(fn)) return
      const list = assignedFunctions.get(variable)
      if (list) list.push(fn)
      else assignedFunctions.set(variable, [fn])
    }

    const enclosingFunctions = (node: ESTree.Node): ReadonlyArray<ESTree.Node> => {
      const fns: Array<ESTree.Node> = []
      for (let current = node.parent; current; current = current.parent) {
        if (isFunction(current)) fns.push(current)
      }
      return fns
    }

    return {
      FunctionDeclaration(node) {
        for (const variable of context.sourceCode.getDeclaredVariables(node)) recordFunction(variable, node)
      },
      VariableDeclarator(node) {
        if (node.init === null || node.init === undefined) return
        const init = unwrap(node.init)
        if (!isFunction(init)) return
        for (const variable of context.sourceCode.getDeclaredVariables(node)) recordFunction(variable, init)
      },
      AssignmentExpression(node) {
        if (node.left.type !== "Identifier") return
        const right = unwrap(node.right)
        if (!isFunction(right)) return
        recordFunction(variableOf(node.left), right)
      },
      CallExpression(node) {
        // Track functions invoked from inside a system (e.g. `runDuringTick?.()`).
        if (systemOf(node) !== undefined) {
          const callee = unwrap(node.callee)
          if (callee.type === "Identifier") {
            const variable = variableOf(callee)
            if (variable !== undefined) calledBySystem.add(variable)
          }
        }
        const method = calledMethod(node)
        if (method === undefined || node.callee.type !== "MemberExpression") return
        const owner = receiverName(node.callee.object)
        if (owner === "Snapshot" && forbiddenSnapshotFunctions.has(method)) {
          candidateCalls.push({ node, method: `Snapshot.${method}` })
          return
        }
        if (owner === "Events" && forbiddenEventsFunctions.has(method)) {
          candidateCalls.push({ node, method: `Events.${method}` })
          return
        }
        if (owner === "Inspector" && method === "run") {
          candidateCalls.push({ node, method: "Inspector.run" })
          return
        }
        if (owner !== undefined && checkpointPattern.test(owner) && forbiddenCheckpointMethods.has(method)) {
          candidateCalls.push({ node, method })
          return
        }
        if (!forbiddenMethods.has(method) || !isRuntimeReceiver(context, node.callee.object)) return
        candidateCalls.push({ node, method })
      },
      "Program:exit"() {
        const systemHelperFunctions = new Set<ESTree.Node>()
        for (const variable of calledBySystem) {
          for (const fn of assignedFunctions.get(variable) ?? []) systemHelperFunctions.add(fn)
        }
        for (const { node, method } of candidateCalls) {
          if (systemOf(node) !== undefined || enclosingFunctions(node).some((fn) => systemHelperFunctions.has(fn))) {
            context.report({ node, messageId: "duringTick", data: { method } })
          }
        }
      }
    }
  }
})
