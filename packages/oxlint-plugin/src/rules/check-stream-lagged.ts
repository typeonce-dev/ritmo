import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { calledMethod, docsUrl } from "../internal/ast.ts"
import { createSystemTracker } from "../internal/system.ts"

/**
 * After `runtime.restore(save)` or ring-buffer overflow, `removed` and
 * `despawned` streams report `lagged()` instead of listing the replaced world.
 * A system reading `.all()` on one must also check `.lagged()` and rebuild
 * from queries when true.
 */
export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Check .lagged() when reading removed or despawned streams with .all() in a system.",
      url: docsUrl("check-stream-lagged")
    },
    messages: {
      unchecked:
        "`{{stream}}.all()` does not report entities replaced by `Snapshot.restore(...)` or dropped by ring-buffer overflow. Check `{{stream}}.lagged()` in this system and rebuild mirrored state from queries when it is true."
    },
    schema: []
  },
  create(context) {
    const { systemOf, contextPath } = createSystemTracker(context, true)
    const allReads = new Map<ESTree.Node, Map<string, { readonly node: ESTree.CallExpression; readonly stream: string }>>()
    const laggedChecks = new Map<ESTree.Node, Set<string>>()

    return {
      CallExpression(node) {
        const method = calledMethod(node)
        if ((method !== "all" && method !== "lagged") || node.arguments.length !== 0) return
        if (node.callee.type !== "MemberExpression") return
        const system = systemOf(node)
        if (system === undefined) return
        const path = contextPath(node.callee.object)
        if (path === undefined || path.length !== 2) return
        const [kind, slot] = path
        if (kind !== "removed" && kind !== "despawned") return
        const key = `${kind}.${slot}`
        if (method === "lagged") {
          let checked = laggedChecks.get(system)
          if (!checked) {
            checked = new Set()
            laggedChecks.set(system, checked)
          }
          checked.add(key)
          return
        }
        let reads = allReads.get(system)
        if (!reads) {
          reads = new Map()
          allReads.set(system, reads)
        }
        if (!reads.has(key)) {
          reads.set(key, { node, stream: context.sourceCode.getText(node.callee.object) })
        }
      },
      "Program:exit"() {
        for (const [system, reads] of allReads) {
          const checked = laggedChecks.get(system)
          for (const [key, { node, stream }] of reads) {
            if (checked?.has(key)) continue
            context.report({ node, messageId: "unchecked", data: { stream } })
          }
        }
      }
    }
  }
})
